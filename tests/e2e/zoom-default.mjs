// Every screen that shows a notebook page opens at "Fit page": the whole page
// is in view without scrolling, and the zoom menu says so.
//   node tests/e2e/zoom-default.mjs http://localhost:8799 tests/e2e/fixtures/two-pages.pdf <screenshot dir>
import { openLink } from "./open-link.mjs";
import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";

const [B, PDF, SHOTS = "/tmp/zoom-default-shots"] = process.argv.slice(2);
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

const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
// The biggest page canvas on screen, and the viewport's height.
const pageBox = (p) => p.evaluate(() => {
  const cs = [...document.querySelectorAll("canvas")].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 150);
  cs.sort((a, b) => b.width * b.height - a.width * a.height);
  const r = cs[0];
  return r && { top: r.top, bottom: r.bottom, h: r.height, vh: window.innerHeight };
});

for (const [label, viewport] of [["desktop", { width: 1280, height: 800 }], ["ipad", { width: 1024, height: 768 }]]) {
  const ctx = await b.newContext({ viewport, deviceScaleFactor: 2 });
  { const [n, v] = T.cookie().split("="); await ctx.addCookies([{ name: n, value: v, url: B }]); }
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  p.on("pageerror", (e) => console.log("pageerror:", e.message));
  for (const [where, url] of [["editor", `/notebooks/${nb}/edit`], ["annotate", `/notebooks/${nb}`]]) {
    await p.goto(B + url);
    const view = p.locator('button[title^="View:"]:visible').first();
    await view.waitFor();
    await p.waitForTimeout(1500);
    await view.click();
    const fitItem = p.getByRole("menuitemradio", { name: "Fit page" });
    await fitItem.waitFor();
    const checked = await fitItem.getAttribute("aria-checked");
    check(`${label} ${where}: View menu has Fit page ticked`, checked === "true", String(checked));
    await p.keyboard.press("Escape");
    await p.waitForTimeout(300);
    const fit = await pageBox(p);
    check(`${label} ${where}: whole page in view`, !!fit && fit.top >= 0 && fit.bottom <= fit.vh + 1, JSON.stringify(fit));
    await p.screenshot({ path: `${SHOTS}/${label}-${where}-fit-page.png` });
    await view.click();
    await p.getByRole("menuitemradio", { name: "Fit width" }).click();
    await p.waitForTimeout(600);
    const wide = await pageBox(p);
    check(`${label} ${where}: Fit width still makes it bigger`, !!wide && wide.h > fit.h + 20, `${fit?.h} → ${wide?.h}`);
  }
  await ctx.close();
}
await b.close();
const bad = results.filter((x) => !x).length;
console.log(bad ? `${bad} FAILED` : `all ${results.length} passed`);
process.exit(bad ? 1 : 0);
