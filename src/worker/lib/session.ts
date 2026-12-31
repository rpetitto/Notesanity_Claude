import { auth, currentScope, db } from "../platform";
import { allowed, type Budget } from "../platform/ratelimit";
import type { Context } from "hono";
import { assignSubdomain, cookieValues, setSiteCookie } from "./subdomain";

export const uid = () => crypto.randomUUID();

/**
 * The same shape of id as `uid()`, made by the database — for one statement
 * that inserts a row per student (`INSERT … SELECT`), where there is no chance
 * to call `uid()` per row. A random v4 UUID, so nothing reading ids can tell
 * the two apart.
 */
export const SQL_UUID = `(lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' ||
  substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) ||
  substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))))`;

/**
 * Injected by routes/auth.ts at import time. Keeping it as a hook rather than a
 * direct import avoids a cycle: auth.ts already depends on this module.
 */
let localSessionResolver: ((c: Context) => Promise<AppUser | null>) | null = null;
export function setLocalSessionResolver(fn: (c: Context) => Promise<AppUser | null>) {
  localSessionResolver = fn;
}
const resolveLocalSession = (c: Context) => (localSessionResolver ? localSessionResolver(c) : Promise.resolve(null));
export const now = () => new Date().toISOString();

export interface AppUser {
  id: string;
  org_id: string;
  email: string;
  name: string;
  picture: string | null;
  role: "teacher" | "student" | "pending" | "guardian";
  /** "teacher" while someone who came in through the Teacher door waits for an admin to confirm. */
  requested_role?: string;
  is_admin: number;
  last_seen_at?: string | null;
  /** Platform owner — sees and edits across every school. */
  is_superadmin?: number;
  /** When a student said they're 13 or over, or a parent agreed; and when one said they're younger. See lib/parents.ts. */
  age_ok_at?: string | null;
  under_13_at?: string | null;
  /** 1 in a teacher's own space, with no school behind it. Only on rows read by `userWithSchool` and the session lookup. */
  org_solo?: number | null;
  /**
   * Set only while a superadmin is impersonating this account for support —
   * the superadmin's own user id. Present means the request is read-only
   * (see `handler()`'s write guard below) no matter which route it hits.
   */
  impersonated_by?: string;
}

export interface Org {
  id: string;
  name: string;
  primary_domain: string;
  teacher_domains: string;
  student_domains: string;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** The account is blocked by its school's admin: it can't sign in, whichever way it tries. */
export class BlockedError extends HttpError {
  constructor() {
    super(403, "This account has been blocked by your school. If that's a mistake, ask your school's admin.");
  }
}

/**
 * Everything that lets someone in without signing in again, ended: their
 * sessions, emailed links not opened yet, and — for a superadmin — any
 * support view still open. `keepSession` spares the one doing the asking.
 * Returned as statements so a caller can run them with its own change.
 */
export function endAccessStatements(userId: string, keepSession?: string): D1PreparedStatement[] {
  return [
    keepSession
      ? db.prepare(`DELETE FROM sessions WHERE user_id = ? AND id <> ?`).bind(userId, keepSession)
      : db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId),
    db.prepare(
      `UPDATE auth_tokens SET used_at = ?, pending_password = NULL
        WHERE used_at IS NULL AND email = (SELECT email FROM users WHERE id = ?)`,
    ).bind(now(), userId),
    db.prepare(`UPDATE impersonation_sessions SET ended_at = ? WHERE superadmin_id = ? AND ended_at IS NULL`).bind(now(), userId),
  ];
}

/** Route params are typed as possibly-undefined; every caller here requires one. */
export function param(c: Context, name: string): string {
  const value = c.req.param(name);
  if (!value) throw new HttpError(400, `Missing ${name} parameter`);
  return value;
}

const domainOf = (email: string) => email.split("@")[1]?.toLowerCase() ?? "";

/**
 * Addresses anyone in the world can have. They never make someone part of a
 * school: a school can't approve "gmail.com", because that would approve
 * everyone. People on these addresses get in by a family code, or by a teacher
 * adding them to a roster, which creates the account ahead of them.
 */
