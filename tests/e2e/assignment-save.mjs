// Saving or cancelling the assignment editor returns to where the teacher came from.
//   node tests/e2e/assignment-save.mjs http://localhost:8799 tests/e2e/fixtures/two-pages.pdf <screenshot dir>
import { openLink } from "./open-link.mjs";
import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";

const [B, PDF, SHOTS = "/tmp/assignment-save-shots"] = process.argv.slice(2);
mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? ` — ${d}` : ""}`); };

const session = () => { let cookie = ""; const call = async (m, p, body, isForm) => {
  const r = await fetch(B + p, { method: m, headers: isForm ? { cookie } : { "content-type": "application/json", cookie }, body: body ? (isForm ? body : JSON.stringify(body)) : undefined });
  const sc = r.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  const t = await r.text();
  if (!r.ok) throw new Error(`${m} ${p} ${r.status} ${t}`);
  const j = t ? JSON.parse(t) : {};
  if (p === "/api/auth/password/register") {
    const fr = await openLink(j.devLink, cookie);
    const sc2 = fr.headers.get("set-cookie");
    if (sc2) cookie = sc2.split(";")[0];
  }
  return j;
}; call.cookie = () => cookie; return call; };
const T = session();

await T("POST", "/api/auth/password/register", { email: "lee@example.edu", password: "correct-horse-battery", name: "Ms. Lee", door: "teacher" });
await T("PATCH", "/api/org", { teacherDomains: "example.edu", studentDomains: "students.example.edu" });
const cls = (await T("POST", "/api/classes", { name: "Period 1" })).class;
const f = new FormData();
f.append("file", new Blob([readFileSync(PDF)], { type: "application/pdf" }), "w.pdf");
f.append("title", "Unit 1");
const nb = (await T("POST", `/api/classes/${cls.id}/notebooks`, f, true)).notebook.id;
await T("POST", `/api/notebooks/${nb}/pages`, { pages: [{ sourceIndex: 0, width: 612, height: 792 }, { sourceIndex: 1, width: 612, height: 792 }] });
const pages = (await T("GET", `/api/notebooks/${nb}`)).pages;
await T("POST", `/api/notebooks/${nb}/publish`, {});
const S = session();
await S("POST", "/api/auth/password/register", { email: "ann@students.example.edu", password: "correct-horse-battery", name: "Ann Avery", door: "student" });
await S("POST", "/api/classes/join", { code: (await T("GET", `/api/classes/${cls.id}`)).class.joinCode });
const a = (await T("POST", `/api/classes/${cls.id}/assignments`, { notebookId: nb, title: "Homework 1", pageIds: [pages[0].id], status: "active", grading: "points", pointsMax: 10 })).assignment.id;
for (const tour of ["teacher.home", "teacher.class", "teacher.notebook"]) await T("POST", "/api/me/tours", { tour, status: "dismissed" });

const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
{ const [n, v] = T.cookie().split("="); await ctx.addCookies([{ name: n, value: v, url: B }]); }
const p = await ctx.newPage();
p.setDefaultTimeout(10000);
p.on("pageerror", (e) => console.log("pageerror:", e.message));
const titleBox = () => p.getByPlaceholder("e.g. Unit 3 practice problems");

// From the assignment itself.
await p.goto(`${B}/assignments/${a}`);
await p.getByRole("button", { name: "Assignment options" }).click();
await p.getByRole("button", { name: "Edit assignment" }).click();
await p.waitForURL(/\/edit$/);
await p.getByRole("button", { name: "Save changes" }).waitFor();
await titleBox().fill("Homework 1 (revised)");
await p.getByRole("button", { name: "Save changes" }).click();
await p.waitForURL((u) => !u.pathname.endsWith("/edit"));
check("saving from the assignment stays on the assignment", new URL(p.url()).pathname === `/assignments/${a}`, p.url());
await p.getByText("Homework 1 (revised)").first().waitFor().catch(() => {});
check("…which shows the new title", await p.getByText("Homework 1 (revised)").count() > 0);
await p.screenshot({ path: `${SHOTS}/after-save.png` });

// Cancel from the assignment.
await p.goto(`${B}/assignments/${a}`);
await p.getByRole("button", { name: "Assignment options" }).click();
await p.getByRole("button", { name: "Edit assignment" }).click();
await p.getByRole("button", { name: "Cancel" }).click();
await p.waitForURL((u) => !u.pathname.endsWith("/edit"));
check("cancel returns to the assignment", new URL(p.url()).pathname === `/assignments/${a}`, p.url());

// From the Assignments list.
await p.goto(`${B}/assignments`);
await p.getByRole("button", { name: /More for Homework 1/ }).click();
await p.getByText("Edit assignment").click();
await p.getByRole("button", { name: "Save as draft" }).waitFor();
await p.getByRole("button", { name: "Save changes" }).click();
await p.waitForURL((u) => !u.pathname.endsWith("/edit"));
check("saving from the Assignments list returns to the list", new URL(p.url()).pathname === "/assignments", p.url());

// Opened straight onto the edit link.
const fresh = await ctx.newPage();
await fresh.goto(`${B}/assignments/${a}/edit`);
await fresh.getByRole("button", { name: "Save changes" }).click();
await fresh.waitForURL((u) => !u.pathname.endsWith("/edit"));
check("with no history, saving lands on the assignment", new URL(fresh.url()).pathname === `/assignments/${a}`, fresh.url());

// A new assignment from the class's Assignments tab.
await p.goto(`${B}/classes/${cls.id}?tab=assignments`);
await p.getByRole("link", { name: "New assignment" }).click();
await p.waitForURL(/\/assignments\/new/);
await titleBox().fill("Homework 2");
await p.locator("select").first().selectOption(nb);
await p.locator("button[title='Page 1']").first().click();
const assign = p.getByRole("button", { name: "Assign to class" });
if (await assign.isEnabled()) {
  await assign.click();
  await p.waitForURL((u) => !u.pathname.endsWith("/new"));
  check("creating returns to the class's Assignments tab", p.url().includes(`/classes/${cls.id}?tab=assignments`), p.url());
} else check("new-assignment form could be filled", false, "Assign button disabled");

await b.close();
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
