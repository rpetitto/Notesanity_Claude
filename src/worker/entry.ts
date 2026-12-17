/**
 * The Worker itself.
 *
 * Everything the application registers — routes, migrations, the cron job —
 * is declared as a side effect of importing `./index`, exactly as it was under
 * Fling. This file is only responsible for the three things the platform used
 * to do for us: put the request's bindings in scope, make sure the database is
 * migrated before anything queries it, and answer scheduled invocations.
 */

import { app, db, runInScope, runMigrations, runScheduled, type Bindings, type RequestScope } from "./platform";
import "./index";
import { slugFromHost } from "./lib/subdomain";

/**
 * What `/` should be.
 *
 * The marketing site and the app share a domain, so the root has two jobs: it
 * is the front door for someone who has never seen Notesanity, and the way in
 * for someone who uses it every day. Deciding here, at the edge, means a
 * signed-in student goes straight to their work and never sees a page selling
 * them a product their school already bought — and a visitor gets static HTML
 * rather than downloading the notebook app to read a headline.
 *
 * The cookie is only checked for presence, not validated. Validating would
 * cost a database query on every hit including crawlers, and the answer would
 * be the same in all but one case: someone whose session has expired sees the
 * app shell, which immediately shows them the sign-in page anyway.
 */
const SESSION_COOKIE = "notesanity_session";

const hasSession = (request: Request) =>
  new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=[^;]`).test(request.headers.get("Cookie") ?? "");

/** Serve one of the built assets by name, whatever the request path was. */
const asset = (env: Bindings, request: Request, path: string) =>
  (env as unknown as { ASSETS: { fetch(r: Request): Promise<Response> } }).ASSETS.fetch(
    new Request(new URL(path, request.url), request),
  );

/**
 * Which database serves this request.
 *
 * One today. The point of asking the question here is that when districts get
 * their own databases, this is the only function that changes — the app keeps
 * calling `db.prepare` and never learns which shard answered.
 */
function databaseFor(env: Bindings, _request: Request): D1Database {
  return env.DB;
}

/**
 * Headers every page and API answer carries, whoever produced it. Static files
 * that never reach the Worker get the same set from `public/_headers`; keep
 * the two in step. No CSP script policy yet: Google sign-in, the Picker and
 * pdf.js need a tested allowlist first. `frame-ancestors` alone is safe and is
 * what stops another site framing a signed-in page (clickjacking).
 */
const SECURITY_HEADERS: Record<string, string> = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "SAMEORIGIN",
};

function withSecurityHeaders(response: Response): Response {
  if (response.status === 101) return response;
  const out = new Response(response.body, response);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
  // An uploaded file already carries its own sandboxing policy (fileHeaders); add, never replace.
  const csp = out.headers.get("Content-Security-Policy");
  if (!csp) out.headers.set("Content-Security-Policy", "frame-ancestors 'self'");
  else if (!/frame-ancestors/.test(csp)) out.headers.set("Content-Security-Policy", `${csp}; frame-ancestors 'self'`);
  return out;
}

async function handle(request: Request, env: Bindings, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);

  // The root is the only path both sides want. Everything else is already
  // unambiguous: marketing pages exist as files, app routes don't and fall
  // through to the SPA shell.
  const scope: RequestScope = { env, ctx, db: databaseFor(env, request) };

  // A district's own address (woodward.notesanity.com): its front door is
  // the sign-in page with the school's name on it, never the marketing
  // page — and a name no school has goes to the main site rather than
  // showing an empty sign-in for a district that doesn't exist.
  if (url.pathname === "/" && request.method === "GET") {
    const known = await runInScope(scope, async () => {
      const slug = slugFromHost(url.hostname);
      if (!slug) return null;
      await runMigrations();
      return !!(await db.prepare(`SELECT 1 AS yes FROM orgs WHERE subdomain = ?`).bind(slug).first());
    });
    if (known === false) {
      return Response.redirect(`${url.protocol}//${String((env as Record<string, unknown>).BASE_DOMAIN || "notesanity.com")}${url.port ? `:${url.port}` : ""}/`, 302);
    }
    if (known === true) {
      return (env as unknown as { ASSETS: { fetch(r: Request): Promise<Response> } }).ASSETS.fetch(request);
    }
  }

  if (url.pathname === "/" && request.method === "GET") {
    // `?signin=1` is how the marketing pages link to the app's sign-in, so it
    // has to reach the app even for a visitor with no session.
    // Two different ways of naming the same file, for a reason. The asset
    // server normalizes `.html` and `index` paths by redirecting, and passing
    // one of those redirects on would either move the visitor off `/` or, for
    // `index`, bounce them back to `/` and round again. So the app case asks
    // for the request as it stands — the root already resolves to the shell —
    // and only the marketing case names a different page, extensionless.
    // So does `?auth_error=`: a sign-in that failed (an expired link, a
    // district that isn't linked) comes back here to say why, and the
    // marketing page has nowhere to say it.
    const wantsApp = hasSession(request) || url.searchParams.has("signin") || url.searchParams.has("auth_error");
    return wantsApp
      ? (env as unknown as { ASSETS: { fetch(r: Request): Promise<Response> } }).ASSETS.fetch(request)
      : asset(env, request, "/landing");
  }

  return runInScope(scope, async () => {
    await runMigrations();
    const response = await app.fetch(request, env, ctx);
    if (!scope.trips || response.status === 101) return response;
    // How many times this request went to the database — see platform/db.ts.
    const out = new Response(response.body, response);
    out.headers.append("Server-Timing", `db;desc="${scope.trips} round trips"`);
    return out;
  });
}

export default {
  async fetch(request: Request, env: Bindings, ctx: ExecutionContext): Promise<Response> {
    return withSecurityHeaders(await handle(request, env, ctx));
  },

  async scheduled(event: ScheduledController, env: Bindings, ctx: ExecutionContext): Promise<void> {
    await runInScope({ env, ctx, db: env.DB }, async () => {
      await runMigrations();
      const results = await runScheduled(event.cron);
      for (const r of results) {
        if (!r.ok) console.error(`cron ${r.name} failed: ${r.error}`);
      }
    });
  },
};