export const PUBLIC_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com",
  "yahoo.com", "ymail.com", "icloud.com", "me.com", "mac.com", "aol.com",
  "proton.me", "protonmail.com", "gmx.com", "gmx.net", "mail.com", "zoho.com",
  "fastmail.com", "hey.com", "comcast.net", "att.net", "verizon.net", "sbcglobal.net",
]);

const csv = (s: string) =>
  s.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);

/**
 * Find the school an email domain belongs to.
 *
 * This is the whole of multi-tenancy. Every school was previously resolved as
 * "whichever row comes back first", which is correct only while exactly one
 * school exists — with two, sign-in picked between them by storage order and a
 * teacher at the second one was refused outright.
 *
 * `primary_domain` is UNIQUE, so the common case is an indexed lookup. The
 * additional teacher/student domains are comma-separated in a column, so they
 * need a scan — bounded by the number of schools, which is small, and only
 * reached when the primary lookup misses.
 */
export async function orgForDomain(domain: string): Promise<Org | null> {
  if (!domain || PUBLIC_MAIL_DOMAINS.has(domain)) return null;
  const primary = await db
    .prepare(`SELECT * FROM orgs WHERE lower(primary_domain) = ?`)
    .bind(domain)
    .first<Org>();
  if (primary) return primary;

  // Wrapped in commas at both ends so "school.edu" can't match "myschool.edu".
  const needle = `%,${domain},%`;
  return await db
    .prepare(
      `SELECT * FROM orgs
        WHERE ',' || lower(replace(teacher_domains, ' ', '')) || ',' LIKE ?
           OR ',' || lower(replace(student_domains, ' ', '')) || ',' LIKE ?
        LIMIT 1`,
    )
    .bind(needle, needle)
    .first<Org>();
}

/**
 * Check a comma-separated list of email domains a school wants to own.
 *
 * Whoever owns a domain gets every new sign-up on it, so a list is only kept
 * when each entry is a real domain, not a personal-mail one, and not already
 * claimed by another school (as its primary domain or on its lists). A school
 * admin may add only their primary domain and its subdomains; anything else —
 * a separate student domain, say — is added by the platform owner, who
 * passes `anyDomain`. Returns the cleaned list.
 */
export async function checkSchoolDomains(
  list: string, org: { id: string; primary_domain: string; teacher_domains?: string; student_domains?: string },
  opts: { anyDomain?: boolean } = {},
): Promise<string> {
  const domains = Array.from(new Set(csv(list).map((d) => d.replace(/^@/, ""))));
  const already = new Set([...csv(org.teacher_domains ?? ""), ...csv(org.student_domains ?? "")]);
  const primary = (org.primary_domain ?? "").toLowerCase();
  for (const d of domains) {
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) throw new HttpError(400, `"${d}" isn't a domain — something like school.edu.`);
    if (PUBLIC_MAIL_DOMAINS.has(d)) throw new HttpError(400, `${d} is a personal-mail domain; it can't belong to a school.`);
    const others = await db
      .prepare(
        `SELECT id FROM orgs WHERE id <> ? AND (lower(primary_domain) = ?
           OR ',' || lower(replace(teacher_domains, ' ', '')) || ',' LIKE ?
           OR ',' || lower(replace(student_domains, ' ', '')) || ',' LIKE ?) LIMIT 1`,
      )
      .bind(org.id, d, `%,${d},%`, `%,${d},%`)
      .first();
    if (others) throw new HttpError(409, `${d} belongs to another school here. If it should be yours, contact Notesanity support.`);
    const ownPrimary = !!primary && (d === primary || d.endsWith(`.${primary}`));
    if (!opts.anyDomain && !already.has(d) && !ownPrimary) {
      throw new HttpError(403, `Only ${primary || "your school's own domain"} and its subdomains can be added here. Ask Notesanity support to add ${d}.`);
    }
  }
  return domains.join(", ");
}

