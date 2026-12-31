// Archived notebooks stay off the class Notebooks tab and the main Notebooks
// page until the teacher presses "Show archived (N)".
//   node tests/e2e/archived-notebooks.mjs http://localhost:8799 tests/e2e/fixtures/two-pages.pdf <screenshot dir>
import { openLink } from "./open-link.mjs";
import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";

const [B, PDF, SHOTS = "/tmp/archived-notebooks-shots"] = process.argv.slice(2);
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
const cls = (await T("POST", "/api/classes", { name: "Period 1" })).class;
const mk = async (title) => {
  const f = new FormData();
  f.append("file", new Blob([readFileSync(PDF)], { type: "application/pdf" }), "w.pdf");
  f.append("title", title);
  const id = (await T("POST", `/api/classes/${cls.id}/notebooks`, f, true)).notebook.id;
  await T("POST", `/api/notebooks/${id}/pages`, { pages: [{ sourceIndex: 0, width: 612, height: 792 }] });
  return id;
};
await mk("Keep Me");
const old = await mk("Old Unit");
await T("PATCH", `/api/notebooks/${old}`, { archived: true });
for (const tour of ["teacher.home", "teacher.class", "teacher.notebook"]) await T("POST", "/api/me/tours", { tour, status: "dismissed" });

const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
{ const [n, v] = T.cookie().split("="); await ctx.addCookies([{ name: n, value: v, url: B }]); }
const p = await ctx.newPage();
p.setDefaultTimeout(10000);
p.on("pageerror", (e) => console.log("pageerror:", e.message));

// Class Notebooks tab.
await p.goto(`${B}/classes/${cls.id}`);
await p.getByText("Keep Me").first().waitFor();
check("class tab: archived notebook hidden by default", await p.getByText("Old Unit").count() === 0);
const toggle = p.getByRole("button", { name: "Show archived (1)" });
check("class tab: toggle shows the count", await toggle.count() === 1);
await p.screenshot({ path: `${SHOTS}/1-class-hidden.png` });
await toggle.click();
await p.getByText("Old Unit").first().waitFor();
check("class tab: toggle reveals it", await p.getByText("Old Unit").count() > 0);
check("class tab: toggle now says Hide", await p.getByRole("button", { name: "Hide archived (1)" }).count() === 1);
await p.screenshot({ path: `${SHOTS}/2-class-shown.png` });

// Main Notebooks page, "In your classes".
await p.goto(`${B}/notebooks`);
await p.getByText("Keep Me").first().waitFor();
check("notebooks page: archived notebook hidden by default", await p.getByText("Old Unit").count() === 0);
await p.screenshot({ path: `${SHOTS}/3-notebooks-hidden.png` });
await p.getByRole("button", { name: "Show archived (1)" }).click();
await p.getByText("Old Unit").first().waitFor();
check("notebooks page: toggle reveals it", await p.getByText("Old Unit").count() > 0);

// Bringing it back removes the toggle.
await T("PATCH", `/api/notebooks/${old}`, { archived: false });
await p.goto(`${B}/classes/${cls.id}`);
await p.getByText("Old Unit").first().waitFor();
check("no archived notebooks: no toggle", await p.getByRole("button", { name: /archived \(/ }).count() === 0);

await b.close();
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
