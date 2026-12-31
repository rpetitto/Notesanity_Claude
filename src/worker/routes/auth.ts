/**
 * Email/password and magic-link sign-in, alongside Fling's built-in Google auth.
 *
 * Passwords are stored as PBKDF2-SHA256 (per-user salt) — never reversible,
 * and compared in constant time. Magic-link and reset tokens are
 * stored only as SHA-256 hashes, so a database dump can't be replayed as a login.
 * Sessions are opaque random ids looked up in the database, which is why no
 * signing secret is needed for the cookie to be unforgeable.
 *
 * One deliberate behavior throughout: requesting a link or a reset returns the
 * same response whether or not the address exists. Otherwise the endpoint
 * becomes a way to find out which pupils and staff have accounts.
 */

import { app, currentEnv, db } from "../platform";
import { email as mailer } from "../platform/email";
import { renderEmail } from "../lib/email";
import { logMail } from "../lib/maillog";
import { SUPERADMIN_EMAILS } from "../schema";
import type { Context } from "hono";
import { BlockedError, HttpError, PUBLIC_MAIL_DOMAINS, clearImpersonateCookie, endAccessStatements, handler, noOrgsYet, now, orgForDomain, roleForDomain, setLocalSessionResolver, throttle, uid } from "../lib/session";
import { NO_CODE_MESSAGE, linkGuardian, lookupCode, requireCode } from "../lib/family";
import { type Answers, type Question, TooYoungError, askAdmins, askedTooYoung, checkAnswer, forgetAddress, rememberTooYoung, teacherWaits } from "../lib/newcomer";
import { confirmPage } from "../lib/confirm-page";
import { joinClass } from "./classes";
import { assignSubdomain, cookieDomain, cookieValues, setSiteCookie } from "../lib/subdomain";

const SESSION_COOKIE = "notesanity_session";
const SESSION_DAYS = 30;
const TOKEN_MINUTES = 20;
const MIN_PASSWORD = 10;

/**
 * PBKDF2 work factor.
 *
 * The Workers runtime refuses more than 100,000 iterations in a single
 * `deriveBits` call, so that ceiling is the work factor — not a number chosen
 * for its own sake. It is lower than current OWASP guidance for PBKDF2, which
 * the runtime simply doesn't allow; the stored-per-credential `iterations`
 * column exists so the factor can be raised for new passwords if that changes,
 * without invalidating existing ones.
 *
 * Node's WebCrypto has no such limit, which is exactly why a higher value
 * passed every local test and failed for every real signup.
 */
const PBKDF2_ITERATIONS = 100_000;

const enc = new TextEncoder();
const toHex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

function randomToken(bytes = 32): string {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)).buffer);
}

async function sha256(value: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(value)));
}

async function derive(password: string, salt: string, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    // Clamped rather than passed through: a stored count above the ceiling
    // would throw, turning a wrong-password check into a 500. Clamping makes it
    // fail as a mismatch instead, which is the honest answer for a credential
    // this runtime cannot reproduce.
    { name: "PBKDF2", salt: enc.encode(salt), iterations: Math.min(iterations, PBKDF2_ITERATIONS), hash: "SHA-256" },
    key,
    256,
  );
  return toHex(bits);
}

/** Length-independent comparison so timing can't reveal how much matched. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function setSessionCookie(c: Context, id: string, maxAgeSeconds: number) {
  setSiteCookie(c, SESSION_COOKIE, id, maxAgeSeconds);
}

function clearSessionCookie(c: Context) {
  setSiteCookie(c, SESSION_COOKIE, "", 0);
}

/**
 * Re-issue the session cookie for the whole domain. Sessions from before
 * district addresses were host-only to notesanity.com; /api/me calls this on
 * the main address for anyone whose school has an address, so they're signed
 * in there too without signing in again.
 */
export async function widenSessionCookie(c: Context) {
  if (!cookieDomain(c)) return;
  const id = sessionCookie(c);
  if (!id) return;
  const row = await db.prepare(`SELECT expires_at FROM sessions WHERE id = ?`).bind(id).first<{ expires_at: string }>();
  if (!row) return;
  const left = Math.floor((new Date(row.expires_at).getTime() - Date.now()) / 1000);
  if (left > 0) setSessionCookie(c, id, left);
}

export async function startSession(c: Context, userId: string, opts: { reset?: boolean } = {}) {
  const id = randomToken(32);
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
  // A session opened by a reset link may set a new password without the old
  // one — for as long as the link itself would have lasted, and no longer.
  const resetUntil = opts.reset ? new Date(Date.now() + TOKEN_MINUTES * 60_000).toISOString() : null;
  await db
    .prepare(`INSERT INTO sessions (id, user_id, created_at, expires_at, reset_until) VALUES (?, ?, ?, ?, ?)`)
    .bind(id, userId, now(), expires, resetUntil)
    .run();
  setSessionCookie(c, id, SESSION_DAYS * 86400);
}

