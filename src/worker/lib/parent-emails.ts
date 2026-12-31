/** The two emails a parent of a student under 13 gets (`lib/parents.ts`). */

import type { EmailContent } from "./email";

/**
 * A name somebody typed, on its way into a stranger's inbox: letters only, so
 * it can't carry a link or an advert. An account with no name has its address
 * there instead, so the start of that stands in.
 */
export const plainName = (name: string, or: string) =>
  name.split("@")[0].replace(/[^\p{L}\p{M}' -]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40).trim()
    .replace(/(^|\s)\p{Ll}/gu, (x) => x.toUpperCase()) || or;
export const firstName = (name: string) => name.split(" ")[0];

const day = (d: Date) => new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "America/New_York" }).format(d);

/** What the privacy notice says we hold on a student, in short. Keep the two in step. */
const keeps = (who: string) => [
  { title: "What we keep", detail: `${who}'s name and email address, their classes, what they write, type and add to their notebook pages (photos included), when they worked on them, and their teacher's comments and grades.` },
  { title: "Who sees it", detail: "The teachers of their classes, and family members a teacher gives a code to. The companies that store our data and send our email handle it for us. We don't sell it, show ads or send it to an AI." },
  { title: "What's switched off under 13", detail: "Voice recordings, their Google picture, and sending their work or grades to Google Classroom." },
];

/** US children's privacy rules (16 CFR 312.4(c)(1)) list what this has to say. Read them before taking anything out. */
export function askEmail(name: string, teacher: string | null, by: Date, origin: string, token: string): EmailContent {
  const who = firstName(name);
  return {
    preheader: `${who} is under 13 and needs a parent's permission to use Notesanity.`,
    heading: `May ${name} use Notesanity?`,
    body: [
      `${name} told us they're under 13 and gave us your email address, so that we could ask you.${teacher ? ` ${teacher} teaches a class they want to join.` : ""}`,
      "Notesanity is where teachers hand out worksheets and notebooks, and students write on them. A child needs a parent's permission before we save anything they do. Until you say yes, they can open the pages and try writing on them, and none of it is saved.",
      `Press the button and that's it: you've given permission. If you don't, we'll delete your email address and what we have about ${who} after ${day(by)}.`,
    ],
    list: keeps(who),
    action: { label: `Yes, ${who} may use Notesanity`, url: `${origin}/parent#${token}` },
    links: [
      { label: "No, delete what you have", url: `${origin}/parent#no.${token}` },
      { label: "Read our privacy notice", url: `${origin}/privacy#coppa` },
      { label: "Ask us something", url: `${origin}/contact` },
    ],
    note: "Only a parent or guardian can say yes. You can take it back at any time with the same button, and ask us to show you or delete what we have.",
  };
}

export function thanksEmail(name: string, origin: string, token: string): EmailContent {
  const who = firstName(name);
  return {
    preheader: "Here's how to take it back, if you ever want to.",
    heading: `You said ${name} may use Notesanity`,
    body: [
      `Thank you. ${who}'s work in Notesanity is being saved now, so that their teacher can see it. We're writing once more to be sure it was you.`,
      `If it wasn't, or you change your mind, press the button and take it back. We'll delete ${who}'s account and everything in it. The button keeps working, so you can keep this email.`,
    ],
    list: keeps(who),
    action: { label: "See or take back permission", url: `${origin}/parent#see.${token}` },
    links: [
      { label: "Read our privacy notice", url: `${origin}/privacy#coppa` },
      { label: "Ask us something, or ask for a copy", url: `${origin}/contact` },
    ],
  };
}
