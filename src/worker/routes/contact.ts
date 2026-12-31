/**
 * The public contact form.
 *
 * Open to anyone, which is the whole difficulty: every other endpoint in this
 * app is behind a session, and this one has to accept a stranger's POST without
 * becoming a way to send mail through us or to fill the database with junk.
 *
 * Four things do that work:
 *
 *  - A bot check, Cloudflare Turnstile: the page gets a one-use token for a
 *    visitor who looks like a person, and nothing is stored or sent without
 *    one. Someone it wrongly stops is told so and given our address, never
 *    thanked for a message we didn't keep.
 *  - A honeypot field real people never see and never fill.
 *  - A per-address cooldown, so a script cannot loop on one submission.
 *  - Fixed recipients. The message always goes to support@; nothing a submitter
 *    types can redirect it, which is what turns a contact form into an open
 *    relay.
 *
 * Two ways in. The page's script posts JSON and shows the reply inline; with
 * no script (blocked, off, an in-app browser, a submit before it loaded) the
 * form posts itself as an ordinary form. Both reach this handler. The second
 * gets a redirect back to the page, to an anchor the page shows with CSS
 * alone: `#sent`, or `#err-…` naming what to fix. Answering a form post with
 * JSON — or, as it once did, with a 500 because the body wasn't JSON — leaves
 * a person looking at raw text and their message lost.
 *
 * The row is written before the email is attempted, and the reply reports
 * success once it is stored. An enquiry that reached us but whose notification
 * failed is not a failed enquiry, and telling a district "something went wrong"
 * when their message is safely in the database would be a lie that costs a lead.
 */

import { app, db } from "../platform";
import { email as mailer } from "../platform/email";
import { currentEnv } from "../platform/context";
import { TURNSTILE_SITE_KEY } from "../../shared/turnstile.mjs";
import { handler, now, uid, HttpError, throttle } from "../lib/session";

/** Long enough to stop a loop, short enough that a real correction isn't blocked. */
const COOLDOWN_SECONDS = 45;

const MAX = { name: 120, email: 200, organization: 200, region: 80, choice: 80, message: 4000 };

const clean = (v: unknown, limit: number) => String(v ?? "").trim().slice(0, limit);

/** Deliberately permissive: rejecting odd but valid addresses loses real people. */
const looksLikeEmail = (v: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** What can be wrong with a submission, with the anchor on the page that explains each. */
const PROBLEMS = {
  name: [400, "Please tell us your name."],
  email: [400, "That doesn't look like an email address."],
  wait: [429, "We've just received a message from you — give us a moment to read that one."],
  check: [403, "We couldn't confirm you're a person, so your message hasn't been sent."],
  unreadable: [400, "We couldn't read that message. Try again, or email us directly."],
} as const;
type Problem = keyof typeof PROBLEMS;

class ContactProblem extends HttpError {
  constructor(public problem: Problem) {
    super(PROBLEMS[problem][0], PROBLEMS[problem][1]);
  }
}

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** Verdicts about the visitor's token. Any other error code is a fault in our setup or theirs. */
const TOKEN_REFUSED = new Set(["missing-input-response", "invalid-input-response", "timeout-or-duplicate"]);

interface Visitor {
  ip: string | undefined;
  /** The host they were on. */
  host: string;
}

/**
 * Whether the bot check passed. A missing or refused token fails. Trouble that
 * isn't the visitor's doing (no secret set, a wrong secret, Cloudflare not
 * answering) passes and is logged: a day of spam costs less than a district's
 * enquiry turned away.
 */
async function looksHuman(token: string, { ip, host }: Visitor): Promise<boolean> {
  // The page has no check to pass until it has a site key; on localhost it uses the test one.
  if (!TURNSTILE_SITE_KEY && host !== "localhost" && host !== "127.0.0.1") return true;
  const secret = currentEnv().TURNSTILE_SECRET_KEY;
  if (typeof secret !== "string" || !secret) return true;
  if (!token || token.length > 2048) return false;
  try {
    const res = await fetch(VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret, response: token, ...(ip ? { remoteip: ip } : {}) }),
      signal: AbortSignal.timeout(5000),
    });
    const verdict = await res.json<{ success?: boolean; "error-codes"?: string[] }>();
    if (verdict.success) return true;
    const codes = verdict["error-codes"] ?? [];
    if (codes.some((code) => TOKEN_REFUSED.has(code))) return false;
    console.error("contact bot check unavailable, letting the message through", res.status, codes);
  } catch (err) {
    console.error("contact bot check unavailable, letting the message through", err);
  }
  return true;
}

