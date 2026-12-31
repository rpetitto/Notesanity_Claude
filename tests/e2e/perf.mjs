// How long each screen takes to show, the way a teacher moves through the app.
//   npm run build
//   tests/e2e/run.sh perf                    (or: node tests/e2e/perf.mjs <url> <pdf> <out dir>)
//
// Not a pass/fail suite: it prints one line per screen — milliseconds from the
// click until nothing on screen is still a spinner or a grey placeholder — and
// writes them to <out dir>/perf.json. The network is slowed to roughly what a
// school laptop sees against the live site (about 150 ms a round trip, 25
// Mbit/s), because against localhost every screen is instant and nothing can
// be compared. Run it before and after a change and compare the two files.
import { openLink } from "./open-link.mjs";
import { chromium } from "playwright";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const [B, PDF, OUT = "/tmp/perf-out"] = process.argv.slice(2);
mkdirSync(OUT, { recursive: true });
const RTT = Number(process.env.PERF_RTT ?? 150);
const MBPS = Number(process.env.PERF_MBPS ?? 25);

function session() {
  let cookie = "";
  const call = async (m, p, body, isForm) => {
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
  };
  call.cookie = () => cookie;
  return call;
}

// ── A class that looks like a real one: a long packet, a roster, some work in it.
const PW = "correct-horse-battery";
const T = session();
await T("POST", "/api/auth/password/register", { email: "lee@example.edu", password: PW, name: "Ms. Lee", door: "teacher" });
await T("PATCH", "/api/org", { teacherDomains: "example.edu", studentDomains: "students.example.edu" });
const cls = (await T("POST", "/api/classes", { name: "Period 1" })).class;
await T("POST", "/api/classes", { name: "Period 2" });
const f = new FormData();
f.append("file", new Blob([readFileSync(PDF)], { type: "application/pdf" }), "packet.pdf");
f.append("title", "Habits of Mind");
const nb = (await T("POST", `/api/classes/${cls.id}/notebooks`, f, true)).notebook.id;
const PAGES = 12;
// A second notebook nobody has looked at yet, to open cold from the list.
const f2 = new FormData();
f2.append("file", new Blob([readFileSync(PDF)], { type: "application/pdf" }), "packet2.pdf");
f2.append("title", "Unit 2 packet");
const nb2 = (await T("POST", `/api/classes/${cls.id}/notebooks`, f2, true)).notebook.id;
await T("POST", `/api/notebooks/${nb2}/pages`, { pages: Array.from({ length: PAGES }, (_, i) => ({ sourceIndex: i, width: 612, height: 792 })) });
await T("POST", `/api/notebooks/${nb}/pages`, { pages: Array.from({ length: PAGES }, (_, i) => ({ sourceIndex: i, width: 612, height: 792 })) });
const pages = (await T("GET", `/api/notebooks/${nb}`)).pages;
for (const p of pages.slice(0, 4)) await T("POST", `/api/notebooks/${nb}/fields`, { pageId: p.id, type: "text", x: 80, y: 100, w: 200, h: 28 });
await T("POST", `/api/notebooks/${nb}/publish`, {});
await T("POST", `/api/classes/${cls.id}/assignments`, { title: "Pages 1-3", notebookId: nb, pageIds: pages.slice(0, 3).map((p) => p.id), status: "active", grading: "points", pointsMax: 10 });
for (const p of pages.slice(0, 6)) await T("POST", "/api/my/page-library", { notebookId: nb, pageId: p.id, title: `Habits of Mind p.${p.position ?? ""}` });
const code = (await T("GET", `/api/classes/${cls.id}`)).class.joinCode;
for (let i = 0; i < 24; i++) {
  const S = session();
  await S("POST", "/api/auth/password/register", { email: `s${i}@students.example.edu`, password: PW, name: `Student ${i}`, door: "student" });
  await S("POST", "/api/classes/join", { code });
  if (i % 3 === 0) {
    await S("PUT", `/api/notebooks/${nb}/layers/${pages[0].id}`, {
      kind: "student", rev: 0,
      data: JSON.stringify({ v: 1, s: [{ t: "p", c: "#20302C", w: 3, p: [100, 300, 0.5, 200, 340, 0.5, 300, 310, 0.5] }], x: [], e: [], c: [] }),
    });
  }
}

// ── The walk, with the guided tours already behind this teacher.
for (const tour of ["teacher.home", "teacher.class", "teacher.notebook"]) await T("POST", "/api/me/tours", { tour, status: "dismissed" });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
{ const [n, v] = T.cookie().split("="); await ctx.addCookies([{ name: n, value: v, url: B }]); }
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send("Network.enable");
await cdp.send("Network.emulateNetworkConditions", {
  offline: false, latency: RTT, downloadThroughput: (MBPS * 1e6) / 8, uploadThroughput: (10 * 1e6) / 8,
});
let apiCalls = 0;
let pdfBytes = 0;
page.on("request", (r) => { if (new URL(r.url()).pathname.startsWith("/api/")) apiCalls++; });
page.on("requestfinished", async (r) => { if (/\/asset$/.test(new URL(r.url()).pathname)) pdfBytes += (await r.sizes().catch(() => ({ responseBodySize: 0 }))).responseBodySize; });