/**
 * Look up a user by email, scoped to one school.
 *
 * A plain `WHERE email = ?` finds the row regardless of which school it
 * belongs to — fine for sign-in, where the email is the whole identity, but
 * wrong for anything a teacher does from inside their own class (importing a
 * roster, inviting a student, adding a co-teacher). Those call sites need to
 * know "does this email belong to *my* school", not just "does it exist
 * anywhere", or a teacher can silently enroll or grant class access to a
 * user who belongs to a different school entirely.
 */
export async function findUserInOrg(email: string, orgId: string): Promise<AppUser | null> {
  return db.prepare(`SELECT * FROM users WHERE email = ? AND org_id = ?`).bind(email, orgId).first<AppUser>();
}

/**
 * Which role a domain implies within its school; "pending" when it can't say.
 *
 * A domain on both lists can't say either: plenty of schools give staff and
 * students the same one. Treating that as "teacher" (as this once did, by
 * checking the staff list first) made every student who signed in before a
 * roster import created their account a teacher.
 */
export function roleForDomain(org: Org, domain: string): AppUser["role"] {
  const staff = csv(org.teacher_domains ?? "").includes(domain);
  const students = csv(org.student_domains ?? "").includes(domain);
  if (staff && !students) return "teacher";
  if (students && !staff) return "student";
  return "pending";
}

/** True when no school exists yet, so the next sign-in bootstraps one. */
export async function noOrgsYet(): Promise<boolean> {
  const any = await db.prepare(`SELECT id FROM orgs LIMIT 1`).first<{ id: string }>();
  return !any;
}

// ---- superadmin impersonation ----------------------------------------

export const IMPERSONATE_COOKIE = "notesanity_impersonate";
export const IMPERSONATE_MINUTES = 30;

export function setImpersonateCookie(c: Context, id: string) {
  setSiteCookie(c, IMPERSONATE_COOKIE, id, IMPERSONATE_MINUTES * 60);
}

export function clearImpersonateCookie(c: Context) {
  setSiteCookie(c, IMPERSONATE_COOKIE, "", 0);
}

export interface ImpersonationInfo {
  id: string;
  superadminId: string;
  targetUserId: string;
  reason: string;
  expiresAt: string;
}

/**
 * Resolve the impersonation cookie to an active session row, if any.
 *
 * "Active" means not ended and not past its own expiry — checked here rather
 * than trusted from the cookie, since the cookie is only a pointer to the
 * row that's the actual source of truth (and the audit trail).
 */
export async function activeImpersonation(c: Context): Promise<ImpersonationInfo | null> {
  const all = cookieValues(c, IMPERSONATE_COOKIE);
  const match = [null, all[all.length - 1]] as const;
  if (!match[1]) return null;
  const row = await db
    .prepare(`SELECT * FROM impersonation_sessions WHERE id = ?`)
    .bind(match[1])
    .first<any>();
  if (!row || row.ended_at) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  return { id: row.id, superadminId: row.superadmin_id, targetUserId: row.target_user_id, reason: row.reason, expiresAt: row.expires_at };
}

/**
 * Resolve the signed-in Google account to a Notesanity user row.
 *
 * The very first person to sign in bootstraps the org from their own email
 * domain and becomes its admin + a teacher. Everyone after that must share one
 * of the org's configured domains, which is what keeps the app scoped to a
 * single school without any manual provisioning step.
 */
export function currentUser(c: Context): Promise<AppUser | null> {
  // Asked for more than once in some requests (a route and the helpers it
  // calls); resolved once. Keyed on the request's context, so it can't leak
  // from one request to another.
  let user = resolved.get(c);
  if (!user) {
    user = resolveUser(c);
    resolved.set(c, user);
  }
  return user;
}
const resolved = new WeakMap<Context, Promise<AppUser | null>>();

/**
 * Note that someone was here — at most every few minutes, and after the
 * response rather than before it. Writing it on every request was a write per
 * request, and every write waits its turn for the one database.
 */
const SEEN_EVERY_MS = 5 * 60_000;
function touchLastSeen(user: AppUser) {
  const last = user.last_seen_at ? new Date(user.last_seen_at).getTime() : 0;
  if (Date.now() - last < SEEN_EVERY_MS) return;
  const write = db.prepare(`UPDATE users SET last_seen_at = ? WHERE id = ?`).bind(now(), user.id).run();
  currentScope().ctx.waitUntil(write.catch(() => {}));
}

