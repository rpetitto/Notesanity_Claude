import type { Context } from "hono";
import { currentEnv, db } from "../platform";
import { HttpError, roleForDomain, orgForDomain } from "./session";
import { queueMail } from "./mailqueue";
import { cookieValues, setSiteCookie } from "./subdomain";

/**
 * The questions asked of someone new whom no school is vouching for.
 *
 * A school answers for its students' ages and its teachers' jobs. In a
 * teacher's own space there is no school, so the person is asked: a student
 * when they were born, a teacher whether they are an adult who teaches. Asked
 * once, before the account is first used, and only after the address is proven,
 * so that being asked never tells a stranger who has an account.
 */

/** Youngest a student can be without their school's say-so: under this, US law wants a parent's or school's consent. */
const MIN_AGE = 13;

export type Question = "birth" | "adult";
export interface Answers { birthYear?: unknown; birthMonth?: unknown; adult?: unknown }

/** Never says what age would have worked: that would be an invitation to try again. */
export const NOT_OLD_ENOUGH = "You can't use Notesanity on your own yet. Ask your teacher about using it through your school.";

const GATE_COOKIE = "notesanity_age";
/** Long enough that going back to change the answer doesn't work; short enough not to lock a shared computer for the day. */
const GATE_SECONDS = 3600;

export const askedTooYoung = (c: Context) => cookieValues(c, GATE_COOKIE).includes("1");
export const rememberTooYoung = (c: Context) => setSiteCookie(c, GATE_COOKIE, "1", GATE_SECONDS);

/** Whether someone born that month has surely turned MIN_AGE. In the month itself we can't know, so not yet. */
export function oldEnough(year: number, month: number, today = new Date()): boolean {
  return (today.getUTCFullYear() - year) * 12 + (today.getUTCMonth() + 1 - month) > MIN_AGE * 12;
}

/**
 * Check the answer to `question`. Returns "ask" when there isn't a usable one,
 * "young" for someone who can't come in, and "ok" otherwise. The date of birth
 * is looked at here and goes no further: nothing stores it.
 */
export function checkAnswer(question: Question, a: Answers): "ok" | "ask" | "young" {
  if (question === "adult") return a.adult === true || a.adult === "1" ? "ok" : "ask";
  const year = Number(a.birthYear), month = Number(a.birthMonth);
  const thisYear = new Date().getUTCFullYear();
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12 || year < thisYear - 110 || year > thisYear) return "ask";
  return oldEnough(year, month) ? "ok" : "young";
}

/** Forget an address that asked to come in and couldn't. An account a teacher already made for it is theirs to remove. */
export async function forgetAddress(email: string) {
  const known = await db.prepare(`SELECT 1 AS yes FROM users WHERE email = ?`).bind(email).first();
  await db.batch([
    db.prepare(`DELETE FROM auth_tokens WHERE email = ?`).bind(email),
    ...(known ? [] : [db.prepare(`DELETE FROM mail_log WHERE address = ?`).bind(email)]),
  ]);
}

/**
 * Whether a new teacher on this school's address waits for an admin. Only when
 * the address itself can't say (staff and students share the domain, so a
 * student could choose Teacher), and only when there is an admin to say yes.
 */
export async function teacherWaits(orgId: string, email: string): Promise<boolean> {
  const domain = email.split("@")[1] ?? "";
  const org = await orgForDomain(domain);
  if (!org || org.id !== orgId || roleForDomain(org, domain) !== "pending") return false;
  return (await adminsOf(orgId)).length > 0;
}

async function adminsOf(orgId: string) {
  const rows = await db
    .prepare(`SELECT email FROM users WHERE org_id = ? AND is_admin = 1 AND blocked_at IS NULL ORDER BY last_seen_at DESC LIMIT 5`)
    .bind(orgId)
    .all<{ email: string }>();
  return rows.results ?? [];
}

const home = () => `https://${String((currentEnv() as Record<string, unknown>).BASE_DOMAIN || "notesanity.com")}`;

/** Tell the school's admins someone is waiting; without this they'd only find out by looking. */
export async function askAdmins(orgId: string, person: { name: string; email: string }) {
  for (const admin of await adminsOf(orgId)) {
    await queueMail({
      address: admin.email, kind: "teacher_request", orgId,
      subject: "Someone is waiting to be confirmed as a teacher",
      content: {
        preheader: `${person.email} signed up as a teacher at your school.`,
        heading: "Is this one of your teachers?",
        body: [
          `${person.name === person.email ? person.email : `${person.name} (${person.email})`} signed up as a teacher. Your staff and students share an email domain, so we check with you first.`,
          "On the Admin page, find them at the top of People and choose Teacher or Student. Until then they can't see or make anything.",
        ],
        action: { label: "Open the Admin page", url: `${home()}/admin` },
      },
    });
  }
}

export async function tellConfirmed(orgId: string, email: string) {
  await queueMail({
    address: email, kind: "teacher_confirmed", orgId,
    subject: "You're confirmed as a teacher on Notesanity",
    content: {
      preheader: "Your school's admin confirmed your account.",
      heading: "You're all set",
      body: ["Your school's admin confirmed you as a teacher. Sign in and your classes are ready to build."],
      action: { label: "Open Notesanity", url: home() },
    },
  });
}

export class TooYoungError extends HttpError {
  constructor() { super(403, NOT_OLD_ENOUGH); }
}
