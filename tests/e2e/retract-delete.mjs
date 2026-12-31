// Retracting and deleting a published class notebook, and bringing it back.
//   node tests/e2e/retract-delete.mjs http://localhost:8799 tests/e2e/fixtures/two-pages.pdf <screenshot dir>
import { openLink } from "./open-link.mjs";
import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";

const [B, PDF, SHOTS = "/tmp/retract-delete-shots"] = process.argv.slice(2);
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
const cls = (await T("POST", "/api/classes", { name: "Period 3 Chemistry" })).class;
const f = new FormData();
f.append("file", new Blob([readFileSync(PDF)], { type: "application/pdf" }), "w.pdf");
f.append("title", "Atoms unit");
const nb = (await T("POST", `/api/classes/${cls.id}/notebooks`, f, true)).notebook.id;
await T("POST", `/api/notebooks/${nb}/pages`, { pages: [{ sourceIndex: 0, width: 612, height: 792 }] });
const pages = (await T("GET", `/api/notebooks/${nb}`)).pages;
const fieldId = (await T("POST", `/api/notebooks/${nb}/fields`, { pageId: pages[0].id, type: "text", x: 60, y: 300, w: 400, h: 40, label: "Answer" })).field.id;
await T("POST", `/api/notebooks/${nb}/publish`, {});
const code = (await T("GET", `/api/classes/${cls.id}`)).class.joinCode;

const S = session();
await S("POST", "/api/auth/password/register", { email: "mia@students.example.edu", password: PW, name: "Mia Chen", door: "student" });
await S("POST", "/api/classes/join", { code });
const miaId = (await S("GET", "/api/me")).user.id;
await S("GET", `/api/notebooks/${nb}/work`);
await S("PUT", `/api/notebooks/${nb}/values`, { values: [{ fieldId, value: "Protons and neutrons" }] });
const quiz = (await T("POST", `/api/classes/${cls.id}/assignments`, { title: "Atoms quiz", notebookId: nb, pageIds: [pages[0].id], status: "active", grading: "points", pointsMax: 10 })).assignment.id;
await T("POST", `/api/assignments/${quiz}/grade`, { studentId: miaId, points: 9 });
await T("POST", `/api/assignments/${quiz}/classroom`, { courseworkId: "123456", link: "https://classroom.google.com/c/abc/a/123456/details" });

const studentSees = async () => (await S("GET", "/api/my/notebooks")).notebooks.some((n) => n.id === nb);
const studentAssignments = async () => (await S("GET", "/api/my/assignments")).assignments?.length ?? (await S("GET", "/api/my/assignments")).length;
check("before: student has the notebook", await studentSees());
check("before: student has the assignment", (await studentAssignments()) === 1);

// Delete is refused while students have it.
check("delete refused while published", (await status(() => T("DELETE", `/api/notebooks/${nb}`))) === 409);
check("student can't retract", (await status(() => S("POST", `/api/notebooks/${nb}/retract`))) >= 403);
const other = session();
await other("POST", "/api/auth/password/register", { email: "kim@example.edu", password: PW, name: "Mr. Kim", door: "teacher" });
check("another teacher can't retract", (await status(() => other("POST", `/api/notebooks/${nb}/retract`))) >= 403);
check("another teacher can't read the impact", (await status(() => other("GET", `/api/notebooks/${nb}/impact`))) >= 403);
check("another teacher can't list the class trash", (await status(() => other("GET", `/api/classes/${cls.id}/trash`))) >= 403);

// Retract.
await T("POST", `/api/notebooks/${nb}/retract`);
check("retracted: student no longer has it", !(await studentSees()));
check("retracted: student's assignment is gone", (await studentAssignments()) === 0);
check("retracted: student can't open it", (await status(() => S("GET", `/api/notebooks/${nb}/work`))) === 404);
const cv = (await T("GET", `/api/classes/${cls.id}`)).notebooks.find((n) => n.id === nb);
check("retracted: teacher sees it as a retracted draft", cv?.status === "draft" && !!cv?.retracted_at);

