// People no school vouches for, and what's kept about anyone: emailed links
// that survive a mail scanner, teachers on a shared domain, students outside a
// school, erasing an account, photo details, and fonts from our own address.
//   node tests/e2e/newcomers.mjs http://localhost:8799 <state dir> <screenshot dir>
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { openLink } from "./open-link.mjs";

const [B, STATE, SHOTS = "/tmp/newcomer-shots"] = process.argv.slice(2);
mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? ` — ${d}` : ""}`); };
const PW = "correct-horse-battery";
let addr = 0;

/** Statements in, rows of each out. One call, because each costs a few seconds. */
const sql = (...statements) => {
  const out = execFileSync("npx", ["wrangler", "d1", "execute", "notesanity", "--local", "--persist-to", `${STATE}/db`, "--json", "--command", statements.join("; ")], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 26 });
  return JSON.parse(out.toString()).map((r) => r.results);
};

/** One person's browser: its own cookies and its own address, so nobody else's tries count against it. */
function person() {
  const jar = new Map();
  const ip = `10.9.0.${++addr}`;
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  const keep = (r) => { for (const sc of r.headers.getSetCookie()) { const [, k, v] = sc.match(/^([^=]+)=([^;]*)/); if (/Max-Age=0/.test(sc)) jar.delete(k); else jar.set(k, v); } return r; };
  const go = async (method, path, body, headers = {}) => {
    const form = body instanceof FormData || body instanceof URLSearchParams;
    const r = keep(await fetch(path.startsWith("http") ? path : B + path, {
      method, redirect: "manual", body: body === undefined ? undefined : form ? body : JSON.stringify(body),
      headers: { cookie: cookie(), "cf-connecting-ip": ip, ...(form || body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    }));
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = null; }
    return { status: r.status, body: json, text, to: r.headers.get("location") ?? "", headers: r.headers };
  };
  const link = async (email, extra = {}) => (await go("POST", "/api/auth/magic/request", { email, ...extra })).body?.devLink;
  const press = async (l, answers = {}) => { const r = keep(await openLink(l, cookie(), answers)); return { status: r.status, to: r.headers.get("location") ?? "", text: await r.text() }; };
  return {
    go, link, press, cookie, jar,
    me: async () => (await go("GET", "/api/me")).body?.user ?? null,
    signUp: async (email, name, extra = {}) => {
      const r = await go("POST", "/api/auth/password/register", { email, password: PW, name, door: "teacher", ...extra });
      return press(r.body.devLink, { adult: "1", birthYear: "2000", birthMonth: "1" });
    },
  };
}

// ---- setup
const owner = person();
await owner.signUp("r.petitto@gmail.com", "Platform Owner");
const school = (name, domain, extra = {}) => owner.go("POST", "/api/admin/orgs", { name, primaryDomain: domain, ...extra });
await school("Split School", "a.edu", { teacherDomains: "a.edu", studentDomains: "students.a.edu" });
await school("Shared School", "shared.edu", { teacherDomains: "shared.edu", studentDomains: "shared.edu" });
await school("New School", "new.edu");
const ada = person(); await ada.signUp("ada@a.edu", "Ada Admin");

// ---- 1. a scanner opening the link doesn't use it up
{
  const p = person();
  const l = await p.link("ada@a.edu");
  const bot = person();
  await fetch(l, { method: "HEAD", redirect: "manual" });
  const page = await bot.go("GET", l);
  await bot.go("GET", l);
  check("link: opening it shows a button and signs nobody in", page.status === 200 && /<button type="submit">Sign in</.test(page.text) && !(await bot.me()), `${page.status} ${page.to}`);
  check("link: the page says whose sign-in it is, and runs no script", page.text.includes("ada@a.edu") && !/<script/i.test(page.text) && /default-src 'none'/.test(page.headers.get("content-security-policy") ?? "") && page.headers.get("cache-control") === "no-store");
  const cross = await bot.go("POST", l, new URLSearchParams({}), { origin: "https://elsewhere.example" });
  check("link: another site can't press the button", cross.status === 403 && !(await bot.me()), String(cross.status));
  const r = await p.press(l);
  check("link: after all that, the person still gets in", (await p.me())?.email === "ada@a.edu", `${r.status} ${r.to}`);
  const again = person(); const r2 = await again.press(l);
  check("link: it still works only once", /link_expired/.test(r2.to) && !(await again.me()), r2.to);
}

// ---- 2. teachers where staff and students share a domain
{
  const first = person(); await first.signUp("first@shared.edu", "First Teacher");
  const me = await first.me();
  check("shared domain: with no admin yet, the first teacher isn't stuck", me?.role === "teacher", me?.role);
  await owner.go("PATCH", `/api/admin/users/${me.id}`, { column: "is_admin", value: 1 });

  const kid = person(); await kid.signUp("kid@shared.edu", "A Student");
  const k = await kid.me();
  check("shared domain: choosing Teacher waits for an admin", k?.role === "pending" && k?.requestedRole === "teacher", `${k?.role} ${k?.requestedRole}`);
  const tries = [["POST", "/api/classes", { name: "Mine" }], ["GET", "/api/classes"], ["GET", "/api/org/users"], ["POST", "/api/notebooks/personal", { title: "x" }], ["GET", "/api/library/pages"]];
  const got = []; for (const t of tries) { const r = await kid.go(...t); if (r.status < 300 && !(t[0] === "GET" && !JSON.stringify(r.body).includes('"id"'))) got.push(`${t[0]} ${t[1]} ${r.status}`); }
  check("shared domain: meanwhile they can't make or see anything", got.length === 0, got.join(", "));
  await kid.go("POST", "/api/me/role", { role: "teacher" });
  check("shared domain: asking again doesn't get round it", (await kid.me())?.role === "pending");
  const s = person(); await s.signUp("pupil@shared.edu", "Pupil", { door: "student" });
  check("shared domain: students still come straight in", (await s.me())?.role === "student");
  globalThis.waiting = kid; globalThis.sharedAdmin = first;
  const listed = (await first.go("GET", "/api/org/users")).body.users;
  check("shared domain: the admin sees them first", listed[0]?.email === "kid@shared.edu", listed[0]?.email);
  await first.go("PATCH", `/api/org/users/${k.id}`, { role: "teacher" });
  check("shared domain: a yes from the admin makes them a teacher", (await kid.me())?.role === "teacher");
  const split = person(); await split.signUp("ben@a.edu", "Ben");
  check("staff-only domain: teachers still come straight in", (await split.me())?.role === "teacher");
  const mail = sql("SELECT address, kind, payload FROM mail_queue WHERE kind LIKE 'teacher_%'")[0];
  check("shared domain: the admin is emailed, then the teacher", mail.some((m) => m.kind === "teacher_request" && m.address === "first@shared.edu" && m.payload.includes("kid@shared.edu")) && mail.some((m) => m.kind === "teacher_confirmed" && m.address === "kid@shared.edu") && mail.filter((m) => m.kind === "teacher_request").length === 1, JSON.stringify(mail.map((m) => [m.kind, m.address])));
}

// ---- 3. outside a school
const solo = person();
{
  const l = await solo.link("solo@gmail.com", { door: "teacher" });
  const page = await solo.go("GET", l);
  check("own classroom: a new teacher is asked if they're an adult who teaches", /name="adult"/.test(page.text));
  const skipped = await solo.press(l);
  check("own classroom: not without an answer", skipped.status === 400 && !(await solo.me()), String(skipped.status));
  await solo.press(l, { adult: "1" });
  check("own classroom: the same link then works", (await solo.me())?.role === "teacher");
  const back = await solo.link("solo@gmail.com", { door: "teacher" });
  check("own classroom: nobody is asked twice", !/name="adult"/.test((await solo.go("GET", back)).text));

  const cls = (await solo.go("POST", "/api/classes", { name: "Solo class" })).body.class;
  const code = (await solo.go("GET", `/api/classes/${cls.id}`)).body.class.joinCode;
  const now = new Date(), y = now.getUTCFullYear(), m = now.getUTCMonth() + 1;
  const join = (p, email) => p.link(email, { door: "student", classCode: code });

  const child = person();
  const cl = await join(child, "child@gmail.com");
  const cpage = (await child.go("GET", cl)).text;
  check("student: asked when they were born, with no hint of the right answer", /name="birthYear"/.test(cpage) && !/13|thirteen|old enough/i.test(cpage.replace(/<select[\s\S]*?<\/select>|<style[\s\S]*?<\/style>|value="[a-f0-9]+"/g, "")));
  const refused = await child.press(cl, { birthYear: String(y - 10), birthMonth: "5" });
  check("student: under 13 can't join", /not_yet/.test(refused.to) && !(await child.me()), refused.to);
  const retry = await join(child, "child@gmail.com");
  const changed = await child.press(retry, { birthYear: "2000", birthMonth: "1" });
  check("student: changing the answer on the same device doesn't help", /not_yet/.test(changed.to) && !(await child.me()), changed.to);

  const edge = person();
  const el = await join(edge, "edge@gmail.com");
  await edge.press(el, { birthYear: String(y - 13), birthMonth: String(m) });
  check("student: turning 13 this month isn't sure enough", !(await edge.me()));
  const teen = person();
  await teen.press(await join(teen, "teen@gmail.com"), { birthYear: String(m === 1 ? y - 14 : y - 13), birthMonth: String(m === 1 ? 12 : m - 1) });
  const t = await teen.me();
  const mine = (await teen.go("GET", "/api/classes")).body?.classes ?? [];
  check("student: 13 and over joins the class", t?.role === "student" && mine.some((c) => c.id === cls.id), `${t?.role} ${mine.length}`);

  await solo.go("POST", `/api/classes/${cls.id}/invite`, { emails: ["invited@gmail.com"] });
  const inv = person();
  const il = await inv.link("invited@gmail.com");
  check("student: one the teacher added by email is asked too", /name="birthYear"/.test((await inv.go("GET", il)).text));
  await inv.press(il, { birthYear: String(y - 9), birthMonth: "2" });
  check("student: …and the same rule holds", !(await inv.me()));
  const [u, log, tok] = sql("SELECT email FROM users WHERE email IN ('child@gmail.com','edge@gmail.com')", "SELECT address FROM mail_log WHERE address IN ('child@gmail.com','edge@gmail.com')", "SELECT email FROM auth_tokens WHERE email IN ('child@gmail.com','edge@gmail.com')");
  check("student: nothing is kept about someone turned away", !u.length && !log.length && !tok.length, `${u.length} ${log.length} ${tok.length}`);
}

// ---- 4. photos lose where and when, and stay the right way up
const browser = await chromium.launch();
const scratch = await browser.newPage();
{
  const make = (type) => scratch.evaluate(async (type) => {
    const c = document.createElement("canvas"); c.width = 60; c.height = 40;
    const g = c.getContext("2d"); g.fillStyle = "#c22"; g.fillRect(0, 0, 60, 40); g.fillStyle = "#22c"; g.fillRect(0, 0, 20, 40);
    const b = await new Promise((r) => c.toBlob(r, type, 0.9)); return [...new Uint8Array(await b.arrayBuffer())];
  }, type).then((a) => Buffer.from(a));
  // EXIF, little-endian: turned 90°, a camera name, and a GPS directory with a latitude.
  const exif = Buffer.alloc(120); exif.write("II", 0); exif.writeUInt16LE(42, 2); exif.writeUInt32LE(8, 4); exif.writeUInt16LE(3, 8);
  const entry = (at, tag, type, n, v) => { exif.writeUInt16LE(tag, at); exif.writeUInt16LE(type, at + 2); exif.writeUInt32LE(n, at + 4); exif.writeUInt32LE(v, at + 8); };
  entry(10, 0x0112, 3, 1, 6); entry(22, 0x0110, 2, 9, 60); entry(34, 0x8825, 4, 1, 80); exif.write("SPYPHONE\0", 60);
  exif.writeUInt16LE(1, 80); entry(82, 2, 5, 1, 100); exif.write("LATITUDE", 100);
  const seg = (marker, body) => { const h = Buffer.from([0xff, marker, 0, 0]); h.writeUInt16BE(body.length + 2, 2); return Buffer.concat([h, body]); };
  const jpg = await make("image/jpeg"), png = await make("image/png"), webp = await make("image/webp");
  const crc = (await import("node:zlib")).crc32;
  const chunk = (type, data) => { const o = Buffer.alloc(12 + data.length); o.writeUInt32BE(data.length, 0); o.write(type, 4); data.copy(o, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + data.length)), 8 + data.length); return o; };
  const vp8x = Buffer.alloc(18); vp8x.write("VP8X", 0); vp8x.writeUInt32LE(10, 4); vp8x[8] = 0x0c; vp8x.writeUIntLE(59, 12, 3); vp8x.writeUIntLE(39, 15, 3);
  const riff = Buffer.concat([webp.subarray(0, 12), vp8x, webp.subarray(webp.indexOf("VP8 ")), Buffer.from("EXIF"), Buffer.from([exif.length, 0, 0, 0]), exif, Buffer.from("XMP "), Buffer.from([8, 0, 0, 0]), Buffer.from("LATITUDE")]); riff.writeUInt32LE(riff.length - 8, 4);
  const files = {
    "image/jpeg": Buffer.concat([jpg.subarray(0, 2), seg(0xe1, Buffer.concat([Buffer.from("Exif\0\0"), exif])), seg(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0LATITUDE")), seg(0xfe, Buffer.from("SPYPHONE")), jpg.subarray(2), Buffer.from("second picture LATITUDE")]),
    "image/png": Buffer.concat([png.subarray(0, 33), chunk("tEXt", Buffer.from("Where\0LATITUDE")), chunk("eXIf", exif), png.subarray(33)]),
    "image/webp": riff,
    "image/heic": Buffer.concat([Buffer.from("\0\0\0\x18ftypheic"), Buffer.alloc(40, 7), Buffer.from("Exif\0\0"), exif, Buffer.alloc(40, 7)]),
  };
  const cls = (await ada.go("POST", "/api/classes", { name: "Photo class" })).body.class;
  const f = new FormData(); f.append("file", new Blob([readFileSync("tests/e2e/fixtures/two-pages.pdf")], { type: "application/pdf" }), "w.pdf"); f.append("title", "Photos");
  const nb = (await ada.go("POST", `/api/classes/${cls.id}/notebooks`, f)).body.notebook.id;
  await ada.go("POST", `/api/notebooks/${nb}/pages`, { pages: [{ sourceIndex: 0, width: 612, height: 792 }] });
  const page = (await ada.go("GET", `/api/notebooks/${nb}`)).body.pages[0].id;
  const fieldId = (await ada.go("POST", `/api/notebooks/${nb}/fields`, { pageId: page, type: "image", x: 60, y: 300, w: 200, h: 140, label: "Photo" })).body.field.id;
  await ada.go("POST", `/api/notebooks/${nb}/publish`, {});
  await ada.go("POST", `/api/classes/${cls.id}/invite`, { emails: ["sam@students.a.edu"] });
  const sam = person(); await sam.signUp("sam@students.a.edu", "Sam Student", { door: "student" });
  const samId = (await sam.me()).id;
  for (const [type, bytes] of Object.entries(files)) {
    const up = new FormData(); up.append("file", new Blob([bytes], { type }), "photo");
    const r = await sam.go("POST", `/api/notebooks/${nb}/responses/${fieldId}`, up);
    const back = await fetch(`${B}/api/notebooks/${nb}/responses/${fieldId}?student=${samId}`, { headers: { cookie: ada.cookie() } });
    const got = Buffer.from(await back.arrayBuffer());
    const clean = !got.includes("LATITUDE") && (type === "image/heic" || !got.includes("SPYPHONE"));
    check(`photo ${type}: the teacher's download has no location in it`, r.status === 200 && back.status === 200 && got.length > 60 && clean, `${r.status}/${back.status}, ${bytes.length} → ${got.length} bytes`);
    if (type === "image/heic") { check("photo image/heic: same size, only the location blanked", got.length === bytes.length && got.includes("SPYPHONE")); continue; }
    const size = (data) => scratch.evaluate(async ([a, type]) => { const i = new Image(); i.src = URL.createObjectURL(new Blob([new Uint8Array(a)], { type })); await i.decode(); return [i.naturalWidth, i.naturalHeight]; }, [[...data], type]).catch((e) => String(e));
    const look = await size(got), before = await size(bytes);
    check(`photo ${type}: still opens, the right way up`, String(look) === String(before), String(look));
  }
  globalThis.sam = sam;
}