async function resolveUser(c: Context): Promise<AppUser | null> {
  // Impersonation overrides everything else — while it's active, the request
  // is the target user (read-only; see handler()'s write guard) regardless
  // of whose real cookie is also sitting in the browser.
  const impersonation = await activeImpersonation(c);
  if (impersonation) {
    const row = await userWithSchool(impersonation.targetUserId);
    if (row) return { ...row, impersonated_by: impersonation.superadminId };
  }

  // A local session (email/password or magic link) is authoritative on its own;
  // Google sign-in remains available alongside it.
  const local = await resolveLocalSession(c);
  if (local) {
    touchLastSeen(local);
    return local;
  }

  const account = await auth.user(c);
  if (!account?.email) return null;

  const email = account.email.toLowerCase();
  const existing = await db
    .prepare(`SELECT * FROM users WHERE email = ?`)
    .bind(email)
    .first<AppUser>();

  if (existing) {
    await db
      .prepare(`UPDATE users SET name = ?, picture = ?, last_seen_at = ? WHERE id = ?`)
      .bind(account.name ?? existing.name, account.picture ?? existing.picture, now(), existing.id)
      .run();
    return { ...existing, name: account.name ?? existing.name };
  }

  const domain = domainOf(email);
  if (!domain) throw new HttpError(403, "Your account has no email domain.");

  const org = await orgForDomain(domain);

  // Bootstrap: the first ever sign-in creates the school and becomes its
  // admin. Once any school exists an unrecognized domain is refused rather
  // than quietly starting another one — a new district is provisioned
  // deliberately, not by whoever happens to sign in next.
  if (!org && (await noOrgsYet())) {
    const orgId = uid();
    await db
      .prepare(
        `INSERT INTO orgs (id, name, primary_domain, teacher_domains, student_domains, created_at)
         VALUES (?, ?, ?, '', '', ?)`,
      )
      .bind(orgId, domain, domain, now())
      .run();
    await assignSubdomain(orgId);
    const userId = uid();
    await db
      .prepare(
        `INSERT INTO users (id, org_id, email, name, picture, role, is_admin, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, 'teacher', 1, ?, ?)`,
      )
      .bind(userId, orgId, email, account.name ?? email, account.picture ?? null, now(), now())
      .run();
    return {
      id: userId, org_id: orgId, email, name: account.name ?? email,
      picture: account.picture ?? null, role: "teacher", is_admin: 1,
    };
  }

  // No school claims this domain. The message deliberately doesn't name any
  // school — with several tenants, telling a stranger which ones exist leaks
  // the customer list.
  if (!org) {
    throw new HttpError(
      403,
      `Your account (${email}) isn't on a domain any school here has approved — ask your Notesanity admin to add it.`,
    );
  }

  // Role by domain when the school separates staff and student domains,
  // otherwise the user picks on first run.
  const role = roleForDomain(org, domain);

  const userId = uid();
  await db
    .prepare(
      `INSERT INTO users (id, org_id, email, name, picture, role, is_admin, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .bind(userId, org.id, email, account.name ?? email, account.picture ?? null, role, now(), now())
    .run();

  return {
    id: userId, org_id: org.id, email, name: account.name ?? email,
    picture: account.picture ?? null, role, is_admin: 0,
  };
}

/**
 * What a family account may change: its own links and sign-in, nothing else.
 * Every other write is refused here, once, rather than trusted to each route —
 * a family account reaches notebooks through read-only routes, and a route
 * that forgot to check would otherwise be a way to write in a child's work.
 */
const GUARDIAN_WRITE_PREFIXES = ["/api/family/", "/api/auth/", "/api/me/"];

/** A user and whether their space is a teacher's own (`org_solo`), which `ageGate` needs. */
export const userWithSchool = (id: string) =>
  db.prepare(`SELECT u.*, o.solo AS org_solo FROM users u LEFT JOIN orgs o ON o.id = u.org_id WHERE u.id = ?`).bind(id).first<AppUser>();

/**
 * What stands between a student and their classes, if anything: the question
 * about when they were born, or a parent who hasn't answered yet (see
 * `lib/parents.ts`). Only in a teacher's own space. A school speaks for its
 * own students, so they're never asked. Needs a row with `org_solo`.
 */
export function ageGate(user: AppUser): "ask" | "waiting" | null {
  if (user.role !== "student" || !user.org_solo || user.age_ok_at) return null;
  return user.under_13_at ? "waiting" : "ask";
}
/** Under 13 with a parent's yes, or waiting for one: no recordings, no Google picture, nothing sent to Classroom. */
export const isUnder13 = (user: { role: string; under_13_at?: string | null }) => user.role === "student" && !!user.under_13_at;

export async function requireUser(c: Context): Promise<AppUser> {
  const user = await currentUser(c);
  if (!user) throw new HttpError(401, "Not signed in");
  const gate = ageGate(user);
  if (gate === "ask") throw new HttpError(403, "There's a question to answer first. Reload the page.");
  if (gate === "waiting") throw new HttpError(403, "A parent has to say yes first. Reload the page.");
  if (user.role === "guardian" && !["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const path = new URL(c.req.url).pathname;
    if (!GUARDIAN_WRITE_PREFIXES.some((p) => path.startsWith(p))) {
      throw new HttpError(403, "Family accounts can look but not change anything.");
    }
  }
  return user;
}

export async function requireTeacher(c: Context): Promise<AppUser> {
  const user = await requireUser(c);
  if (user.role !== "teacher") throw new HttpError(403, "Teacher access required");
  return user;
}

/** Throws unless the user teaches this class. */
export async function requireClassTeacher(c: Context, classId: string): Promise<AppUser> {
  const user = await requireUser(c);
  const cls = await db
    .prepare(`SELECT * FROM classes WHERE id = ?`)
    .bind(classId)
    .first<any>();
  if (!cls) throw new HttpError(404, "Class not found");
  if (cls.owner_id === user.id) return user;
  const enrolled = await db
    .prepare(`SELECT id FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'teacher' AND status = 'active'`)
    .bind(classId, user.id)
    .first();
  if (!enrolled) throw new HttpError(403, "You don't teach this class");
  return user;
}

/** Throws unless the user teaches this class or is an active student in it. */
export async function requireClassMember(c: Context, classId: string): Promise<{ user: AppUser; isTeacher: boolean }> {
  const user = await requireUser(c);
  const cls = await db.prepare(`SELECT * FROM classes WHERE id = ?`).bind(classId).first<any>();
  if (!cls) throw new HttpError(404, "Class not found");
  if (cls.owner_id === user.id) return { user, isTeacher: true };
  const enrolled = await db
    .prepare(`SELECT role FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'active'`)
    .bind(classId, user.id)
    .first<{ role: string }>();
  if (!enrolled) throw new HttpError(403, "You're not in this class");
  return { user, isTeacher: enrolled.role === "teacher" };
}

/**
 * Refuse a request that has been made too often. `parts` say what is being
 * guessed at — a route and an address, a route and a user — and the caller's
 * network address is always added, so one machine can't spread its guesses
 * across keys to get round the per-key budget unnoticed.
 */
export async function throttle(c: Context, budget: Budget, ...parts: (string | undefined | null)[]): Promise<void> {
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  const key = [ip, ...parts.map((p) => (p ?? "").toLowerCase())].join("|");
  const ok = (await allowed(budget, key)) && (await allowed("loose", `${ip}|${parts[0] ?? ""}`));
  if (!ok) throw new HttpError(429, "That's a lot of tries in a short time. Wait a minute and try again.");
}

/**
 * A state-changing request from another site's page. Browsers send `Origin`
 * on every cross-site POST/PUT/PATCH/DELETE; a page elsewhere must never be
 * able to sign someone in, out, or do anything as them. Requests with no
 * Origin (Stripe's webhook, scripts) aren't from a browser page and pass.
 */
function crossSite(c: Context): boolean {
  const origin = c.req.header("Origin");
  if (!origin || origin === "null") return !!origin;
  try {
    const from = new URL(origin);
    const to = new URL(c.req.url);
    if (from.host === to.host) return false;
    // `npm run dev:ui` serves the SPA from Vite and proxies the API.
    const local = (h: string) => h === "localhost" || h === "127.0.0.1";
    return !(local(from.hostname) && local(to.hostname));
  } catch {
    return true;
  }
}

/**
 * Headers for serving a file someone uploaded.
 *
 * The stored content type is a claim the uploader made, so it's only passed
 * through for types a browser renders inertly — raster images, audio, PDF —
 * and anything else goes out as a download. `nosniff` stops a browser from
 * second-guessing that, and the sandbox means that even if a file were opened
 * as a page on our origin, it could run nothing and reach nothing — a student
 * can't hand a teacher a link that acts as the teacher.
 */
const INERT_TYPES = /^(image\/(png|jpe?g|webp|gif|heic|heif)|audio\/[a-z0-9.+-]+|application\/pdf)(;.*)?$/i;
export function fileHeaders(contentType: string | null | undefined, cacheControl: string): Record<string, string> {
  const type = contentType && INERT_TYPES.test(contentType) ? contentType : "application/octet-stream";
  return {
    "Content-Type": type,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'",
    ...(type === "application/octet-stream" ? { "Content-Disposition": "attachment" } : {}),
  };
}

/** Wrap a handler so thrown HttpErrors become clean JSON responses. */
/**
 * Record a request that went wrong.
 *
 * Only failures. A row per successful call would put a database write in front
 * of every page of every notebook, which costs more than it explains — and the
 * questions people actually ask are about what broke.
 */
const API_LOG_KEEP = 500;

async function logApiFailure(c: Context, status: number, message: string, startedAt: number) {
  try {
    const url = new URL(c.req.url);
    // Best-effort — a failure here (an expired token, a request that was
    // never signed in) just means the row logs without a user/org, which is
    // fine: most of those are sign-in refusals that already name the domain
    // in the message text.
    const user = await currentUser(c).catch(() => null);
    await db
      .prepare(
        `INSERT INTO api_log (id, method, path, status, duration_ms, message, user_id, org_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        uid(), c.req.method, url.pathname, status, Math.round(Date.now() - startedAt),
        message.slice(0, 500), user?.id ?? null, user?.org_id ?? null, now(),
      )
      .run();
    await db
      .prepare(`DELETE FROM api_log WHERE id NOT IN (SELECT id FROM api_log ORDER BY created_at DESC LIMIT ${API_LOG_KEEP})`)
      .run();
  } catch (err) {
    console.error("api log failed", err);
  }
}

