// Late joiners: the prompt to give students who arrive after work was set the
// class's earlier assignments, with fresh due dates, excusing the rest.
//   tests/e2e/run.sh backfill
import { openLink } from "./open-link.mjs";
import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";

const [B, PDF, SHOTS = "/tmp/backfill-shots"] = process.argv.slice(2);
mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? ` — ${d}` : ""}`); };

function session() {
  let cookie = "";
  const call = async (m, p, body, isForm) => {
    const r = await fetch(B + p, { method: m, headers: isForm ? { cookie } : { "content-type": "application/json", cookie }, body: body ? (isForm ? body : JSON.stringify(body)) : undefined });
    const sc = r.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    const t = await r.text();
    if (!r.ok) { const e = new Error(`${m} ${p} ${r.status} ${t}`); e.status = r.status; throw e; }
    const j = t ? JSON.parse(t) : {};
    if (p === "/api/auth/password/register") {
      const fr = await openLink(j.devLink, cookie);
      const sc2 = fr.headers.get("set-cookie");
      if (sc2) cookie = sc2.split(";")[0];
    }
    return j;
  };
  call.cookie = () => cookie;
  return call;
}
const status = async (fn) => { try { await fn(); return 200; } catch (e) { return e.status ?? 0; } };

const PW = "correct-horse-battery";
const T = session();
await T("POST", "/api/auth/password/register", { email: "lee@example.edu", password: PW, name: "Ms. Lee", door: "teacher" });
await T("PATCH", "/api/org", { teacherDomains: "example.edu", studentDomains: "students.example.edu" });
for (const tour of ["teacher.home", "teacher.class", "teacher.notebook"]) await T("POST", "/api/me/tours", { tour, status: "dismissed" }).catch(() => {});
const cls = (await T("POST", "/api/classes", { name: "Period 2 Biology" })).class;
const f = new FormData();
f.append("file", new Blob([readFileSync(PDF)], { type: "application/pdf" }), "w.pdf");
f.append("title", "Cells unit");
const nb = (await T("POST", `/api/classes/${cls.id}/notebooks`, f, true)).notebook.id;
await T("POST", `/api/notebooks/${nb}/pages`, { pages: [{ sourceIndex: 0, width: 612, height: 792 }, { sourceIndex: 1, width: 612, height: 792 }] });
await T("POST", `/api/notebooks/${nb}/publish`, {});
const pages = (await T("GET", `/api/notebooks/${nb}`)).pages;
const code = (await T("GET", `/api/classes/${cls.id}`)).class.joinCode;

const join = async (email, name) => {
  const S = session();
  await S("POST", "/api/auth/password/register", { email, password: PW, name, door: "student" });
  await S("POST", "/api/classes/join", { code });
  return { S, id: (await S("GET", "/api/me")).user.id };
};
const mike = await join("mike@students.example.edu", "Mike Anderson");

const day = 86400_000;
const make = async (title, extra) => (await T("POST", `/api/classes/${cls.id}/assignments`, {
  title, notebookId: nb, pageIds: [pages[0].id], status: "active", grading: "points", pointsMax: 10, ...extra,
})).assignment.id;
const quiz = await make("Cell parts quiz", { dueAt: new Date(Date.now() - 6 * day).toISOString() });
const lab = await make("Microscope lab", { dueAt: new Date(Date.now() - 2 * day).toISOString() });
const essay = await make("Mitosis write-up", { dueAt: new Date(Date.now() + 12 * day).toISOString() });
const classDue = {};
for (const a of (await T("GET", `/api/classes/${cls.id}/assignments`)).assignments) classDue[a.id] = a.dueAt;

check("a student who was there first doesn't trigger the prompt", (await T("GET", `/api/classes/${cls.id}/backfill`)).students.length === 0);

const nora = await join("nora@students.example.edu", "Nora Patel");
const omar = await join("omar@students.example.edu", "Omar Haddad");
const bf = await T("GET", `/api/classes/${cls.id}/backfill`);
check("late joiners are waiting on the prompt", bf.students.map((s) => s.name).sort().join(",") === "Nora Patel,Omar Haddad", bf.students.map((s) => s.name).join(","));
check("with the class's active work", bf.assignments.length === 3);

// Someone else's class is off limits, and so is a student.
const other = session();
await other("POST", "/api/auth/password/register", { email: "kim@example.edu", password: PW, name: "Mr. Kim", door: "teacher" });
check("another teacher can't read the prompt", (await status(() => other("GET", `/api/classes/${cls.id}/backfill`)))>= 403);
check("another teacher can't settle it", (await status(() => other("POST", `/api/classes/${cls.id}/backfill`, { studentIds: [nora.id], assignmentIds: [] }))) >= 403);
check("a student can't settle it", (await status(() => nora.S("POST", `/api/classes/${cls.id}/backfill`, { studentIds: [nora.id], assignmentIds: [] }))) >= 403);

const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
{ const [n, v] = T.cookie().split("="); await ctx.addCookies([{ name: n, value: v, url: B }]); }
const p = await ctx.newPage();
p.setDefaultTimeout(10000);
p.on("pageerror", (e) => console.log("pageerror:", e.message));
await p.goto(`${B}/classes/${cls.id}`);
const dialog = p.getByRole("dialog", { name: /Give new students the work so far/ });
await dialog.waitFor();
check("the prompt comes up by itself", await dialog.isVisible());
check("it names both newcomers", (await dialog.locator("[data-testid=backfill-students] label").count()) === 2);
const boxes = dialog.locator("[data-testid=backfill-assignments] input[type=checkbox]");
check("every assignment starts ticked", (await boxes.count()) === 3 && (await boxes.evaluateAll((els) => els.every((e) => e.checked))));
check("past-due work is marked", (await dialog.getByText("Past due", { exact: true }).count()) === 2);
check("a fresh due date is offered for work due before it", /Moves 2 due dates/.test(await dialog.locator("[data-testid=backfill-dates]").innerText()));
await p.screenshot({ path: `${SHOTS}/1-prompt.png` });

await dialog.getByText("Microscope lab").click();
check("unticking says what happens to it", /1 unticked will be excused/.test(await dialog.innerText()));
check("…and the date note follows", /Moves 1 due date\b/.test(await dialog.locator("[data-testid=backfill-dates]").innerText()));
const newDueLocal = await dialog.getByLabel("New due date for late joiners").inputValue();
await dialog.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${SHOTS}/2-unticked.png` });
await dialog.getByRole("button", { name: /Assign 2 to 2 students/ }).click();
await dialog.waitFor({ state: "detached" });
check("the banner goes once it's answered", (await p.getByText(/joined after you'd set work/).count()) === 0);

const newDue = new Date(newDueLocal).getTime();
const noraList = (await nora.S("GET", `/api/classes/${cls.id}/assignments`)).assignments;
check("excused work is gone from the student's list", !noraList.some((a) => a.id === lab), noraList.map((a) => a.title).join(", "));
check("…and from their list across classes", !(await nora.S("GET", "/api/my/assignments")).assignments.some((a) => a.id === lab));
check("…and from their grades", !(await nora.S("GET", `/api/classes/${cls.id}/my-grades`)).assignments?.some?.((a) => a.id === lab));
const q = noraList.find((a) => a.id === quiz);
check("past-due work they got has the new date", q && new Date(q.dueAt).getTime() === newDue, q?.dueAt);
const e = noraList.find((a) => a.id === essay);
check("a class date later than the new one stays", e && e.dueAt === classDue[essay], `${e?.dueAt} vs ${classDue[essay]}`);
const mikeList = (await mike.S("GET", `/api/classes/${cls.id}/assignments`)).assignments;
check("the students who were there first are untouched", mikeList.length === 3 && mikeList.find((a) => a.id === quiz).dueAt === classDue[quiz]);
check("Omar got the same as Nora", (await omar.S("GET", `/api/classes/${cls.id}/assignments`)).assignments.length === 2);
const counts = (await T("GET", `/api/classes/${cls.id}/assignments`)).assignments;
check("the lab counts only the students who have it", counts.find((a) => a.id === lab).total === 1 && counts.find((a) => a.id === quiz).total === 3,
  counts.map((a) => `${a.title}:${a.total}`).join(" "));

await p.goto(`${B}/classes/${cls.id}/gradebook`);
await p.locator("[data-testid=gradebook]").waitFor();
const gb = await p.locator("[data-testid=gradebook] tbody").innerText();
check("the gradebook shows the excused work as Excused, not Missing", (gb.match(/Excused/g) ?? []).length === 2, gb.replace(/\s+/g, " "));
check("the newcomers aren't Missing on the quiz any more", (gb.match(/Missing/g) ?? []).length === 2, gb.replace(/\s+/g, " ")); // Mike's quiz + lab
await p.screenshot({ path: `${SHOTS}/3-gradebook.png` });
const csv = await (await fetch(`${B}/api/classes/${cls.id}/gradebook.csv`, { headers: { cookie: T.cookie() } })).text();
check("the CSV says Excused too", /Nora Patel.*Excused/.test(csv));

await p.goto(`${B}/classes/${cls.id}`);
await p.waitForTimeout(1500);
check("the prompt doesn't come back once answered", (await dialog.count()) === 0);

// Taking it back, from the grading screen's side.
check("a student can't excuse themselves", (await status(() => nora.S("POST", `/api/assignments/${quiz}/excuse`, { studentId: nora.id, excused: true }))) === 403);
await T("POST", `/api/assignments/${lab}/excuse`, { studentId: nora.id, excused: false });
check("un-excusing gives it back", (await nora.S("GET", `/api/classes/${cls.id}/assignments`)).assignments.some((a) => a.id === lab));
await mike.S("POST", `/api/assignments/${quiz}/submit`, {});
check("handed-in work can't be excused", (await status(() => T("POST", `/api/assignments/${quiz}/excuse`, { studentId: mike.id, excused: true }))) === 409);

// A newcomer later on brings the prompt up again.
await join("pat@students.example.edu", "Pat Lin");
await p.goto(`${B}/classes/${cls.id}`);
await dialog.waitFor();
check("a later newcomer brings it back up", /Pat Lin/.test(await dialog.innerText()));
await dialog.getByRole("button", { name: "Not now" }).click();
check("Not now leaves the banner", (await p.getByText(/Pat Lin joined after you'd set work/).count()) === 1);
await p.screenshot({ path: `${SHOTS}/4-banner.png` });
await p.reload();
await p.waitForTimeout(1500);
check("…and doesn't nag again on this visit", (await dialog.count()) === 0);

await b.close();
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