// ---- 5. erasing someone leaves nothing that says who they were
{
  const id = (await globalThis.sam.me()).id;
  await owner.go("DELETE", `/api/admin/users/${id}`);
  const old = (days) => new Date(Date.now() - days * 86400_000).toISOString();
  const [before] = sql("SELECT label FROM trash WHERE kind = 'user'",
    `UPDATE trash SET purge_after = '${old(1)}' WHERE kind = 'user'`,
    `INSERT INTO mail_log (id, address, kind, status, created_at) VALUES ('ml1','sam@students.a.edu','magic','sent','${old(1)}'), ('ml2','old@x.test','magic','sent','${old(91)}'), ('ml3','new@x.test','magic','sent','${old(80)}')`,
    `INSERT INTO mail_queue (id, address, kind, payload, subject, status, created_at) VALUES ('mq1','sam@students.a.edu','invite','{}','s','sent','${old(1)}'), ('mq2','old@x.test','invite','{}','s','sent','${old(31)}'), ('mq3','new@x.test','invite','{}','s','sent','${old(20)}')`,
    `INSERT INTO contact_requests (id, name, email, created_at) VALUES ('c1','Old','old@x.test','${old(366)}'), ('c2','New','new@x.test','${old(300)}')`,
    `INSERT INTO trash (id, kind, target_id, label, deleted_by, deleted_at, purge_after, purged_at, detail) VALUES ('t-old','user','gone','Pat Old · pat@x.test','x','${old(60)}','${old(30)}','${old(30)}','')`);
  const run = await owner.go("POST", "/api/admin/trash/purge-due", {});
  const [trash, log, queue, contact, trail] = sql("SELECT label, detail, purged_at FROM trash WHERE kind = 'user'", "SELECT address FROM mail_log", "SELECT address FROM mail_queue", "SELECT id FROM contact_requests", `SELECT id FROM activity WHERE student_id = '${id}'`);
  const has = (rows, a) => rows.some((r) => r.address === a);
  check("erase: before, the list can say who (so it can be undone)", /sam@students/.test(before[0]?.label ?? ""));
  check("erase: after, no name or address on the list, old entries included", trash.length === 2 && trash.every((t) => t.purged_at && t.label === "Erased account"), `${run.status} ${JSON.stringify(trash.map((t) => t.label))}`);
  check("erase: their mail records and activity go too", !has(log, "sam@students.a.edu") && !has(queue, "sam@students.a.edu") && !trail.length);
  check("records: old mail and contact messages are cleared, recent ones kept", !has(log, "old@x.test") && has(log, "new@x.test") && !has(queue, "old@x.test") && has(queue, "new@x.test") && String(contact.map((c) => c.id)) === "c2", JSON.stringify([log.length, queue.length, contact]));
}

