/**
 * How old a student is, and students under 13 (`shared/age.ts`).
 *
 * Asked only where no school speaks for the student: in a teacher's own space
 * (`orgs.solo`). `ageGate` in `session.ts` decides, and `requireUser` refuses
 * a student it stops everywhere but the routes in `routes/parents.ts`.
 *
 * - Not asked yet: neither `users.age_ok_at` nor `users.under_13_at`. They see
 *   the question and nothing else. A class code they came with waits in
 *   `parent_asks.class_ids`.
 * - 13 or over: `age_ok_at`, and they're in their classes.
 * - Under 13: `under_13_at` and no `age_ok_at`. They type a parent's address,
 *   and one press in that email sets `age_ok_at`. Until then they can open
 *   their class notebooks and try them, nothing is saved, and no teacher is
 *   told that they're waiting. Work from before we asked is locked meanwhile.
 *
 * After a yes they're in their classes like anyone else, with less: no voice
 * recordings, no Google picture, and nothing sent to Google Classroom. A
 * parent's yes by email is only enough while a child's information isn't
 * passed on (16 CFR 312.5(b)(2)). `under_13_at` is what says so, and stays
 * until a parent says they've turned 13. Anything new that shows a student's
 * work outside the class has to check `isUnder13`.
 *
 * No yes in `DAYS_TO_ANSWER`, or a parent who takes it back: everything goes
 * at once (`forgetStudent`), not after the trash's 30 days.
 */

import type { Context } from "hono";
import { DAYS_TO_ANSWER } from "../../shared/age";
import { currentEnv, db } from "../platform";
import { email as mailer } from "../platform/email";
import { joinClass } from "../routes/classes";
import { renderEmail } from "./email";
import { askEmail, plainName, thanksEmail } from "./parent-emails";
import { HttpError, ageGate, currentUser, now, userWithSchool, type AppUser } from "./session";
import { eraseUserNow } from "./trash";

const DAY_MS = 86_400_000;
export const MAX_ASKS = 5;
/** One parent can have several children, but nobody's inbox can be flooded. */
const ASKS_PER_PARENT = 5;
const origin = () => `https://${String((currentEnv() as Record<string, unknown>).BASE_DOMAIN || "notesanity.com")}`;

export interface Ask { user_id: string; email: string; class_ids: string; sends: number; asked_at: string | null; ok_at: string | null; created_at: string }

export const askOf = (userId: string) => db.prepare(`SELECT * FROM parent_asks WHERE user_id = ?`).bind(userId).first<Ask>();
export const answerBy = (since: string) => new Date(Date.parse(since) + DAYS_TO_ANSWER * DAY_MS);

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

// ------------------------------------------------------------ holding them all

const HOLD = "hold_under_13";
/** Since when children under 13 can only try things, or null. A superadmin's switch, on the Admin page. */
export const heldSince = async () =>
  (await db.prepare(`SELECT value FROM app_settings WHERE key = ?`).bind(HOLD).first<{ value: string }>())?.value ?? null;
export async function hold(on: boolean) {
  await (on
    ? db.prepare(`INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`).bind(HOLD, now(), now())
    : db.prepare(`DELETE FROM app_settings WHERE key = ?`).bind(HOLD)).run();
}
/** How many, never who. */
export async function under13() {
  const [held, n] = await Promise.all([heldSince(), db.prepare(
    `SELECT COUNT(CASE WHEN age_ok_at IS NULL THEN 1 END) AS waiting, COUNT(age_ok_at) AS allowed
       FROM users WHERE role = 'student' AND under_13_at IS NOT NULL`,
  ).first<{ waiting: number; allowed: number }>()]);
  return { heldSince: held, waiting: n?.waiting ?? 0, allowed: n?.allowed ?? 0 };
}

// ------------------------------------------------------------- the question

/** A class they gave a code for. They join it once they've said they're old enough, or a parent has said yes. */
export async function holdClass(user: AppUser, code: string) {
  const cls = await db.prepare(`SELECT id FROM classes WHERE join_code = ? AND archived = 0 AND org_id = ?`)
    .bind(code.trim().toUpperCase(), user.org_id).first<{ id: string }>();
  if (!cls) throw new HttpError(404, "No class matches that code");
  const before = await askOf(user.id);
  const ids = new Set<string>(before ? JSON.parse(before.class_ids) : []).add(cls.id);
  await db.prepare(
    `INSERT INTO parent_asks (user_id, class_ids, created_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET class_ids = excluded.class_ids`,
  ).bind(user.id, JSON.stringify([...ids]), now()).run();
}