/**
 * Paths a request may still write to while impersonating — just enough to
 * end the session. Nothing else needs an exception: impersonation is a
 * read-only lens on the app, on purpose.
 */
const IMPERSONATION_WRITE_ALLOWLIST = new Set(["/api/admin/impersonate/end", "/api/auth/signout"]);

export function handler(fn: (c: Context) => Promise<Response>) {
  return async (c: Context) => {
    const startedAt = Date.now();
    try {
      if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.method !== "OPTIONS") {
        if (crossSite(c)) throw new HttpError(403, "That request came from another site.");
        const impersonation = await activeImpersonation(c);
        if (impersonation && !IMPERSONATION_WRITE_ALLOWLIST.has(new URL(c.req.url).pathname)) {
          throw new HttpError(403, "You're viewing as this user for support — nothing can be changed while impersonating.");
        }
      }
      const res = await fn(c);
      // Handlers can also fail by returning a status rather than throwing.
      if (res.status >= 400) await logApiFailure(c, res.status, "", startedAt);
      return res;
    } catch (err: any) {
      if (err instanceof HttpError) {
        await logApiFailure(c, err.status, err.message, startedAt);
        return c.json({ error: err.message }, err.status as any);
      }
      console.error("Unhandled error:", err?.stack || err);
      await logApiFailure(c, 500, err?.message ?? "Server error", startedAt);
      // The detail is in the log; the caller gets no database or provider text.
      return c.json({ error: "Something went wrong on our side. Try again, and tell us if it keeps happening." }, 500);
    }
  };
}