// Publish again: everything comes back.
await T("POST", `/api/notebooks/${nb}/publish`, {});
check("republished: student has it again", await studentSees());
const back = await S("GET", `/api/notebooks/${nb}/work`);
check("republished: student's answer is intact", back.values.some((v) => v.value === "Protons and neutrons"));
check("republished: assignment is back", (await studentAssignments()) === 1);
check("republished: retracted mark cleared", !(await T("GET", `/api/classes/${cls.id}`)).notebooks.find((n) => n.id === nb)?.retracted_at);
await T("POST", `/api/notebooks/${nb}/retract`);

const impact = await T("GET", `/api/notebooks/${nb}/impact`);
check("impact counts the student with work", impact.studentsWithWork === 1, JSON.stringify(impact));
check("impact counts assignment and grade", impact.assignments === 1 && impact.grades === 1);
check("impact lists the Classroom post", impact.classroomPosts.length === 1 && impact.classroomPosts[0].link?.startsWith("https://classroom.google.com/"));
check("delete without the typed name refused", (await status(() => T("DELETE", `/api/notebooks/${nb}`))) === 400);

// Now in the browser: menu, dialog, Recently deleted, restore.
const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
{ const [n, v] = T.cookie().split("="); await ctx.addCookies([{ name: n, value: v, url: B }]); }
const p = await ctx.newPage();
p.setDefaultTimeout(10000);
p.on("pageerror", (e) => console.log("pageerror:", e.message));

// First a published one, to see the Retract menu item.
await T("POST", `/api/notebooks/${nb}/publish`, {});
await p.goto(`${B}/classes/${cls.id}`);
await p.getByText("Atoms unit").first().waitFor();
const card = p.locator("a", { hasText: "Atoms unit" }).first();
await card.getByRole("button").last().click();
await p.getByText("Retract from students").waitFor();
await p.screenshot({ path: `${SHOTS}/1-menu-published.png` });
check("published: menu offers Retract", await p.getByText("Retract from students").count() > 0);
await p.getByText("Retract from students").click();
const rd = p.getByRole("dialog");
await rd.getByText("Nothing is deleted").waitFor();
await p.screenshot({ path: `${SHOTS}/2-retract-confirm.png` });
await rd.getByRole("button", { name: "Retract it" }).click();
await p.getByText("Retracted", { exact: true }).first().waitFor();
check("card shows Retracted", await p.getByText("Retracted", { exact: true }).count() > 0);
await p.screenshot({ path: `${SHOTS}/3-card-retracted.png` });

await card.getByRole("button").last().click();
await p.getByRole("menuitem", { name: /Delete/ }).or(p.getByText("Delete", { exact: true })).first().click();
const dd = p.getByRole("dialog");
await dd.getByText("Type the notebook's name").waitFor();
const dtext = await dd.innerText();
check("dialog shows the student count", /1 student has written in it/.test(dtext), dtext.replace(/\n/g, " | "));
check("dialog shows assignment and grade", /1 assignment built from it/.test(dtext) && /1 grade already given/.test(dtext));
check("dialog points at the Classroom post", /Google Classroom/.test(dtext) && await dd.getByRole("link", { name: /Atoms quiz/ }).count() === 1);
const del = dd.getByRole("button", { name: /Delete notebook/ });
check("delete button off until name typed", await del.isDisabled());
await dd.getByRole("textbox").fill("Atoms unit");
await p.screenshot({ path: `${SHOTS}/4-delete-dialog.png` });
check("delete button on after name typed", await del.isEnabled());
await del.click();
await p.locator("[data-testid=recently-deleted]").waitFor();
check("gone from the class list", await p.locator("a", { hasText: "Atoms unit" }).count() === 0);
check("in Recently deleted", /Atoms unit/.test(await p.locator("[data-testid=recently-deleted]").innerText()));
await p.locator("[data-testid=recently-deleted]").scrollIntoViewIfNeeded();
await p.screenshot({ path: `${SHOTS}/5-recently-deleted.png` });
check("student can't open the deleted notebook", (await status(() => S("GET", `/api/notebooks/${nb}/work`))) === 404);
check("other teacher can't restore", (await status(async () => {
  const t = (await T("GET", `/api/classes/${cls.id}/trash`)).items[0].id;
  await other("POST", `/api/classes/${cls.id}/trash/${t}/restore`);
})) >= 403);