/** Resolve a local session cookie to a user id, pruning it once expired. */
export async function localSessionUserId(c: Context): Promise<string | null> {
  const match = [null, sessionCookie(c)] as const;
  if (!match[1]) return null;
  const row = await db
    .prepare(
      `SELECT s.user_id, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.id = ? AND u.blocked_at IS NULL`,
    )
    .bind(match[1])
    .first<{ user_id: string; expires_at: string }>();
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await db.prepare(`DELETE FROM sessions WHERE id = ?`).bind(match[1]).run();
    return null;
  }
  return row.user_id;
}

/**
 * The user behind a local session cookie, in one query: the session and its
 * user joined, rather than one lookup for the session and another for the
 * person. Every signed-in request starts here, so it is the cheapest place in
 * the app to save a round trip.
 */
async function localSessionUser(c: Context) {
  const match = [null, sessionCookie(c)] as const;
  if (!match[1]) return null;
  const row = await db
    .prepare(`SELECT u.*, s.expires_at AS session_expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND u.blocked_at IS NULL`)
    .bind(match[1])
    .first<any>();
  if (!row) return null;
  if (new Date(row.session_expires_at).getTime() < Date.now()) {
    await db.prepare(`DELETE FROM sessions WHERE id = ?`).bind(match[1]).run();
    return null;
  }
  delete row.session_expires_at;
  return row;
}

setLocalSessionResolver(localSessionUser);

export const normalize = (e: string) => (e ?? "").trim().toLowerCase();
export const domainOf = (e: string) => e.split("@")[1] ?? "";
const csv = (s: string) => s.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);

/**
 * Decide whether an address may hold an account, and with what role, using the
 * same org rules as Google sign-in. Returns null when the org exists and the
 * domain isn't allowed.
 */
async function resolveOrgFor(email: string): Promise<{ orgId: string; role: string; isAdmin: number } | null> {
  const domain = domainOf(email);
  if (!domain) return null;

  const org = await orgForDomain(domain);

  // A superadmin whose domain isn't on any allowlist still gets in — they are
  // the person who edits the allowlists, and locking them behind one is
  // circular. They land in their own school when it exists, and otherwise in
  // the oldest one, which is a home address rather than a limit: `is_superadmin`
  // is what actually grants them sight across schools.
  if (SUPERADMIN_EMAILS.includes(email)) {
    const home =
      org ?? (await db.prepare(`SELECT * FROM orgs ORDER BY created_at LIMIT 1`).first<any>());
    if (home) return { orgId: home.id, role: "teacher", isAdmin: 1 };
  }

  // Bootstrap only when no school exists at all. Once one does, an unknown
  // domain is refused rather than silently founding a second school.
  if (!org) {
    if (!(await noOrgsYet())) return null;
    const orgId = uid();
    // A personal address can't give the school its domain — that's how a
    // school once came to own gmail.com. It gets a placeholder to set on the
    // Admin page instead.
    const personal = PUBLIC_MAIL_DOMAINS.has(domain);
    await db
      .prepare(
        `INSERT INTO orgs (id, name, primary_domain, teacher_domains, student_domains, created_at)
         VALUES (?, ?, ?, '', '', ?)`,
      )
      .bind(orgId, personal ? "My school" : domain, personal ? `unset:${orgId}` : domain, now())
      .run();
    await assignSubdomain(orgId);
    return { orgId, role: "teacher", isAdmin: 1 };
  }

  return { orgId: org.id, role: roleForDomain(org, domain), isAdmin: 0 };
}

/**
 * The door someone came in by — chosen on the sign-in page before any account
 * exists, so a person who wanders off halfway leaves nothing behind.
 *
 * It only ever decides between things the school already allows: a domain that
 * says "teacher" or "student" is obeyed whichever door was used, and the
 * Teacher door on an address that can't say (a domain shared by staff and
 * students) asks an admin rather than granting it. The Family door needs a
 * family code, and is the only way an address the school doesn't own gets in.
 */
export type Door = "teacher" | "student" | "family";
export interface Intent {
  door?: Door; familyCode?: string; classCode?: string;
  /** Set only by our own code, never read from a request: the newcomer's question was answered. */
  answered?: Question;
  /** Set only by our own code: a district's sign-in said which role this is. */
  vouched?: boolean;
}

export function readIntent(body: any): Intent {
  const door = ["teacher", "student", "family"].includes(body?.door) ? body.door as Door : undefined;
  const familyCode = typeof body?.familyCode === "string" && body.familyCode.trim() ? body.familyCode : undefined;
  const classCode = typeof body?.classCode === "string" && body.classCode.trim() ? body.classCode.trim().toUpperCase() : undefined;
  return { door, familyCode, classCode };
}

const STUDENT_ADDRESS_MESSAGE =
  "Sign in with your school email address, or enter the class code your teacher gave you. If you're a parent or guardian, choose Parent or guardian and use the code from your child's teacher.";

/**
 * A class a student may join by its code without a school address: one in a
 * teacher's own space, where the teacher handing out the code is the only
 * say-so there is. A school's classes still go by the school's domains.
 */
async function soloClassFor(code: string | undefined) {
  if (!code) return null;
  return await db
    .prepare(
      `SELECT c.id, c.org_id FROM classes c JOIN orgs o ON o.id = c.org_id AND o.solo = 1
        WHERE c.join_code = ? AND c.archived = 0`,
    )
    .bind(code)
    .first<{ id: string; org_id: string }>();
}

