import { currentEnv, db } from "../platform";
import { roleForDomain, orgForDomain } from "./session";
import { queueMail } from "./mailqueue";

/**
 * New teachers whom no school is vouching for yet: one opening a space of
 * their own says they're an adult who teaches, and one on a domain shared by
 * staff and students waits for an admin. Asked only after the address is
 * proven, so that being asked never tells a stranger who has an account.
 * Students with no school are asked their age instead; see `lib/parents.ts`.
 */

export type Question = "adult";
export interface Answers { adult?: unknown }
export const isAdult = (a: Answers) => a.adult === true || a.adult === "1";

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