async function joinHeld(user: AppUser) {
  const ask = await askOf(user.id);
  for (const id of ask ? JSON.parse(ask.class_ids) as string[] : []) {
    const cls = await db.prepare(`SELECT join_code FROM classes WHERE id = ?`).bind(id).first<{ join_code: string }>();
    // One that has filled up, closed or gone shouldn't keep them out of the rest.
    if (cls) await joinClass(user, cls.join_code).catch(() => {});
  }
}

/** They're 13 or over: like any other student from here on. */
export async function passed(user: AppUser) {
  await db.prepare(`UPDATE users SET age_ok_at = ? WHERE id = ? AND age_ok_at IS NULL AND under_13_at IS NULL`).bind(now(), user.id).run();
  await joinHeld(user);
  await db.prepare(`DELETE FROM parent_asks WHERE user_id = ?`).bind(user.id).run();
}

/** They're under 13: from here on they wait for a parent. */
export async function startWaiting(user: AppUser) {
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO parent_asks (user_id, created_at) VALUES (?, ?)`).bind(user.id, now()),
    db.prepare(`UPDATE users SET under_13_at = ?, picture = NULL WHERE id = ? AND role = 'student' AND age_ok_at IS NULL AND under_13_at IS NULL`).bind(now(), user.id),
  ]);
}

// ----------------------------------------------------------- while they wait

export async function requireWaiting(c: Context): Promise<AppUser> {
  const user = await currentUser(c);
  if (!user) throw new HttpError(401, "Not signed in");
  if (ageGate(user) !== "waiting") throw new HttpError(409, "You don't need this any more. Reload the page.");
  return user;
}

/** Classes they're on the list of, or gave a code for. */
const THEIRS = `c.archived = 0 AND c.org_id = ? AND (
    c.id IN (SELECT class_id FROM enrollments WHERE user_id = ? AND status = 'active')
    OR c.id IN (SELECT j.value FROM parent_asks k, json_each(k.class_ids) j WHERE k.user_id = ?))`;
const theirArgs = (u: AppUser) => [u.org_id, u.id, u.id];

export async function waitingClasses(user: AppUser) {
  return (await db.prepare(`SELECT c.id, c.name, t.name AS teacher FROM classes c JOIN users t ON t.id = c.owner_id WHERE ${THEIRS} ORDER BY c.name`)
    .bind(...theirArgs(user)).all<{ id: string; name: string; teacher: string }>()).results ?? [];
}

export async function waitingNotebooks(user: AppUser) {
  return (await db.prepare(
    `SELECT n.id, n.title, n.accent_color AS color, c.name AS className,
            (SELECT COUNT(*) FROM pages p WHERE p.notebook_id = n.id AND p.archived = 0) AS pages
       FROM notebooks n JOIN classes c ON c.id = n.class_id
      WHERE n.kind = 'class' AND n.status = 'published' AND n.archived = 0 AND ${THEIRS}
      ORDER BY n.updated_at DESC LIMIT 100`,
  ).bind(...theirArgs(user)).all<{ id: string; title: string; color: string; className: string; pages: number }>()).results ?? [];
}

/** A notebook a waiting child may open, or a 404. */
export async function waitingNotebook(user: AppUser, id: string) {
  const nb = await db.prepare(
    `SELECT n.* FROM notebooks n JOIN classes c ON c.id = n.class_id
      WHERE n.id = ? AND n.kind = 'class' AND n.status = 'published' AND n.archived = 0 AND ${THEIRS}`,
  ).bind(id, ...theirArgs(user)).first<any>();
  if (!nb) throw new HttpError(404, "Notebook not found");
  return nb;
}

// ----------------------------------------------------------------- the email

/** Gmail ignores dots and anything after a plus, and so do we when a child types their own address. */
function sameInbox(a: string, b: string) {
  const plain = (e: string) => {
    const [name, host] = e.split("@");
    const base = name.split("+")[0];
    return `${/^(gmail|googlemail)\.com$/.test(host) ? `${base.replaceAll(".", "")}@gmail.com` : `${base}@${host}`}`;
  };
  return plain(a) === plain(b);
}

/** A new link for a parent. Earlier ones keep working, so it doesn't matter which email they open. */
async function newLink(userId: string) {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
  await db.prepare(`INSERT INTO parent_links (id, user_id, created_at) VALUES (?, ?, ?)`).bind(await sha256(token), userId, now()).run();
  return token;
}

async function send(to: string, subject: string, content: Parameters<typeof renderEmail>[0]) {
  const r = await mailer.send({ to, subject, ...renderEmail(content) });
  if (r && r.success === false) throw new Error("Provider reported the send as unsuccessful.");
}
/** The parent's address stays out of the log, and out of `mail_log`, which a school's admin can read. */
const quietly = (what: string, address: string, err: unknown) =>
  console.error(what, (err instanceof Error ? err.message : String(err)).replaceAll(address, "(address)"));

/**
 * Write to a parent. The token rides in the address's fragment, so opening the
 * link tells the server nothing: the page there sends the answer (`Parent.tsx`).
 */
export async function askParent(user: AppUser, address: string, skipMail = false): Promise<{ token: string }> {
  if (sameInbox(address, user.email)) throw new HttpError(400, "That's your own email. Type a parent's or guardian's.");
  if (await heldSince()) throw new HttpError(409, "We aren't asking parents right now. You can still try your notebooks.");
  const before = await askOf(user.id);
  if (!before) throw new HttpError(409, "Sign out, then sign in again.");
  if (before.sends >= MAX_ASKS) throw new HttpError(429, "We've sent all the emails we can. Ask your parent to look in their spam folder too.");
  const recent = await db.prepare(`SELECT COUNT(*) AS n FROM parent_asks WHERE email = ? AND asked_at > ? AND user_id <> ?`)
    .bind(address, new Date(Date.now() - DAY_MS).toISOString(), user.id).first<{ n: number }>();
  if ((recent?.n ?? 0) >= ASKS_PER_PARENT) throw new HttpError(429, "That address has had a lot of these today. Try again tomorrow.");

  const at = now();
  // Counted before it's sent, so pressing twice can't send more than the limit.
  const claimed = await db.prepare(`UPDATE parent_asks SET email = ?, sends = sends + 1, asked_at = ? WHERE user_id = ? AND ok_at IS NULL AND sends < ?`)
    .bind(address, at, user.id, MAX_ASKS).run();
  if (!claimed.meta.changes) throw new HttpError(409, "Something changed. Reload the page.");
  // An address typed wrong is somebody else's, and shouldn't be able to answer any more.
  if (before.email && before.email !== address) await db.prepare(`DELETE FROM parent_links WHERE user_id = ?`).bind(user.id).run();
  const token = await newLink(user.id);
  if (skipMail) return { token };

  const [cls] = await waitingClasses(user);
  const name = plainName(user.name, "Your child");
  try {
    await send(address, `May ${name} use Notesanity?`, askEmail(name, cls ? plainName(cls.teacher, "Their teacher") : null, answerBy(at), origin(), token));
  } catch (err) {
    quietly("parent email failed", address, err);
    // Kept as it was, so the page doesn't say that an email is on its way.
    await db.prepare(`UPDATE parent_asks SET email = ?, sends = ?, asked_at = ? WHERE user_id = ?`).bind(before.email, before.sends, before.asked_at, user.id).run();
    throw new HttpError(503, "We couldn't send that email. Check the address, or try again in a while.");
  }
  return { token };
}

// ------------------------------------------------------------- their answer

export interface FromLink { user: AppUser; ask: Ask }
export async function childOfLink(token: unknown): Promise<FromLink> {
  const ask = await db.prepare(`SELECT k.* FROM parent_links p JOIN parent_asks k ON k.user_id = p.user_id WHERE p.id = ?`)
    .bind(await sha256(typeof token === "string" ? token : "")).first<Ask>();
  const user = ask && await userWithSchool(ask.user_id);
  if (!ask || !user || user.role !== "student") {
    throw new HttpError(410, "This link doesn't work any more. That can mean the permission was taken back, nobody answered in time, or your child typed a different address after yours.");
  }
  return { user, ask };
}

/** Yes: they're in their classes from here on. */
export async function allowChild({ user, ask }: FromLink) {
  if (ask.ok_at) return;
  const at = now();
  await db.batch([
    db.prepare(`UPDATE parent_asks SET ok_at = ? WHERE user_id = ? AND ok_at IS NULL`).bind(at, user.id),
    db.prepare(`UPDATE users SET age_ok_at = ? WHERE id = ? AND age_ok_at IS NULL`).bind(at, user.id),
  ]);
  await joinHeld(user);
  await db.prepare(`UPDATE parent_asks SET class_ids = '[]' WHERE user_id = ?`).bind(user.id).run();
}

/** The parent says they've turned 13, or that the date was a slip. Then we don't need the parent's address. */
export async function grownUp(child: FromLink) {
  await allowChild(child);
  await db.batch([
    db.prepare(`UPDATE users SET under_13_at = NULL WHERE id = ?`).bind(child.user.id),
    db.prepare(`DELETE FROM parent_links WHERE user_id = ?`).bind(child.user.id),
    db.prepare(`DELETE FROM parent_asks WHERE user_id = ?`).bind(child.user.id),
  ]);
}

/**
 * A parent said no, took it back or never answered: account, work and places
 * on class lists all go, now. The classes they were in count one more in
 * `classes.too_young`, so the teacher knows that it happened and not who.
 * False for someone with classes of their own, which a person has to look at.
 */
export async function forgetStudent(user: AppUser, tellTeacher = true): Promise<boolean> {
  const owns = await db.prepare(`SELECT 1 AS yes FROM classes WHERE owner_id = ? LIMIT 1`).bind(user.id).first();
  if (user.role !== "student" || user.is_superadmin || owns) return false;
  if (tellTeacher) await db.prepare(`UPDATE classes AS c SET too_young = too_young + 1 WHERE ${THEIRS}`).bind(...theirArgs(user)).run();
  await eraseUserNow(user.id, "parent");
  return true;
}

// ---------------------------------------------------------------- every hour

/** The day after a yes, one more email that says how to take it back. The rules ask for it. */
export async function thankParents(at = new Date()) {
  const { results } = await db.prepare(
    `SELECT k.user_id, k.email, u.name FROM parent_asks k JOIN users u ON u.id = k.user_id WHERE k.ok_at < ? AND k.thanked_at IS NULL ORDER BY k.ok_at LIMIT 50`,
  ).bind(new Date(at.getTime() - 20 * 3_600_000).toISOString()).all<{ user_id: string; email: string; name: string }>();
  let sent = 0;
  for (const r of results ?? []) {
    const mine = await db.prepare(`UPDATE parent_asks SET thanked_at = ? WHERE user_id = ? AND thanked_at IS NULL`).bind(at.toISOString(), r.user_id).run();
    if (!mine.meta.changes) continue;
    try {
      const name = plainName(r.name, "Your child");
      await send(r.email, `You said ${name} may use Notesanity`, thanksEmail(name, origin(), await newLink(r.user_id)));
      sent++;
    } catch (err) {
      quietly("thank-you to a parent failed", r.email, err);
      await db.prepare(`UPDATE parent_asks SET thanked_at = NULL WHERE user_id = ?`).bind(r.user_id).run();
    }
  }
  return sent;
}

/** Nobody answered in time: a parent we wrote to, a child who never gave an address, or a newcomer who left the question open. */
export async function forgetUnanswered(at = new Date()) {
  const cut = new Date(at.getTime() - DAYS_TO_ANSWER * DAY_MS).toISOString();
  const { results } = await db.prepare(
    `SELECT u.id, u.under_13_at FROM users u JOIN orgs o ON o.id = u.org_id AND o.solo = 1 LEFT JOIN parent_asks k ON k.user_id = u.id
      WHERE u.role = 'student' AND u.age_ok_at IS NULL AND (
        (u.under_13_at IS NOT NULL AND COALESCE(k.asked_at, u.under_13_at) < ?)
        OR (u.under_13_at IS NULL AND k.created_at < ? AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.user_id = u.id)))
      LIMIT 50`,
  ).bind(cut, cut).all<{ id: string; under_13_at: string | null }>();
  let deleted = 0;
  for (const r of results ?? []) {
    const user = await userWithSchool(r.id);
    if (user && (await forgetStudent(user, !!r.under_13_at))) deleted++;
  }
  return deleted;
}