// The main Notebooks page lists it too, and the class list didn't keep it.
await p.goto(`${B}/notebooks`);
await p.locator("[data-testid=recently-deleted]").waitFor();
check("Notebooks page: Recently deleted lists it with its class", /Atoms unit/.test(await p.locator("[data-testid=recently-deleted]").innerText()) && /Period 3 Chemistry/.test(await p.locator("[data-testid=recently-deleted]").innerText()));
await p.locator("[data-testid=recently-deleted]").scrollIntoViewIfNeeded();
await p.screenshot({ path: `${SHOTS}/5b-notebooks-page-trash.png` });
check("other teacher's Notebooks-page trash is empty", (await other("GET", "/api/my/trash")).items.length === 0);
await p.goto(`${B}/classes/${cls.id}`);
await p.locator("[data-testid=recently-deleted]").waitFor();
await p.locator("[data-testid=recently-deleted]").getByRole("button", { name: /Restore/ }).click();
await p.locator("a", { hasText: "Atoms unit" }).first().waitFor();
check("restored onto the class list", await p.locator("a", { hasText: "Atoms unit" }).count() === 1);
check("Recently deleted empties", await p.locator("[data-testid=recently-deleted]").count() === 0);
await p.screenshot({ path: `${SHOTS}/6-restored.png` });
const restoredImpact = await T("GET", `/api/notebooks/${nb}/impact`);
check("after restore: assignment and grade back", restoredImpact.assignments === 1 && restoredImpact.grades === 1, JSON.stringify(restoredImpact));
check("after restore: it's a retracted draft, not live", restoredImpact.status === "draft" && !(await studentSees()));
await T("POST", `/api/notebooks/${nb}/publish`, {});
const after = await S("GET", `/api/notebooks/${nb}/work`);
check("after restore + publish: answer intact", after.values.some((v) => v.value === "Protons and neutrons"));
check("after restore + publish: student has the assignment again", (await studentAssignments()) === 1);

// The editor offers the same.
await p.goto(`${B}/notebooks/${nb}/edit`);
await p.getByText("Published", { exact: true }).first().waitFor();
await p.getByRole("button", { name: /More|Notebook actions|…/ }).first().click().catch(() => {});
const editorRetract = await p.getByText("Retract from students").count();
check("editor menu offers Retract", editorRetract > 0);
if (editorRetract) await p.screenshot({ path: `${SHOTS}/7-editor-menu.png` });

// Deleting from the editor: the class page it lands on must not still show it.
await p.keyboard.press("Escape");
await T("POST", `/api/notebooks/${nb}/retract`);
await p.goto(`${B}/classes/${cls.id}`);
await p.locator("a", { hasText: "Atoms unit" }).first().waitFor();
await p.locator("a", { hasText: "Atoms unit" }).first().click();
await p.getByText("Retracted", { exact: true }).first().waitFor();
await p.getByRole("button", { name: /More|Notebook actions|…/ }).first().click().catch(() => {});
await p.getByText("Delete notebook").first().click();
const ed = p.getByRole("dialog");
await ed.getByRole("textbox").fill("Atoms unit");
await ed.getByRole("button", { name: /Delete notebook/ }).click();
await p.waitForURL(`**/classes/${cls.id}`);
await p.locator("[data-testid=recently-deleted]").waitFor();
check("editor delete: class page doesn't still list it", await p.locator("a", { hasText: "Atoms unit" }).count() === 0);

await b.close();
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