/**
 * Would this address get an account through this door? No side effects: it
 * runs before a link is sent, and the school-founding first sign-in must
 * happen when the link is opened, so that person is the one made its admin.
 */
async function canCreate(email: string, intent: Intent): Promise<boolean> {
  if (intent.door === "family" || (!intent.door && intent.familyCode)) {
    const holder = await lookupCode(intent.familyCode);
    return !!holder?.familyAccess;
  }
  if (await noOrgsYet()) return true;
  const resolved = await resolveOrgFor(email).catch(() => null);
  if (intent.door === "teacher") return !resolved || resolved.role !== "student";
  if (resolved) return true;
  return intent.door === "student" && !!(await soloClassFor(intent.classCode));
}

/**
 * What this person must answer before their account is made or first used, if
 * anything. Only for people no school vouches for (see lib/newcomer.ts): a new
 * teacher taking a space of their own, a student joining one, and a student a
 * teacher added to one who has never signed in.
 */
export async function questionFor(email: string, intent: Intent): Promise<Question | null> {
  const existing = await db
    .prepare(`SELECT u.role, u.last_seen_at, o.solo FROM users u LEFT JOIN orgs o ON o.id = u.org_id WHERE u.email = ?`)
    .bind(email)
    .first<{ role: string; last_seen_at: string | null; solo: number | null }>();
  if (existing) return existing.solo && existing.role === "student" && !existing.last_seen_at ? "birth" : null;
  if (intent.door !== "teacher" && intent.door !== "student") return null;
  if (await noOrgsYet()) return null;
  if (await resolveOrgFor(email)) return null;
  if (intent.door === "teacher") return "adult";
  return (await soloClassFor(intent.classCode)) ? "birth" : null;
}

/** Ask, check, and note the answer on the intent. Returns the question still to be answered, or null to carry on. */
async function askNewcomer(c: Context, email: string, intent: Intent, answers: Answers): Promise<Question | null> {
  const question = await questionFor(email, intent);
  if (!question) return null;
  const verdict = question === "birth" && askedTooYoung(c) ? "young" : checkAnswer(question, answers);
  if (verdict === "ask") return question;
  if (verdict === "young") {
    rememberTooYoung(c);
    await forgetAddress(email);
    throw new TooYoungError();
  }
  intent.answered = question;
  return null;
}

/** A space of one's own, for a teacher whose school isn't here. It claims no domain. */
async function soloSpaceFor(email: string, name?: string): Promise<string> {
  const orgId = uid();
  const who = name?.trim() || email.split("@")[0];
  await db
    .prepare(
      `INSERT INTO orgs (id, name, primary_domain, teacher_domains, student_domains, solo, created_at)
       VALUES (?, ?, ?, '', '', 1, ?)`,
    )
    // primary_domain is UNIQUE and NOT NULL; this one can never equal a real domain.
    .bind(orgId, `${who}'s classroom`, `solo:${orgId}`, now())
    .run();
  return orgId;
}

/** After sign-in: a class code that came along joins that class. */
export async function joinWithCode(user: { id: string; org_id: string; role: string }, intent: Intent) {
  if (!intent.classCode || user.role !== "student") return;
  // Signing in worked; a class that turns out to be full shouldn't undo that.
  await joinClass(user, intent.classCode).catch(() => {});
}

/** After sign-in: a family code that came along links the account to that child. */
async function claimCode(user: { id: string; role: string }, intent: Intent) {
  if (!intent.familyCode) return;
  // A code goes home on paper; a classmate who picks one up mustn't be able to
  // read that child's work with it.
  if (user.role === "student") throw new HttpError(403, "Family codes are for parents and guardians, not student accounts.");
  const holder = await requireCode(intent.familyCode);
  await linkGuardian(user.id, holder);
}

