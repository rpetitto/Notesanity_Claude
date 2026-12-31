// Ink responsiveness and autosave safety: strokes, undo and redo show at once,
// and a save landing in the background never takes a mark away or brings one back.
//   npx wrangler dev --port 8799 --persist-to <fresh dir> --var AUTH_DEV_LINKS:1
//   node tests/e2e/ink.mjs http://localhost:8799 tests/e2e/fixtures/two-pages.pdf <screenshot dir>
// Prints timings (ms, click to next paint, CPU slowed 4x like a school Chromebook).
import { openLink } from "./open-link.mjs";
import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";

const [B, PDF, SHOTS = "/tmp/ink-shots"] = process.argv.slice(2);
mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? ` — ${d}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// A page of handwriting: many strokes of many points, the way a worked example looks.
function scribble(n, seed) {
  const s = [];
  let r = seed;
  const rnd = () => ((r = (r * 9301 + 49297) % 233280) / 233280);
  for (let i = 0; i < n; i++) {
    const p = [];
    let x = 60 + rnd() * 480, y = 380 + rnd() * 380;
    for (let k = 0; k < 40; k++) { x += rnd() * 6 - 3; y += rnd() * 6 - 3; p.push(+x.toFixed(1), +y.toFixed(1), 0.5); }
    s.push({ t: "p", c: "#A3341F", w: 2.5, p });
  }
  return JSON.stringify({ v: 1, s, x: [], e: [], c: [] });
}

const PW = "correct-horse-battery";
const T = session();
await T("POST", "/api/auth/password/register", { email: "ink@example.edu", password: PW, name: "Ms. Ink", door: "teacher" });
await T("PATCH", "/api/org", { teacherDomains: "example.edu", studentDomains: "students.example.edu" });
const cls = (await T("POST", "/api/classes", { name: "Period 1" })).class;
const f = new FormData();
f.append("file", new Blob([readFileSync(PDF)], { type: "application/pdf" }), "w.pdf");
f.append("title", "Ink");
const nb = (await T("POST", `/api/classes/${cls.id}/notebooks`, f, true)).notebook.id;
const PAGES = 12;
await T("POST", `/api/notebooks/${nb}/pages`, { pages: Array.from({ length: PAGES }, (_, i) => ({ sourceIndex: i % 2, width: 612, height: 792 })) });
const pages = (await T("GET", `/api/notebooks/${nb}`)).pages;
for (const [i, pg] of pages.entries()) await T("PUT", `/api/notebooks/${nb}/annotations/${pg.id}`, { data: scribble(150, i + 1) });
const serverStrokes = async () => {
  const a = (await T("GET", `/api/notebooks/${nb}/annotations`)).annotations.find((x) => x.pageId === pages[0].id);
  return JSON.parse(a.data).s.length;
};

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
{ const [n, v] = T.cookie().split("="); await ctx.addCookies([{ name: n, value: v, url: B }]); }
const p = await ctx.newPage();
p.on("pageerror", (e) => console.log("pageerror", e.message));
await p.goto(`${B}/notebooks/${nb}/edit`);
await p.waitForTimeout(2500);
for (const l of ["Skip", "Skip tour"]) { const x = p.getByRole("button", { name: l, exact: true }); if (await x.count()) await x.first().click().catch(() => {}); }
await p.getByRole("radio", { name: "Pen", exact: true }).first().click();
// The pen's colors open over the top left of the page, where the strokes go.
await p.keyboard.press("Escape");
await p.waitForTimeout(800);

// Click-to-next-paint for every trusted click and key, from the Event Timing API.
await p.evaluate(() => {
  window.__ev = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__ev.push({ name: e.name, d: e.duration }); })
    .observe({ type: "event", durationThreshold: 16, buffered: false });
  // The teacher's ink canvas: second to last of the page's canvases (the last is the live stroke).
  window.__ink = () => {
    const all = [...document.querySelectorAll("canvas")].filter((c) => c.width > 300 && c.parentElement?.querySelectorAll(":scope > canvas").length >= 3);
    const sibs = [...all[0].parentElement.querySelectorAll(":scope > canvas")];
    return sibs[sibs.length - 2];
  };
  // Is there ink in a 2px band across the page at page-y `y`, between x 40 and 70 (left margin, where nothing was seeded)?
  window.__inkAt = (y) => {
    const c = window.__ink();
    const r = c.getBoundingClientRect();
    const k = c.width / r.width;
    const scale = r.height / 792;
    const d = c.getContext("2d").getImageData(Math.round(20 * scale * k), Math.round(y * scale * k) - 2, Math.round(30 * scale * k), 4).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
    return false;
  };
});
const box = await p.evaluate(() => { const r = window.__ink().getBoundingClientRect(); return { x: r.x, y: r.y, s: r.height / 792 }; });
const stroke = async (y) => {
  // A short dash in the left margin at page-y `y`.
  const at = (px, py) => [box.x + px * box.s, box.y + py * box.s];
  await p.mouse.move(...at(22, y));
  await p.mouse.down();
  for (let x = 24; x <= 48; x += 3) await p.mouse.move(...at(x, y));
  await p.mouse.up();
};

const cdp = await ctx.newCDPSession(p);
await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });

// 1. Speed: draw, undo and redo while the autosave keeps saving.
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const timings = {};
const timed = async (label, fn) => {
  await p.evaluate(() => { window.__ev = []; });
  await fn();
  await p.waitForTimeout(400);
  const ev = await p.evaluate(() => window.__ev);
  const ds = ev.filter((e) => e.name === "click" || e.name === "keydown" || e.name === "pointerup").map((e) => e.d);
  (timings[label] ??= []).push(...(ds.length ? [Math.max(...ds)] : [0]));
};
for (let i = 0; i < 6; i++) await timed("stroke", () => stroke(60 + i * 10));
await p.waitForTimeout(1600);
if (process.env.PROFILE) { await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 200 }); await cdp.send("Profiler.start"); }
for (let r = 0; r < 2; r++) {
  for (let i = 0; i < 6; i++) await timed("undo", () => p.getByRole("button", { name: "Undo" }).click());
  for (let i = 0; i < 6; i++) await timed("redo", () => p.getByRole("button", { name: "Redo" }).click());
  await p.waitForTimeout(1500); // let an autosave land mid-session
}
if (process.env.PROFILE) {
  const { profile } = await cdp.send("Profiler.stop");
  const self = new Map();
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const dt = profile.timeDeltas; const counts = new Map();
  profile.samples.forEach((id, i) => counts.set(id, (counts.get(id) ?? 0) + (dt[i] ?? 0)));
  for (const [id, us] of counts) { const n = byId.get(id); const cf = n.callFrame; const k = `${cf.functionName || "(anon)"} ${cf.url.split("/").pop()}:${cf.lineNumber}`; self.set(k, (self.get(k) ?? 0) + us); }
  console.log([...self].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, us]) => `  ${(us / 1000).toFixed(0).padStart(6)} ms  ${k}`).join("\n"));
}
if (process.env.TRACE) {
  const events = [];
  cdp.on("Tracing.dataCollected", (d) => events.push(...d.value));
  const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r));
  if (process.env.PROFILE2) { await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 100 }); await cdp.send("Profiler.start"); }
  await cdp.send("Tracing.start", { categories: "toplevel,devtools.timeline,blink.user_timing", transferMode: "ReportEvents" });
  const at = async (label) => { const r = await p.locator(`button[aria-label="${label}"]`).boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  const [ux, uy] = await at("Undo"), [rx, ry] = await at("Redo");
  for (let i = 0; i < 6; i++) { await p.mouse.click(ux, uy); await p.waitForTimeout(300); }
  for (let i = 0; i < 6; i++) { await p.mouse.click(rx, ry); await p.waitForTimeout(300); }
  await cdp.send("Tracing.end");
  if (process.env.PROFILE2) {
    const { profile } = await cdp.send("Profiler.stop");
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const parent = new Map(); for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
    const self = new Map(), incl = new Map();
    profile.samples.forEach((id, i) => {
      const us = profile.timeDeltas[i] ?? 0;
      const key = (n) => `${n.callFrame.functionName || "(anon)"}:${n.callFrame.lineNumber}`;
      const n = byId.get(id); self.set(key(n), (self.get(key(n)) ?? 0) + us);
      const seen = new Set(); let cur = id;
      while (cur !== undefined) { const k = key(byId.get(cur)); if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) ?? 0) + us); } cur = parent.get(cur); }
    });
    const top = (m) => [...m].filter(([k]) => !/^\((idle|program|root)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 22).map(([k, us]) => `  ${(us / 12000).toFixed(1).padStart(6)} ms/op  ${k}`).join("\n");
    console.log("SELF\n" + top(self)); console.log("INCL\n" + top(incl));
  }
  await done;
  const tid = events.find((e) => e.name === "EventDispatch")?.tid;
  const busy = events.filter((e) => e.tid === tid && e.ph === "X" && e.name === "ThreadControllerImpl::RunTask").reduce((a, e) => a + e.dur, 0);
  console.log(`BUSY  main thread ${(busy / 12000).toFixed(1)} ms per undo/redo (CPU 4x slower)`);
  const main = events.filter((e) => e.ph === "X" && e.dur && e.tid === tid);
  const tot = new Map();
  for (const e of main) tot.set(e.name, (tot.get(e.name) ?? 0) + e.dur);
  console.log([...tot].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([k, us]) => `  ${(us / 12000).toFixed(1).padStart(7)} ms/op  ${k}`).join("\n"));
}
for (let i = 0; i < 6; i++) await timed("ctrl+z", () => p.keyboard.press("Control+z"));
for (const [k, v] of Object.entries(timings)) console.log(`TIME  ${k.padEnd(7)} median ${Math.round(median(v))} ms, worst ${Math.round(Math.max(...v))} ms (n=${v.length})`);
await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
// Put every stroke back, and let it save.
for (let i = 0; i < 6; i++) await p.getByRole("button", { name: "Redo" }).click().catch(() => {});
await p.waitForTimeout(2500);
const base = await serverStrokes();

// 2. Safety on a slow connection: each request takes 700 ms each way.
await p.route("**/api/notebooks/**", async (r) => { await sleep(700); await r.continue(); });
const watch = async (y, ms) => {
  // Sample the band every 50 ms; return the states seen in order, collapsed.
  return p.evaluate(async ({ y, ms }) => {
    const seen = [];
    const end = performance.now() + ms;
    while (performance.now() < end) {
      const v = window.__inkAt(y);
      if (seen[seen.length - 1] !== v) seen.push(v);
      await new Promise((r) => setTimeout(r, 50));
    }
    return seen;
  }, { y, ms });
};

// A stroke drawn while the previous one is still saving must never blink out.
await stroke(150);
await p.waitForTimeout(1100);          // the first save is now on the wire
await stroke(170);
const blink = await watch(170, 5000);
check("a stroke drawn during a save stays on the page", blink.length === 1 && blink[0] === true, JSON.stringify(blink));
await p.waitForTimeout(3000);
check("…and both strokes reach the server", (await serverStrokes()) === base + 2, `${await serverStrokes()} vs ${base + 2}`);

// An undone stroke must not come back when an older save lands.
await stroke(190);
await p.waitForTimeout(1100);          // its save is on the wire
await p.getByRole("button", { name: "Undo" }).click();
const ghost = await watch(190, 5000);
check("an undone stroke stays gone while saves land", ghost.length === 1 && ghost[0] === false, JSON.stringify(ghost));
await p.waitForTimeout(3000);
check("…and the server agrees", (await serverStrokes()) === base + 2, `${await serverStrokes()} vs ${base + 2}`);

// Redo brings it back and keeps it.
await p.getByRole("button", { name: "Redo" }).click();
const back = await watch(190, 5000);
check("redo brings it back and it stays", back.length === 1 && back[0] === true, JSON.stringify(back));
await p.waitForTimeout(3000);
check("…and the server has it", (await serverStrokes()) === base + 3);

// Nothing is lost by leaving: the last change is saved even if the tab is hidden right away.
await p.unroute("**/api/notebooks/**");
await stroke(210);
await p.waitForTimeout(2500);
check("the newest stroke is saved", (await serverStrokes()) === base + 4);
await p.screenshot({ path: `${SHOTS}/ink.png` });

// 3. A student's own work: coming back to the tab refetches it, and that must
// keep the undo history and anything still waiting to save.
await T("POST", `/api/notebooks/${nb}/publish`, {});
const code = (await T("GET", `/api/classes/${cls.id}`)).class.joinCode;
const S = session();
await S("POST", "/api/auth/password/register", { email: "sam@students.example.edu", password: PW, name: "Sam Stone", door: "student" });
await S("POST", "/api/classes/join", { code });
const studentStrokes = async () => {
  const w = await S("GET", `/api/notebooks/${nb}/work?pages=${pages[0].id}`);
  const l = (w.layers ?? []).find((x) => x.page_id === pages[0].id && x.kind === "student");
  return l ? JSON.parse(l.data).s.length : 0;
};
const sctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
{ const [n, v] = S.cookie().split("="); await sctx.addCookies([{ name: n, value: v, url: B }]); }
const sp = await sctx.newPage();
sp.on("pageerror", (e) => console.log("pageerror", e.message));
await sp.goto(`${B}/notebooks/${nb}`);
await sp.waitForTimeout(2500);
for (const l of ["Skip", "Skip tour"]) { const x = sp.getByRole("button", { name: l, exact: true }); if (await x.count()) await x.first().click().catch(() => {}); }
await sp.getByRole("radio", { name: "Pen", exact: true }).first().click();
await sp.waitForTimeout(500);
const sbox = await sp.evaluate(() => {
  const all = [...document.querySelectorAll("canvas")].filter((c) => c.width > 300 && c.parentElement?.querySelectorAll(":scope > canvas").length >= 4);
  const sibs = [...all[0].parentElement.querySelectorAll(":scope > canvas")];
  const r = sibs[sibs.length - 3].getBoundingClientRect();
  return { x: r.x, y: r.y, s: r.height / 792 };
});
const sstroke = async (y) => {
  const at = (px, py) => [sbox.x + px * sbox.s, sbox.y + py * sbox.s];
  await sp.mouse.move(...at(22, y)); await sp.mouse.down();
  for (let x = 24; x <= 48; x += 3) await sp.mouse.move(...at(x, y));
  await sp.mouse.up();
};
await sstroke(80); await sstroke(100);
await sp.waitForTimeout(2500);
check("the student's two strokes are saved", (await studentStrokes()) === 2, String(await studentStrokes()));
// Leave the tab long enough for the notebook to go stale, then come back.
await sp.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
await sp.waitForTimeout(31000);
await sstroke(120);          // drawn just as the tab comes back
await sp.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("focus")); });
await sp.waitForTimeout(3000);
check("a stroke drawn as the tab comes back still saves", (await studentStrokes()) === 3, String(await studentStrokes()));
const undoOn = await sp.locator('button[aria-label="Undo"]').isEnabled();
check("undo still works after coming back", undoOn);
if (undoOn) { await sp.locator('button[aria-label="Undo"]').click(); await sp.waitForTimeout(2500); }
check("…and the undo is saved", (await studentStrokes()) === 2, String(await studentStrokes()));

await b.close();
const failed = results.filter((x) => !x).length;
console.log(failed ? `\n${failed} of ${results.length} failed` : `\nall ${results.length} passed`);
process.exit(failed ? 1 : 0);