/**
 * Nothing in view is loading: no spinner, no "Loading" text — and, unless
 * `contentOnly`, no grey placeholder still waiting for a page to be drawn.
 */
const settled = (contentOnly = false) => page.waitForFunction((contentOnly) => {
  const inView = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.bottom > 0 && r.top < innerHeight; };
  if ([...document.querySelectorAll(contentOnly ? ".animate-spin" : ".animate-spin, .animate-pulse")].some(inView)) return false;
  if (/Loading|Opening|Starting Notesanity/.test(document.querySelector("main")?.innerText ?? document.body.innerText)) return false;
  // A page surface counts once its canvas has been drawn on.
  if (/Finding the class/.test(document.body.innerText)) return false;
  return document.body.innerText.trim().length > 0;
}, contentOnly, { polling: "raf", timeout: 60_000 });

const results = [];
async function step(name, go, check) {
  const before = apiCalls, bytesBefore = pdfBytes;
  // Everything on screen now belongs to the screen being left; the new one has
  // arrived once something that wasn't here appears.
  await page.evaluate(() => { window.__old = new WeakSet(document.querySelectorAll("#root *")); });
  let t0 = Date.now();
  clickedAt = 0;
  await go();
  if (clickedAt) t0 = clickedAt;
  if (check) await page.waitForFunction(check, null, { polling: "raf", timeout: 60_000 });
  await page.waitForFunction(() => !window.__old || [...document.querySelectorAll("#root *")].some((el) => !window.__old.has(el)), null, { polling: "raf", timeout: 60_000 });
  await settled(true);
  const content = Date.now() - t0;
  await settled();
  const ms = Date.now() - t0;
  const mb = (pdfBytes - bytesBefore) / 1e6;
  results.push({ name, content, ms, api: apiCalls - before, pdfMB: +mb.toFixed(2) });
  console.log(`${String(content).padStart(6)} ms content  ${String(ms).padStart(6)} ms pages drawn  ${String(apiCalls - before).padStart(3)} api  ${mb.toFixed(1).padStart(5)} MB of PDF  ${name}`);
  await page.screenshot({ path: `${OUT}/${results.length}-${name.replace(/\W+/g, "-")}.png` });
  await page.waitForTimeout(600); // a person reading the screen before they move on
}
/**
 * Move the pointer onto a link, linger as a hand does, then click it. The
 * clock starts at the click: the hover is the person, not the app.
 */
let clickedAt = 0;
const click = async (href) => {
  const a = page.locator(`a[href="${href}"]`).first();
  await a.hover();
  await page.waitForTimeout(150);
  const box = await a.boundingBox();
  clickedAt = Date.now();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
};
const at = (path) => `location.pathname + location.search === ${JSON.stringify(path)}`;

await step("cold load: courses", () => page.goto(`${B}/classes`), () => !!document.querySelector(`a[href^="/classes/"]`));
await step("open a class", () => click(`/classes/${cls.id}`), new Function(`return ${at(`/classes/${cls.id}`)}`));
await step("notebooks list", () => click("/notebooks"), new Function(`return ${at("/notebooks")}`));
await step("open a notebook not seen yet", () => click(`/notebooks/${nb2}/edit`), new Function(`return ${at(`/notebooks/${nb2}/edit`)}`));
await step("back to notebooks", () => page.goBack(), () => location.pathname === "/notebooks");
await step("open notebook (editor)", () => click(`/notebooks/${nb}/edit`), new Function(`return ${at(`/notebooks/${nb}/edit`)}`));
await step("live view", () => page.evaluate((p) => { history.pushState({}, "", p); dispatchEvent(new PopStateEvent("popstate")); }, `/notebooks/${nb}/live`), new Function(`return ${at(`/notebooks/${nb}/live`)}`));
await step("settings", () => page.evaluate(() => { history.pushState({}, "", "/settings"); dispatchEvent(new PopStateEvent("popstate")); }), () => location.pathname === "/settings");
await step("page library", () => click("/library"), () => location.pathname === "/library");
await step("assignments", () => click("/assignments"), () => location.pathname === "/assignments");
await step("back to courses", () => click("/classes"), () => location.pathname === "/classes");
await step("class again", () => click(`/classes/${cls.id}`), new Function(`return ${at(`/classes/${cls.id}`)}`));
await step("notebooks again", () => click("/notebooks"), () => location.pathname === "/notebooks");
await step("library again", () => click("/library"), () => location.pathname === "/library");

// Not timed: the library's preview, and the library on a phone, for a look.
const look = page.getByRole("button", { name: /^Look at / }).first();
if (await look.count()) {
  await look.click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/library-preview.png` });
  await page.keyboard.press("Escape");
}
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(`${B}/library`);
await page.waitForTimeout(2500);
await page.screenshot({ path: `${OUT}/library-phone.png` });

writeFileSync(`${OUT}/perf.json`, JSON.stringify({ rtt: RTT, mbps: MBPS, results }, null, 2));
const total = (k) => results.reduce((s, r) => s + r[k], 0);
console.log(`${String(total("content")).padStart(6)} ms content  ${String(total("ms")).padStart(6)} ms pages drawn  total`);
await browser.close();