export async function findOrCreateUser(email: string, name?: string, intent: Intent = {}) {
  const existing = await db.prepare(`SELECT * FROM users WHERE email = ?`).bind(email).first<any>();
  if (existing) {
    if (existing.blocked_at) throw new BlockedError();
    // Re-applied rather than set once: the seed list is the source of truth, so
    // adding a name to it works for accounts that already exist.
    if (SUPERADMIN_EMAILS.includes(email) && !existing.is_superadmin) {
      await db.prepare(`UPDATE users SET is_superadmin = 1, is_admin = 1 WHERE id = ?`).bind(existing.id).run();
      return { ...existing, is_superadmin: 1, is_admin: 1 };
    }
    return existing;
  }

  // The Family door: any address, but only with a code — and the account
  // belongs to the child's school, because that's whose work it reads.
  if (intent.door === "family" || (!intent.door && intent.familyCode && !SUPERADMIN_EMAILS.includes(email))) {
    if (!intent.familyCode) throw new HttpError(403, NO_CODE_MESSAGE);
    const holder = await requireCode(intent.familyCode);
    const id = uid();
    await db
      .prepare(
        `INSERT INTO users (id, org_id, email, name, role, is_admin, is_superadmin, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, 'guardian', 0, 0, ?, ?)`,
      )
      .bind(id, holder.orgId, email, name?.trim() || email, now(), now())
      .run();
    return await db.prepare(`SELECT * FROM users WHERE id = ?`).bind(id).first<any>();
  }

  const resolved = await resolveOrgFor(email);

  // The Teacher door, with no school here for this address (or a personal
  // one): a space of their own, on the Free plan like any teacher, that
  // nobody else lands in. This is the one-teacher sign-up.
  if (!resolved && intent.door === "teacher") {
    if (intent.answered !== "adult") throw new HttpError(403, "Tell us you're an adult who teaches to open a classroom of your own.");
    const orgId = await soloSpaceFor(email, name);
    const id = uid();
    await db
      .prepare(
        `INSERT INTO users (id, org_id, email, name, role, is_admin, is_superadmin, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, 'teacher', 0, 0, ?, ?)`,
      )
      .bind(id, orgId, email, name?.trim() || email, now(), now())
      .run();
    return await db.prepare(`SELECT * FROM users WHERE id = ?`).bind(id).first<any>();
  }

  // The Student door with a class code from a teacher in their own space: the
  // code is the teacher's say-so, and the account joins that teacher's space.
  if (!resolved && intent.door === "student") {
    const cls = await soloClassFor(intent.classCode);
    if (!cls) throw new HttpError(403, STUDENT_ADDRESS_MESSAGE);
    if (intent.answered !== "birth") throw new HttpError(403, "Tell us when you were born to join this class.");
    const id = uid();
    await db
      .prepare(
        `INSERT INTO users (id, org_id, email, name, role, is_admin, is_superadmin, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, 'student', 0, 0, ?, ?)`,
      )
      .bind(id, cls.org_id, email, name?.trim() || email, now(), now())
      .run();
    return await db.prepare(`SELECT * FROM users WHERE id = ?`).bind(id).first<any>();
  }

  if (!resolved) {
    // No school is named: with several tenants, that would tell a stranger who
    // the customers are.
    throw new HttpError(403, "That email isn't on a domain any school here has approved. Choose Teacher, Student or Parent or guardian to sign in.");
  }

  // A school's address. Its domain decides where it can — staff-only or
  // student-only — and where it can't (a domain shared by staff and students,
  // or the school's only one), the door does — for a student. A new teacher there
  // waits for an admin, because a student on the same domain could say
  // "teacher" just as easily; a district's own sign-in saying so is enough.
  let role = resolved.role;
  let requested = "";
  if (role === "student" && intent.door === "teacher") {
    throw new HttpError(403, "Addresses on that domain are student accounts at your school. If you teach there, ask your school's admin.");
  }
  if (role === "pending" && intent.door === "student") role = "student";
  if (role === "pending" && intent.door === "teacher") {
    if (!intent.vouched && (await teacherWaits(resolved.orgId, email))) requested = "teacher";
    else role = "teacher";
  }

  const id = uid();
  await db
    .prepare(
      `INSERT INTO users (id, org_id, email, name, role, requested_role, is_admin, is_superadmin, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id, resolved.orgId, email, name?.trim() || email, role, requested,
      resolved.isAdmin, SUPERADMIN_EMAILS.includes(email) ? 1 : 0, now(), now(),
    )
    .run();
  if (requested) await askAdmins(resolved.orgId, { name: name?.trim() || email, email });
  return await db.prepare(`SELECT * FROM users WHERE id = ?`).bind(id).first<any>();
}

function appOrigin(c: Context): string {
  const url = new URL(c.req.url);
  return `${url.protocol}//${url.host}`;
}

// ---------------------------------------------------------------- password

/**
 * Sign up with a password.
 *
 * Nothing is made until the address is proven. The password is hashed now and
 * held with a single-use link sent to the address; the account, the password
 * and the session only come into being when that link is opened. Before this,
 * signing up for an address that already had an account (one that signs in
 * with Google or a link) set a password on it and signed the caller in — so
 * anyone could become anyone. The reply is the same whether or not the
 * address has an account, so this can't be used to find out either.
 */
app.post("/api/auth/password/register", handler(async (c) => {
  const body = await c.req.json<{ email: string; password: string; name?: string }>();
  const { email, password, name } = body;
  const intent = readIntent(body);
  const address = normalize(email);
  if (!address.includes("@")) throw new HttpError(400, "Enter a valid email address.");
  if (!password || password.length < MIN_PASSWORD) {
    throw new HttpError(400, `Choose a password of at least ${MIN_PASSWORD} characters.`);
  }
  await throttle(c, "strict", "register", address);

  const user = await db.prepare(`SELECT id, org_id, blocked_at FROM users WHERE email = ?`).bind(address).first<{ id: string; org_id: string; blocked_at: string | null }>();
  const allowed = user ? !user.blocked_at : await canCreate(address, intent);
  const salt = randomToken(16);
  const pending = JSON.stringify({
    hash: await derive(password, salt, PBKDF2_ITERATIONS), salt, iterations: PBKDF2_ITERATIONS,
    name: (name ?? "").trim().slice(0, 120),
  });
  const devLink = allowed
    ? await sendLink(c, address, "verify", intent, user?.org_id ?? (await orgForDomain(address.split("@")[1] ?? ""))?.id ?? null, pending)
    : null;
  if (!allowed) {
    await logMail({ address, kind: "verify", status: "refused_domain", orgId: user?.org_id ?? null,
      detail: user ? "This account is blocked, so no email was sent." : "Address is not on the org's allowed domains, so no email was sent." });
  }
  return c.json({ ok: true, verify: true, ...(devLink ? { devLink } : {}) });
}));

app.post("/api/auth/password/login", handler(async (c) => {
  const body = await c.req.json<{ email: string; password: string }>();
  const { email, password } = body;
  const intent = readIntent(body);
  const address = normalize(email);
  await throttle(c, "strict", "login", address);
  const user = await db.prepare(`SELECT * FROM users WHERE email = ?`).bind(address).first<any>();
  const cred = user
    ? await db.prepare(`SELECT * FROM credentials WHERE user_id = ?`).bind(user.id).first<any>()
    : null;

  // Always do the work, so a missing account and a wrong password take the same
  // time and produce the same message.
  const salt = cred?.salt ?? "placeholder-salt";
  const iterations = cred?.iterations ?? PBKDF2_ITERATIONS;
  const attempt = await derive(password ?? "", salt, iterations);
  if (!cred || !timingSafeEqual(attempt, cred.password_hash)) {
    throw new HttpError(401, "That email and password don't match.");
  }
  // Only said to someone who knows the password; anyone else hears the same as for a wrong one.
  if (user.blocked_at) throw new BlockedError();

  await db.prepare(`UPDATE users SET last_seen_at = ? WHERE id = ?`).bind(now(), user.id).run();
  await claimCode(user, intent);
  await joinWithCode(user, intent);
  await startSession(c, user.id);
  return c.json({ ok: true });
}));

app.post("/api/auth/password/change", handler(async (c) => {
  const userId = await localSessionUserId(c);
  if (!userId) throw new HttpError(401, "Sign in first.");
  const sessionId = sessionCookie(c);
  const { currentPassword, newPassword } = await c.req.json<{ currentPassword?: string; newPassword: string }>();
  if (!newPassword || newPassword.length < MIN_PASSWORD) {
    throw new HttpError(400, `Choose a password of at least ${MIN_PASSWORD} characters.`);
  }
  await throttle(c, "strict", "password-change", userId);
  const cred = await db.prepare(`SELECT * FROM credentials WHERE user_id = ?`).bind(userId).first<any>();
  // Someone who came in through a reset link has just proven the address, and
  // forgot the old password — that's why they're here.
  const session = await db.prepare(`SELECT reset_until FROM sessions WHERE id = ?`).bind(sessionId).first<{ reset_until: string | null }>();
  const resetting = !!session?.reset_until && new Date(session.reset_until).getTime() > Date.now();
  if (cred && !resetting) {
    const attempt = await derive(currentPassword ?? "", cred.salt, cred.iterations);
    if (!timingSafeEqual(attempt, cred.password_hash)) throw new HttpError(401, "That current password isn't right.");
  }

  const salt = randomToken(16);
  const iterations = PBKDF2_ITERATIONS;
  const hash = await derive(newPassword, salt, iterations);
  if (cred) {
    await db
      .prepare(`UPDATE credentials SET password_hash = ?, salt = ?, iterations = ?, updated_at = ? WHERE user_id = ?`)
      .bind(hash, salt, iterations, now(), userId)
      .run();
  } else {
    await db
      .prepare(`INSERT INTO credentials (user_id, password_hash, salt, iterations, updated_at) VALUES (?, ?, ?, ?, ?)`)
      .bind(userId, hash, salt, iterations, now())
      .run();
  }
  // A new password signs out every other device, cancels sign-in links not
  // opened yet, and closes the reset window.
  await db.batch([
    ...endAccessStatements(userId, sessionId),
    db.prepare(`UPDATE sessions SET reset_until = NULL WHERE id = ?`).bind(sessionId),
  ]);
  return c.json({ ok: true });
}));

// ------------------------------------------------------------- magic link

async function issueToken(address: string, purpose: string, intent: Intent = {}, pendingPassword: string | null = null): Promise<string> {
  const token = randomToken(32);
  await db
    .prepare(
      `INSERT INTO auth_tokens (id, token_hash, email, purpose, intent, pending_password, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      uid(),
      await sha256(token),
      address,
      purpose,
      intent.door || intent.familyCode || intent.classCode ? JSON.stringify(intent) : "",
      pendingPassword,
      new Date(Date.now() + TOKEN_MINUTES * 60_000).toISOString(),
      now(),
    )
    .run();
  return token;
}

/**
 * Local testing only: hand the link back in the response instead of making
 * someone read a mailbox. Needs both the AUTH_DEV_LINKS var (never set in
 * production) and a request to localhost, so a stray var can't turn it on
 * for the real site.
 */
function devLinks(c: Context): boolean {
  const env = currentEnv() as Record<string, unknown>;
  const host = new URL(c.req.url).hostname;
  return env.AUTH_DEV_LINKS === "1" && (host === "localhost" || host === "127.0.0.1");
}

const LINK_COPY: Record<string, { subject: string; preheader: string; heading: string; body: string; action: string }> = {
  magic: {
    subject: "Your Notesanity sign-in link",
    preheader: "Sign in — the link works once and expires in 20 minutes.",
    heading: "Sign in to Notesanity",
    body: "Use the button below to sign in. It works once, and only for the next 20 minutes.",
    action: "Sign in to Notesanity",
  },
  reset: {
    subject: "Reset your Notesanity password",
    preheader: "Set a new password — the link works once and expires in 20 minutes.",
    heading: "Set a new password",
    body: "Someone asked to reset the password for this address. Use the button below to choose a new one.",
    action: "Set a new password",
  },
  verify: {
    subject: "Confirm your email for Notesanity",
    preheader: "One click to finish signing up — the link works once and expires in 20 minutes.",
    heading: "Confirm your email",
    body: "Someone signed up for Notesanity with this address. Use the button below to confirm it's you and finish — your account and password are set up only once you do.",
    action: "Confirm and sign in",
  },
};

/** Make a single-use link and mail it. Returns the link itself only when testing locally. */
async function sendLink(c: Context, address: string, kind: string, intent: Intent, orgId: string | null, pendingPassword: string | null = null): Promise<string | null> {
  const token = await issueToken(address, kind, intent, pendingPassword);
  const link = `${appOrigin(c)}/api/auth/magic/callback?token=${token}`;
  if (devLinks(c)) return link;
  const copy = LINK_COPY[kind] ?? LINK_COPY.magic;
  const { html, text } = renderEmail({
    preheader: copy.preheader,
    heading: copy.heading,
    body: [copy.body],
    action: { label: copy.action, url: link },
    note: "If you didn't ask for this, you can ignore this email — nothing will change.",
  });
  try {
    const result = await mailer.send({ to: address, subject: copy.subject, text, html });
    // The provider reports failure by return value as well as by throwing.
    if (result && result.success === false) {
      await logMail({ address, kind, status: "failed", orgId, detail: "Provider reported the send as unsuccessful." });
    } else {
      await logMail({ address, kind, status: "sent", orgId, detail: result?.messageId ?? "" });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Three sends a minute, per project — a staff room signing in together
    // hits it easily, and the failure is otherwise completely silent.
    const limited = message.includes("PLUGIN_RATE_LIMIT_EXCEEDED");
    await logMail({
      address, kind, orgId,
      status: limited ? "rate_limited" : "failed",
      detail: limited ? "Hit the 3-per-minute send limit. Ask them to try again in a minute." : message,
    });
    console.error("link send failed", message);
  }
  return null;
}

app.post("/api/auth/magic/request", handler(async (c) => {
  const body = await c.req.json<{ email: string; purpose?: string }>();
  const { email: raw, purpose } = body;
  const intent = readIntent(body);
  const address = normalize(raw);
  const kind = purpose === "reset" ? "reset" : "magic";
  if (!address.includes("@")) throw new HttpError(400, "Enter a valid email address.");
  await throttle(c, "strict", "magic", address);

  // Only send when the address could actually sign in, but never say which.
  const user = await db.prepare(`SELECT id, org_id, blocked_at FROM users WHERE email = ?`).bind(address).first<{ id: string; org_id: string; blocked_at: string | null }>();
  const allowed = user ? !user.blocked_at : await canCreate(address, intent);
  const resolved = user || !allowed ? null : await orgForDomain(address.split("@")[1] ?? "").then((o) => (o ? { orgId: o.id } : null));
  const orgId = user?.org_id ?? resolved?.orgId ?? (await lookupCode(intent.familyCode))?.orgId ?? null;

  if (!allowed) {
    // Nothing is sent, and the caller is told the same thing either way — so
    // record it, or a domain that was never on the allowlist is indistinguishable
    // from a mail that got filtered.
    await logMail({ address, kind, status: "refused_domain", orgId,
      detail: user ? "This account is blocked, so no email was sent." : "Address is not on the org's allowed domains, so no email was sent." });
  }

  const devLink = allowed ? await sendLink(c, address, kind, intent, orgId) : null;

  // Same answer either way — whether the address can sign in is not something
  // this endpoint will reveal. It no longer claims to have *sent* anything.
  return c.json({ ok: true, ...(devLink ? { devLink } : {}) });
}));

/** The link behind a token, while it can still be used. */
async function liveToken(token: string) {
  const row = await db.prepare(`SELECT * FROM auth_tokens WHERE token_hash = ?`).bind(await sha256(token)).first<any>();
  if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now()) return null;
  let intent: Intent = {};
  try { intent = row.intent ? readIntent(JSON.parse(row.intent)) : {}; } catch { /* an old token: no door */ }
  return { row, intent };
}

/** A page made for one person, holding a live token: kept nowhere, framed nowhere, and running no script. */
function sendConfirmPage(c: Context, page: Parameters<typeof confirmPage>[0], status: 200 | 400 = 200) {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "same-origin");
  c.header("Content-Security-Policy", "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  return c.html(confirmPage(page), status);
}

/**
 * Opening an emailed link. This only shows a button and changes nothing, so a
 * mail scanner that opens every link (or a preview that asks for its headers)
 * can't use one up. The button's POST, below, is what signs someone in.
 */
app.get("/api/auth/magic/callback", handler(async (c) => {
  const token = c.req.query("token") ?? "";
  const live = await liveToken(token);
  if (!live) return c.redirect("/?auth_error=link_expired", 302);
  const { row, intent } = live;
  return sendConfirmPage(c, { token, email: row.email, purpose: row.purpose, question: await questionFor(row.email, intent) });
}));

app.post("/api/auth/magic/callback", handler(async (c) => {
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const token = String(form.token ?? c.req.query("token") ?? "");
  const live = await liveToken(token);
  if (!live) return c.redirect("/?auth_error=link_expired", 303);
  const { row, intent } = live;

  // Before the link is used up, so a missed box can be filled in and sent again.
  try {
    const question = await askNewcomer(c, row.email, intent, form);
    if (question) {
      return sendConfirmPage(c, {
        token, email: row.email, purpose: row.purpose, question,
        problem: question === "birth" ? "Choose the month and year you were born." : "Tick the box to carry on.",
      }, 400);
    }
  } catch (e) {
    if (e instanceof TooYoungError) return c.redirect("/?auth_error=not_yet", 303);
    throw e;
  }

  // Claimed in one statement, so two clicks at once can't both get in. The
  // held password leaves the table with it.
  const claimed = await db
    .prepare(`UPDATE auth_tokens SET used_at = ?, pending_password = NULL WHERE id = ? AND used_at IS NULL`)
    .bind(now(), row.id)
    .run();
  if (!(claimed.meta?.changes ?? 0)) return c.redirect("/?auth_error=link_expired", 303);

  let user;
  let pending: { hash: string; salt: string; iterations: number; name?: string } | null = null;
  try { pending = row.purpose === "verify" && row.pending_password ? JSON.parse(row.pending_password) : null; } catch { pending = null; }
  try {
    user = await findOrCreateUser(row.email, pending?.name || undefined, intent);
    await claimCode(user, intent);
    await joinWithCode(user, intent);
  } catch (e) {
    return c.redirect(`/?auth_error=${e instanceof BlockedError ? "blocked" : "not_allowed"}`, 303);
  }
  // Signing up: the address is proven now, so the password chosen with it is
  // kept — unless the account already has one, which a sign-up never replaces.
  if (pending) {
    await db
      .prepare(`INSERT OR IGNORE INTO credentials (user_id, password_hash, salt, iterations, updated_at) VALUES (?, ?, ?, ?, ?)`)
      .bind(user.id, pending.hash, pending.salt, pending.iterations, now())
      .run();
  }
  await db.prepare(`UPDATE users SET last_seen_at = ? WHERE id = ?`).bind(now(), user.id).run();
  await startSession(c, user.id, { reset: row.purpose === "reset" });

  // A reset link lands on the page where a new password can be chosen.
  return c.redirect(row.purpose === "reset" ? "/settings?reset=1" : "/", 303);
}));

// ---------------------------------------------------------------- session

/**
 * The session id this request carries. While an old host-only cookie lingers
 * beside a newer domain-wide one the browser sends both, oldest first, so the
 * newest (last) is the one that counts.
 */
function sessionCookie(c: Context): string {
  const all = cookieValues(c, SESSION_COOKIE);
  return all[all.length - 1] ?? "";
}

/**
 * Signing out of a support session ends it too, so a shared machine isn't left
 * showing someone else's account for the rest of its half hour.
 */
async function endImpersonation(c: Context) {
  const ids = cookieValues(c, "notesanity_impersonate");
  if (!ids.length) return;
  for (const id of ids) await db.prepare(`UPDATE impersonation_sessions SET ended_at = ? WHERE id = ? AND ended_at IS NULL`).bind(now(), id).run();
  clearImpersonateCookie(c);
}

app.post("/api/auth/signout", handler(async (c) => {
  for (const id of cookieValues(c, SESSION_COOKIE)) await db.prepare(`DELETE FROM sessions WHERE id = ?`).bind(id).run();
  await endImpersonation(c);
  clearSessionCookie(c);
  return c.json({ ok: true });
}));

/**
 * Sign out everywhere: every device this account is signed in on, this one
 * included, and any sign-in link emailed but not opened. For a lost laptop, or
 * a classroom computer someone forgot to sign out of — and the only way to do
 * it for an account with no password to change.
 */
app.post("/api/auth/signout-everywhere", handler(async (c) => {
  const userId = await localSessionUserId(c);
  if (!userId) throw new HttpError(401, "Sign in first.");
  await db.batch(endAccessStatements(userId));
  await endImpersonation(c);
  clearSessionCookie(c);
  return c.json({ ok: true });
}));

/**
 * Sign out, as a link the header can point at.
 *
 * This used to hand off to the platform's own sign-out afterwards, to clear a
 * Google session alongside ours. There is no longer a second session to clear:
 * Google proves identity once and we issue our own cookie, so dropping that
 * cookie *is* signing out. The hand-off outlived the thing it handed off to
 * and became a redirect to a POST-only route, which is a 404 to a browser.
 */
app.get("/api/auth/leave", handler(async (c) => {
  for (const id of cookieValues(c, SESSION_COOKIE)) await db.prepare(`DELETE FROM sessions WHERE id = ?`).bind(id).run();
  await endImpersonation(c);
  clearSessionCookie(c);
  return c.redirect("/", 302);
}));

/** Which sign-in methods this account already has, for the Settings screen. */
app.get("/api/auth/methods", handler(async (c) => {
  const userId = await localSessionUserId(c);
  if (!userId) return c.json({ password: false, local: false });
  const cred = await db.prepare(`SELECT user_id FROM credentials WHERE user_id = ?`).bind(userId).first();
  return c.json({ password: !!cred, local: true });
}));

// ------------------------------------------------------------------ google

/**
 * Sign in with Google.
 *
 * The browser does the Google half — it already loads Google's script for
 * Classroom and Drive — and posts back the ID token it receives. This endpoint
 * verifies that token's signature against Google's published keys and, if it
 * holds up, issues exactly the same session a password login would.
 *
 * Verifying an ID token rather than running an authorization-code exchange
 * means there is no client secret anywhere in this system: the client id is
 * public by design, and the proof of identity is a JWT Google signed. One less
 * credential to store, rotate, or leak.
 *
 * Google is a way of proving who you are, not a separate kind of account. It
 * resolves to a user through the same `findOrCreateUser` as every other route,
 * so domain rules, roles and which school someone lands in are decided in one
 * place regardless of how they signed in.
 */

interface GoogleClaims {
  iss: string;
  aud: string;
  exp: number;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  picture?: string;
}

const GOOGLE_ISSUERS = ["accounts.google.com", "https://accounts.google.com"];
const GOOGLE_JWKS = "https://www.googleapis.com/oauth2/v3/certs";

const b64url = (s: string) => {
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
};

/** Verify a Google ID token and return its claims, or throw. */
async function verifyGoogleIdToken(token: string, clientId: string): Promise<GoogleClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new HttpError(401, "That Google sign-in couldn't be read.");

  const header = JSON.parse(new TextDecoder().decode(b64url(parts[0]))) as { kid?: string; alg?: string };
  if (header.alg !== "RS256") throw new HttpError(401, "Unexpected Google token algorithm.");

  const jwks = await fetch(GOOGLE_JWKS).then((r) => r.json() as Promise<{ keys: JsonWebKey[] & { kid: string }[] }>);
  const jwk = jwks.keys.find((k: any) => k.kid === header.kid);
  if (!jwk) throw new HttpError(401, "Google signed that token with a key we don't recognize.");

  const key = await crypto.subtle.importKey(
    "jwk",
    jwk as JsonWebKey,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(parts[2]), signed);
  if (!valid) throw new HttpError(401, "That Google sign-in failed verification.");

  const claims = JSON.parse(new TextDecoder().decode(b64url(parts[1]))) as GoogleClaims;

  // A valid signature only says Google issued it — these say it was issued to
  // us, recently, for a real address. Skipping `aud` in particular would let a
  // token minted for any other Google app sign someone in here.
  if (!GOOGLE_ISSUERS.includes(claims.iss)) throw new HttpError(401, "That token didn't come from Google.");
  if (claims.aud !== clientId) throw new HttpError(401, "That Google sign-in was issued for a different app.");
  if (claims.exp * 1000 < Date.now()) throw new HttpError(401, "That Google sign-in has expired — try again.");
  if (!claims.email) throw new HttpError(401, "That Google account has no email address.");
  if (claims.email_verified === false || claims.email_verified === "false") {
    throw new HttpError(401, "That Google account's email isn't verified.");
  }
  return claims;
}

app.post("/api/auth/google", handler(async (c) => {
  const clientId = (c.env as Record<string, string | undefined>)?.GOOGLE_CLIENT_ID ?? "";
  if (!clientId) throw new HttpError(503, "Google sign-in isn't configured for this deployment.");

  const body = await c.req.json<{ credential?: string } & Answers>();
  const { credential } = body;
  const intent = readIntent(body);
  if (!credential) throw new HttpError(400, "No Google credential was sent.");

  const claims = await verifyGoogleIdToken(credential, clientId);
  const address = normalize(claims.email!);

  // The browser asks, then sends the same credential back with the answer.
  const needs = await askNewcomer(c, address, intent, body);
  if (needs) return c.json({ ok: false, needs });

  // Throws 403 with the domain message when the address belongs to no school,
  // which is the same answer the other sign-in routes give.
  const user = await findOrCreateUser(address, claims.name, intent);

  // Google is the authority on these two, so keep them fresh on every sign-in.
  await db
    .prepare(`UPDATE users SET name = ?, picture = ?, last_seen_at = ? WHERE id = ?`)
    .bind(claims.name?.trim() || user.name, claims.picture ?? user.picture ?? null, now(), user.id)
    .run();

  await claimCode(user, intent);
  await joinWithCode(user, intent);
  await startSession(c, user.id);
  return c.json({ ok: true });
}));

/** Whether the sign-in page should offer the Google button. */
app.get("/api/auth/google/config", handler(async (c) => {
  const clientId = (c.env as Record<string, string | undefined>)?.GOOGLE_CLIENT_ID ?? "";
  return c.json({ enabled: !!clientId, clientId });
}));