// ---- 6. writing in twice, and mail that's stuck
{
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  sql(`INSERT INTO contact_requests (id, name, email, created_at) VALUES ('c3','Dana','dana@x.test','${ago(2)}')`,
    `INSERT INTO mail_queue (id, address, kind, payload, subject, status, created_at) VALUES ('stuck','s@x.test','invite','{}','s','pending','${ago(20)}')`);
  const p = person();
  const r = await p.go("POST", "/api/contact", { name: "Dana", email: "dana@x.test", message: "One more thing", "cf-turnstile-response": "XXXX.DUMMY.TOKEN.XXXX" });
  check("contact: someone who wrote two minutes ago can write again", r.status === 200, `${r.status} ${r.body?.error ?? ""}`);
  const st = (await p.go("GET", "/api/status")).body;
  check("status: says so when mail has been stuck for 20 minutes", JSON.stringify(st).match(/"key":"email"[^}]*/)?.[0].includes("operational") === false, JSON.stringify(st).slice(0, 200));
}

// ---- 7. on screen
{
  const asked = new Set();
  const open = async (view, cookies = "") => {
    const ctx = await browser.newContext({ viewport: view, deviceScaleFactor: 2 });
    if (cookies) await ctx.addCookies(cookies.split("; ").map((c) => ({ name: c.split("=")[0], value: c.split("=")[1], url: B })));
    const p = await ctx.newPage(); p.setDefaultTimeout(15000);
    p.on("request", (r) => { if (!r.url().startsWith(B) && !/^(data|blob):/.test(r.url())) asked.add(new URL(r.url()).host); });
    p.on("pageerror", (e) => check("no page errors", false, e.message));
    return p;
  };
  const desk = { width: 1280, height: 900 }, phone = { width: 390, height: 844 };
  const p = await open(desk);
  let fonts = true;
  for (const path of ["/", "/privacy", "/help", "/classes"]) {
    await p.goto(B + path); await p.locator("h1").first().waitFor(); await p.waitForTimeout(300); await p.evaluate(() => document.fonts.ready);
    const ok = await p.evaluate(() => [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/"/g, "")));
    if (!ok.includes("Nunito") || !ok.includes("Space Grotesk")) { fonts = false; console.log("      ", path, ok); }
  }
  check("fonts: Nunito and Space Grotesk load on public pages and in the app", fonts);
  check("fonts: no page asks Google for them", ![...asked].some((h) => /fonts\./.test(h)), [...asked].join(", "));

  const cls = (await solo.go("GET", "/api/classes")).body.classes[0];
  const code = (await solo.go("GET", `/api/classes/${cls.id}`)).body.class.joinCode;
  const links = {
    signin: await person().link("ada@a.edu"), adult: await person().link("another@gmail.com", { door: "teacher" }),
    birth: await person().link("student2@gmail.com", { door: "student", classCode: code }),
  };
  for (const [name, l] of Object.entries(links)) for (const [size, view] of [["desktop", desk], ["phone", phone]]) {
    const q = await open(view); await q.goto(l); await q.evaluate(() => document.fonts.ready);
    if (await q.evaluate(() => document.documentElement.scrollWidth > innerWidth)) check(`${name} ${size}: fits`, false);
    await q.screenshot({ path: `${SHOTS}/link-${name}-${size}.png` });
    if (size === "phone") {
      if (name === "adult") await q.check("[name=adult]");
      if (name === "birth") { await q.selectOption("[name=birthMonth]", "4"); await q.selectOption("[name=birthYear]", "2005"); }
      await q.click("button"); await q.waitForURL((u) => !u.pathname.startsWith("/api/"));
      const me = await q.evaluate(() => fetch("/api/me").then((r) => r.json()).then((j) => j.user?.email).catch(() => null));
      check(`screen: ${name} link, answered and pressed on a phone, signs in`, !!me, `${me} ${q.url()}`);
    }
    await q.context().close();
  }

  const w = person(); await w.signUp("newbie@shared.edu", "Newbie");
  const wp = await open(desk, w.cookie()); await wp.goto(B); await wp.getByText("Waiting for your school").waitFor(); await wp.screenshot({ path: `${SHOTS}/waiting.png` });
  check("screen: a waiting teacher is told what happens next", true);

  // Google's half is a stand-in; ours, asking and sending the answer back, is real.
  const g = await open(phone);
  await g.route("https://accounts.google.com/**", (r) => r.fulfill({ contentType: "text/javascript", body: `window.google={accounts:{id:{initialize(o){this.o=o},renderButton(el){const b=document.createElement("button");b.id="gsi";b.style="width:100%;height:50px";b.onclick=()=>this.o.callback({credential:"tok"});el.appendChild(b)},prompt(){},cancel(){}},oauth2:{}}};` }));
  const sent = [];
  let needs = "birth";
  await g.route("**/api/auth/google", (r) => { const b = r.request().postDataJSON(); sent.push(b); return r.fulfill({ json: b.birthYear || b.adult ? { ok: true } : { ok: false, needs } }); });
  await g.goto(`${B}/?signin=1&door=student`);
  await g.locator("#gsi").click({ force: true });
  await g.locator("#birth-month").selectOption("4"); await g.locator("#birth-year").selectOption("2005");
  await g.screenshot({ path: `${SHOTS}/google-birth-phone.png` });
  await g.getByRole("button", { name: "Continue", exact: true }).click(); await g.waitForTimeout(400);
  check("Google: a new student is asked, and the answer goes back with the sign-in", sent.at(-1)?.birthYear === 2005 && sent.at(-1)?.birthMonth === 4 && sent.at(-1)?.credential === "tok", JSON.stringify(sent));
  needs = "adult";
  await g.goto(`${B}/?signin=1&door=teacher`);
  await g.locator("#gsi").click({ force: true });
  await g.getByRole("button", { name: "Yes, that's me" }).waitFor(); await g.screenshot({ path: `${SHOTS}/google-adult-phone.png` });
  await g.getByRole("button", { name: "Yes, that's me" }).click(); await g.waitForTimeout(400);
  check("Google: a new teacher is asked too", sent.at(-1)?.adult === true, JSON.stringify(sent.at(-1)));
  await g.goto(`${B}/?signin=1&auth_error=not_yet&door=student`); await g.getByText("on your own yet").waitFor(); await g.screenshot({ path: `${SHOTS}/not-yet-phone.png` });
}

await browser.close();
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
