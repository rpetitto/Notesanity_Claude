/** The question about age, a child under 13 waiting for a parent, and the parent's answer. How it works is in `lib/parents.ts`. */

import { isBirthMonth, oldEnough } from "../../shared/age";
import { app, cron, db } from "../platform";
import {
  MAX_ASKS, allowChild, answerBy, askOf, askParent, childOfLink, forgetStudent, forgetUnanswered, grownUp, heldSince, hold, holdClass,
  passed, requireWaiting, startWaiting, thankParents, under13, waitingClasses, waitingNotebook, waitingNotebooks,
} from "../lib/parents";
import { plainName } from "../lib/parent-emails";
import { HttpError, ageGate, currentUser, handler, param, throttle } from "../lib/session";
import { requireSuperadmin } from "./admin";
import { devLinks } from "./auth";

/** When were you born? Looked at here and dropped: what's kept is which side of 13, and when they said so. Answered once. */
app.post("/api/auth/age", handler(async (c) => {
  const user = await currentUser(c);
  if (!user) throw new HttpError(401, "Not signed in");
  const { year, month } = await c.req.json<{ year?: unknown; month?: unknown }>();
  if (!isBirthMonth(year, month)) throw new HttpError(400, "Enter the month and year you were born.");
  const gate = ageGate(user);
  if (gate !== "ask") return c.json({ ok: gate === null });
  const ok = oldEnough(year as number, month as number);
  await (ok ? passed(user) : startWaiting(user));
  return c.json({ ok });
}));

// ------------------------------------------------------------- the child

app.get("/api/waiting", handler(async (c) => {
  const user = await requireWaiting(c);
  const [ask, classes, notebooks, held] = await Promise.all([askOf(user.id), waitingClasses(user), waitingNotebooks(user), heldSince()]);
  return c.json({
    held: !!held, parent: ask?.email || null, asksLeft: MAX_ASKS - (ask?.sends ?? 0),
    deleteOn: answerBy(ask?.asked_at ?? user.under_13_at!),
    classes: classes.map(({ name, teacher }) => ({ name, teacher })), notebooks,
  });
}));

app.post("/api/waiting/ask", handler(async (c) => {
  const user = await requireWaiting(c);
  await throttle(c, "strict", "ask-parent", user.id);
  const address = String((await c.req.json<{ email?: string }>()).email ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || address.length > 254) throw new HttpError(400, "Enter a valid email address.");
  const { token } = await askParent(user, address, devLinks(c));
  return c.json({ ok: true, ...(devLinks(c) ? { devLink: `/parent#${token}` } : {}) });
}));

app.post("/api/waiting/join", handler(async (c) => {
  const user = await requireWaiting(c);
  await throttle(c, "strict", "join", user.id);
  await holdClass(user, String((await c.req.json<{ code?: string }>()).code ?? ""));
  return c.json({ ok: true });
}));

/** The pages of a class notebook to try. Nothing here reads or writes anything of theirs, and no answer key comes with it. */
app.get("/api/waiting/notebooks/:id", handler(async (c) => {
  const user = await requireWaiting(c);
  const nb = await waitingNotebook(user, param(c, "id"));
  const [pages, fields, marks] = await db.batch([
    db.prepare(`SELECT id, seq, asset_key, source_index, width, height, label, group_name, pattern, pattern_color FROM pages WHERE notebook_id = ? AND archived = 0 ORDER BY seq`).bind(nb.id),
    db.prepare(`SELECT id, page_id, type, x, y, w, h, label, options, prompt, content, media_key IS NOT NULL AS has_media FROM fields WHERE notebook_id = ? AND archived = 0`).bind(nb.id),
    db.prepare(`SELECT page_id AS pageId, published_data AS data FROM page_annotations WHERE notebook_id = ? AND published_data <> ''`).bind(nb.id),
  ]);
  return c.json({ notebook: { id: nb.id, title: nb.title }, pages: pages.results, fields: fields.results, masterAnnotations: marks.results });
}));

// ------------------------------------------------------------ the parent

/** `look` changes nothing. `yes` gives permission, `no` refuses it or takes it back, and `grown` says that they're 13 now. */
app.post("/api/parent", handler(async (c) => {
  const { token, answer } = await c.req.json<{ token?: string; answer?: string }>();
  await throttle(c, "strict", "parent", String(token ?? "").slice(0, 80));
  const child = await childOfLink(token);
  const name = plainName(child.user.name, "Your child");
  const held = !child.ask.ok_at && !!(await heldSince());
  switch (answer) {
    case "look": return c.json({ name, okAt: child.ask.ok_at, answerBy: answerBy(child.ask.asked_at ?? child.ask.created_at), held });
    case "yes":
      if (held) throw new HttpError(409, "We aren't opening accounts for students under 13 right now, so we haven't taken your yes.");
      await allowChild(child);
      break;
    case "grown": await grownUp(child); break;
    case "no":
      // Somebody with classes of their own would lose those too, so a person has to look.
      if (!(await forgetStudent(child.user))) throw new HttpError(409, "We can't delete this account by ourselves. Write to us from the contact page and we'll do it.");
      break;
    default: throw new HttpError(400, "Say what you'd like to do.");
  }
  return c.json({ name, okAt: answer === "no" ? null : child.ask.ok_at ?? new Date().toISOString() });
}));

// ------------------------------------------------------- running Notesanity

app.get("/api/admin/under-13", handler(async (c) => {
  await requireSuperadmin(c);
  return c.json(await under13());
}));
app.put("/api/admin/under-13", handler(async (c) => {
  await requireSuperadmin(c);
  await hold((await c.req.json<{ held?: boolean }>()).held === true);
  return c.json(await under13());
}));

/** Same hourly slot shape as the other clean-ups in `index.ts`. */
cron("parents", "* * * * *", async () => {
  if (new Date().getUTCMinutes() !== 41) return { skipped: true };
  return { thanked: await thankParents(), deleted: await forgetUnanswered() };
});
