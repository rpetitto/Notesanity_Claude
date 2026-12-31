// Grouping pages in the editor asks for the name in the app's own dialog, not
// the browser's prompt box, and grouping / renaming / ungrouping still work.
//   node tests/e2e/page-groups.mjs http://localhost:8799 tests/e2e/fixtures/two-pages.pdf <screenshot dir>
import { openLink } from "./open-link.mjs";
import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";

const [B, PDF, SHOTS = "/tmp/page-groups-shots"] = process.argv.slice(2);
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
const f = new FormData();
f.append("file", new Blob([readFileSync(PDF)], { type: "application/pdf" }), "w.pdf");
f.append("title", "Unit 1");
const nb = (await T("POST", `/api/classes/${cls.id}/notebooks`, f, true)).notebook.id;
await T("POST", `/api/notebooks/${nb}/pages`, { pages: [{ sourceIndex: 0, width: 612, height: 792 }, { sourceIndex: 1, width: 612, height: 792 }] });
for (const tour of ["teacher.home", "teacher.class", "teacher.notebook"]) await T("POST", "/api/me/tours", { tour, status: "dismissed" });
const groups = async () => (await T("GET", `/api/notebooks/${nb}`)).pages.map((p) => p.group_name ?? "");

const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
{ const [n, v] = T.cookie().split("="); await ctx.addCookies([{ name: n, value: v, url: B }]); }
const p = await ctx.newPage();
p.setDefaultTimeout(10000);
p.on("pageerror", (e) => console.log("pageerror:", e.message));
let nativeDialogs = 0;
p.on("dialog", (d) => { nativeDialogs++; d.dismiss(); });

await p.goto(B + `/notebooks/${nb}/edit`);
const selectAll = async () => {
  for (const n of [1, 2]) { const c = p.getByLabel(`Select page ${n}`); if (!(await c.isChecked())) await c.check(); }
};
const dialog = p.getByRole("dialog");
const name = dialog.getByLabel("Group name");

// 1. Group two pages.
await selectAll();
await p.getByRole("toolbar", { name: "Selected pages" }).getByRole("button", { name: "Group" }).click();
await dialog.waitFor();
check("styled dialog opens, no browser prompt", nativeDialogs === 0 && (await dialog.getByRole("heading").textContent()) === "Group 2 pages");
check("button is off while the name is blank", await dialog.getByRole("button", { name: "Group" }).isDisabled());
await name.fill("Part 1");
await p.screenshot({ path: `${SHOTS}/1-group-dialog.png` });
await name.press("Enter");
await dialog.waitFor({ state: "detached" });
await p.waitForTimeout(800);
check("Enter groups the pages", JSON.stringify(await groups()) === JSON.stringify(["Part 1", "Part 1"]), JSON.stringify(await groups()));

// 2. Open again: name prefilled, Escape cancels.
await selectAll();
await p.getByRole("toolbar", { name: "Selected pages" }).getByRole("button", { name: "Group" }).click();
await dialog.waitFor();
check("current group name is filled in", (await name.inputValue()) === "Part 1");
await p.keyboard.press("Escape");
await dialog.waitFor({ state: "detached" });
check("Escape changes nothing", JSON.stringify(await groups()) === JSON.stringify(["Part 1", "Part 1"]));

// 3. Clear the name: button says Ungroup and takes them out.
await selectAll();
await p.getByRole("toolbar", { name: "Selected pages" }).getByRole("button", { name: "Group" }).click();
await dialog.waitFor();
await name.fill("");
const ungroup = dialog.getByRole("button", { name: "Ungroup" });
check("cleared name offers Ungroup", await ungroup.isEnabled());
await p.screenshot({ path: `${SHOTS}/2-ungroup-dialog.png` });
await ungroup.click();
await dialog.waitFor({ state: "detached" });
await p.waitForTimeout(800);
check("Ungroup clears the group", JSON.stringify(await groups()) === JSON.stringify(["", ""]), JSON.stringify(await groups()));
check("no browser dialog at any point", nativeDialogs === 0, String(nativeDialogs));

await b.close();
const bad = results.filter((x) => !x).length;
console.log(bad ? `${bad} FAILED` : `all ${results.length} passed`);
process.exit(bad ? 1 : 0);