app.post("/api/contact", handler(async (c) => {
  await throttle(c, "strict", "contact");
  const visitor = { ip: c.req.header("cf-connecting-ip"), host: new URL(c.req.url).hostname };
  const isJson = (c.req.header("Content-Type") ?? "").toLowerCase().includes("application/json");

  if (isJson) {
    const b = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!b || typeof b !== "object") throw new ContactProblem("unreadable");
    await accept(b, visitor);
    return c.json({ ok: true });
  }

  // A plain form post — urlencoded or multipart, whichever the browser chose.
  // Every answer is a redirect back to the page, never JSON.
  try {
    const form = await c.req.parseBody();
    const b: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(form)) if (typeof v === "string") b[k] = v;
    await accept(b, visitor);
    return c.redirect("/contact#sent", 303);
  } catch (err) {
    if (err instanceof ContactProblem) return c.redirect(`/contact#err-${err.problem}`, 303);
    console.error("contact form failed", err);
    return c.redirect("/contact#err-general", 303);
  }
}));

/**
 * Validate, store and forward one submission. Throws a ContactProblem the
 * person can fix; anything else is ours.
 */
async function accept(b: Record<string, unknown>, visitor: Visitor): Promise<void> {
  // A field positioned off-screen and left empty by anyone using the page.
  // Filled means a bot: it is told it succeeded, and nothing is kept.
  if (clean(b.website, 100)) return;

  const email = clean(b.email, MAX.email).toLowerCase();
  const name = clean(b.name, MAX.name);
  if (!name) throw new ContactProblem("name");
  if (!looksLikeEmail(email)) throw new ContactProblem("email");
  if (!(await looksHuman(String(b["cf-turnstile-response"] ?? ""), visitor))) throw new ContactProblem("check");

  const recent = await db
    .prepare(
      `SELECT id FROM contact_requests
        WHERE email = ? AND created_at > ?
        LIMIT 1`,
    )
    .bind(email, new Date(Date.now() - COOLDOWN_SECONDS * 1000).toISOString())
    .first();
  if (recent) throw new ContactProblem("wait");

  const row = {
    id: uid(),
    role: clean(b.role, MAX.choice),
    name,
    email,
    region: clean(b.region, MAX.region),
    organization: clean(b.organization, MAX.organization),
    interest: clean(b.interest, MAX.choice),
    heard: clean(b.heardFrom, MAX.choice),
    message: clean(b.message, MAX.message),
  };

  await db
    .prepare(
      `INSERT INTO contact_requests (id, role, name, email, region, organization, interest, heard_from, message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(row.id, row.role, row.name, row.email, row.region, row.organization, row.interest, row.heard, row.message, now())
    .run();

  const lines = [
    ["Name", row.name],
    ["Email", row.email],
    ["Role", row.role],
    ["School or district", row.organization],
    ["State", row.region],
    ["Interested in", row.interest],
    ["Heard about us", row.heard],
  ].filter(([, v]) => v);

  try {
    await mailer.send({
      to: "support@notesanity.com",
      // Replying goes straight back to the person who wrote in, rather than to
      // ourselves — the whole point of the notification is to be answerable.
      replyTo: row.email,
      subject: `Notesanity enquiry — ${row.name}${row.organization ? ` (${row.organization})` : ""}`,
      text:
        lines.map(([k, v]) => `${k}: ${v}`).join("\n") +
        (row.message ? `\n\nMessage:\n${row.message}` : ""),
      html:
        `<table cellpadding="6">${lines
          .map(([k, v]) => `<tr><td><b>${k}</b></td><td>${esc(v)}</td></tr>`)
          .join("")}</table>` +
        (row.message ? `<p><b>Message</b></p><p>${esc(row.message).replace(/\n/g, "<br>")}</p>` : ""),
    });
  } catch (err) {
    // Stored is what matters. The failure is recorded on the row so an enquiry
    // nobody was told about can still be found.
    await db
      .prepare(`UPDATE contact_requests SET status = ? WHERE id = ?`)
      .bind(`stored, not emailed: ${(err as Error).message}`.slice(0, 180), row.id)
      .run();
  }
}
