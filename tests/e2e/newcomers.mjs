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
      return press(r.body.devLink, { adult: "1" });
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
  globalThis.soloClass = { id: cls.id, code };
}

// ---- 3b. students there: when were you born, and under 13 a parent
{
  const { id: classId, code } = globalThis.soloClass;
  const now = new Date(), y = now.getUTCFullYear(), m = now.getUTCMonth() + 1;
  const enter = async (email, classCode = code) => { const p = person(); await p.press(await p.link(email, { door: "student", classCode }), {}); return p; };
  const age = (p, year, month = 1) => p.go("POST", "/api/auth/age", { year, month });
  const roster = async () => (await solo.go("GET", `/api/classes/${classId}`)).body.roster.map((r) => r.email);
  const answer = (token, what) => person().go("POST", "/api/parent", { token, answer: what });
  const ask = async (p, email) => { const r = await p.go("POST", "/api/waiting/ask", { email }); return { ...r, token: r.body?.devLink?.split("#")[1] }; };
  const day = (n) => new Date(Date.now() - n * 86400_000).toISOString();

  // Something to open: a notebook with an answer box, a keyed one, and a place for a recording.
  const f = new FormData(); f.append("file", new Blob([readFileSync("tests/e2e/fixtures/two-pages.pdf")], { type: "application/pdf" }), "w.pdf"); f.append("title", "Leaf lab");
  const nb = (await solo.go("POST", `/api/classes/${classId}/notebooks`, f)).body.notebook.id;
  await solo.go("POST", `/api/notebooks/${nb}/pages`, { pages: [{ sourceIndex: 0, width: 612, height: 792 }] });
  const pg = (await solo.go("GET", `/api/notebooks/${nb}`)).body.pages[0];
  const box = (await solo.go("POST", `/api/notebooks/${nb}/fields`, { pageId: pg.id, type: "text", x: 60, y: 200, w: 260, h: 34, label: "Name a part" })).body.field.id;
  await solo.go("PATCH", `/api/notebooks/${nb}/fields/${box}`, { answerKey: "SECRETKEY", points: 1 });
  const voice = (await solo.go("POST", `/api/notebooks/${nb}/fields`, { pageId: pg.id, type: "audio", x: 60, y: 300, w: 260, h: 60, label: "Say it" })).body.field.id;
  await solo.go("POST", `/api/notebooks/${nb}/publish`, {});
  const draft = new FormData(); draft.append("file", new Blob([readFileSync("tests/e2e/fixtures/two-pages.pdf")], { type: "application/pdf" }), "d.pdf"); draft.append("title", "Draft");
  const hidden = (await solo.go("POST", `/api/classes/${classId}/notebooks`, draft)).body.notebook.id;

  const teen = await enter("teen@gmail.com");
  check("age: asked first, and nothing else opens", (await teen.me())?.ageGate === "ask" && (await teen.go("GET", "/api/classes")).status === 403 && !(await roster()).includes("teen@gmail.com"));
  check("age: nonsense is refused", (await age(teen, y + 1)).status === 400 && (await age(teen, 2000, 13)).status === 400 && (await age(teen, "2000", 1)).status === 400);
  await age(teen, m === 1 ? y - 14 : y - 13, m === 1 ? 12 : m - 1);
  check("age: 13 and over is in the class they gave a code for", (await teen.me())?.ageGate === null && (await roster()).includes("teen@gmail.com"));
  const edge = await enter("edge@gmail.com");
  await age(edge, y - 13, m);
  check("age: turning 13 this month isn't sure enough", (await edge.me())?.ageGate === "waiting");

  const child = await enter("child@gmail.com");
  const said = await age(child, y - 10, 5);
  await age(child, 2000);
  check("under 13: they wait, and another date doesn't help", said.body?.ok === false && (await child.me())?.ageGate === "waiting");
  const tries = [["GET", "/api/classes"], ["GET", "/api/my/notebooks"], ["GET", `/api/notebooks/${nb}`], ["GET", `/api/notebooks/${nb}/work`], ["PUT", `/api/notebooks/${nb}/values`, { values: [{ fieldId: box, value: "x" }] }], ["POST", "/api/my/personal-notebooks", { title: "x" }], ["POST", "/api/classes/join", { code }], ["POST", "/api/me/tours", { tour: "student.home" }]];
  const got = []; for (const t of tries) { const r = await child.go(...t); if (r.status !== 403) got.push(`${t[0]} ${t[1]} ${r.status}`); }
  check("under 13: every other route is shut while they wait", got.length === 0, got.join(", "));
  check("under 13: the teacher isn't told", !(await roster()).includes("child@gmail.com"));
  const w = (await child.go("GET", "/api/waiting")).body;
  check("under 13: they see their class and its published notebooks", w.classes.length === 1 && String(w.notebooks.map((n) => n.id)) === nb, JSON.stringify(w).slice(0, 200));
  const open = await child.go("GET", `/api/waiting/notebooks/${nb}`);
  check("under 13: they can open one, without its answer key", open.status === 200 && open.body.fields.length === 2 && !/SECRETKEY|answer_key/.test(open.text), String(open.status));
  check("under 13: the page itself loads", (await child.go("GET", `/api/notebooks/${nb}/asset?key=${encodeURIComponent(pg.asset_key)}`)).status === 200);
  const elsewhere = (await ada.go("POST", "/api/classes", { name: "Other" })).body.class;
  const f2 = new FormData(); f2.append("file", new Blob([readFileSync("tests/e2e/fixtures/two-pages.pdf")], { type: "application/pdf" }), "o.pdf"); f2.append("title", "Other");
  const other = (await ada.go("POST", `/api/classes/${elsewhere.id}/notebooks`, f2)).body.notebook.id;
  await ada.go("POST", `/api/notebooks/${other}/pages`, { pages: [{ sourceIndex: 0, width: 612, height: 792 }] }); await ada.go("POST", `/api/notebooks/${other}/publish`, {});
  const shut = []; for (const id of [hidden, other]) for (const path of [`/api/waiting/notebooks/${id}`, `/api/notebooks/${id}/asset`]) shut.push((await child.go("GET", path)).status);
  check("under 13: not a draft, and not another school's", shut.every((s) => s === 404), String(shut));
  const otherCode = (await ada.go("GET", `/api/classes/${elsewhere.id}`)).body.class.joinCode;
  check("under 13: another school's code finds nothing", (await child.go("POST", "/api/waiting/join", { code: otherCode })).status === 404);

  check("parent: a child can't give their own address", (await ask(child, "c.hild+mum@googlemail.com")).status === 400 && (await ask(child, "nope")).status === 400);
  const wrong = await ask(child, "typo@parent.test"), right = await ask(child, "mum@parent.test");
  check("parent: a mistyped address can't answer any more", (await answer(wrong.token, "look")).status === 410 && (await answer(right.token, "look")).body?.name === "Child", right.status);
  check("parent: opening the link changes nothing", (await child.me())?.ageGate === "waiting");
  check("parent: the link signs nobody in", !(await person().go("GET", "/parent")).headers.get("set-cookie"));
  await owner.go("PUT", "/api/admin/under-13", { held: true });
  check("hold: nobody is asked and no yes is taken", (await ask(child, "mum@parent.test")).status === 409 && (await answer(right.token, "yes")).status === 409 && (await child.go("GET", "/api/waiting")).body.held);
  check("hold: only the owner can switch it", (await solo.go("PUT", "/api/admin/under-13", { held: false })).status === 403);
  await owner.go("PUT", "/api/admin/under-13", { held: false });
  await answer(right.token, "yes");
  const cm = await child.me();
  check("parent: one yes and they're in their class", cm?.ageGate === null && cm.under13 && (await roster()).includes("child@gmail.com"));
  const saved = await child.go("PUT", `/api/notebooks/${nb}/values`, { values: [{ fieldId: box, value: "stem" }] });
  const rec = new FormData(); rec.append("file", new Blob(["voice"], { type: "audio/webm" }), "v.webm");
  const spoken = await child.go("POST", `/api/notebooks/${nb}/responses/${voice}`, rec);
  check("after a yes: work saves, a recording doesn't", saved.status === 200 && spoken.status === 403, `${saved.status} ${spoken.status}`);
  const r13 = (await solo.go("GET", `/api/classes/${classId}`)).body.roster;
  check("after a yes: their teacher sees who is under 13", r13.find((r) => r.email === "child@gmail.com")?.under_13 === 1 && r13.find((r) => r.email === "teen@gmail.com")?.under_13 === 0);

  const as = (await solo.go("POST", `/api/classes/${classId}/assignments`, { notebookId: nb, title: "Lab", pageIds: [pg.id], grading: "points", pointsMax: 5 })).body;
  const asId = as?.assignment?.id ?? as?.id;
  sql(`UPDATE classes SET google_course_id = 'g1' WHERE id = '${classId}'`, `UPDATE assignments SET google_coursework_id = 'w1', status = 'active' WHERE id = '${asId}'`);
  const seen = async (p) => (await p.go("GET", `/api/assignments/${asId}`)).body;
  const [cg, tg, sg] = [await seen(child), await seen(teen), await seen(solo)];
  check("after a yes: nothing of theirs goes to Classroom", cg?.classroom === null && !!tg?.classroom && sg?.rows?.find((r) => r.student.email === "child@gmail.com")?.student.under13 === 1, JSON.stringify([cg?.classroom, tg?.classroom]));

  // The day after, one more email. Local mail has nowhere to go, so this checks who it's owed to and that it's sent once.
  sql(`UPDATE parent_asks SET ok_at = '${day(1)}' WHERE email = 'mum@parent.test'`);
  const t1 = (await owner.go("POST", "/api/admin/trash/purge-due", {})).body, t2 = (await owner.go("POST", "/api/admin/trash/purge-due", {})).body;
  check("a day later: the parent hears once more, and only once", t1.thanked === 1 && t2.thanked === 0, JSON.stringify([t1, t2]));

  // Taking it back, a no, and no answer.
  const childId = cm.id;
  await answer(right.token, "no");
  const kid2 = await enter("quiet@gmail.com"); await age(kid2, y - 9); const q2 = await ask(kid2, "dad@parent.test");
  const kid3 = await enter("shy@gmail.com"); await age(kid3, y - 9);
  const kid4 = await enter("left@gmail.com");
  const kid5 = await enter("fresh@gmail.com"); await age(kid5, y - 9); await ask(kid5, "dad@parent.test");
  sql(`UPDATE parent_asks SET asked_at = '${day(15)}' WHERE user_id = '${(await kid2.me()).id}'`, `UPDATE users SET under_13_at = '${day(15)}' WHERE id = '${(await kid3.me()).id}'`, `UPDATE parent_asks SET created_at = '${day(15)}' WHERE user_id = '${(await kid4.me()).id}'`);
  const run = (await owner.go("POST", "/api/admin/trash/purge-due", {})).body;
  const gone = "('child@gmail.com','quiet@gmail.com','shy@gmail.com','left@gmail.com')";
  const [u, inst, vals, trash, links, asks, log, tok] = sql(`SELECT email FROM users WHERE email IN ${gone}`, `SELECT id FROM instances WHERE student_id = '${childId}'`, `SELECT id FROM field_values WHERE value = 'stem'`, `SELECT label, purged_at FROM trash WHERE deleted_by = 'parent'`, "SELECT id FROM parent_links", "SELECT email FROM parent_asks", `SELECT address FROM mail_log WHERE address IN ${gone} OR address LIKE '%parent.test'`, `SELECT email FROM auth_tokens WHERE email IN ${gone}`);
  check("a no or no answer in 14 days: account, work and parent's address are gone at once", run.unanswered === 3 && !u.length && !inst.length && !vals.length && trash.length === 4 && trash.every((t) => t.purged_at && t.label === "Erased account") && links.length === 1 && String(asks.map((a) => a.email).filter(Boolean)) === "dad@parent.test" && !log.length && !tok.length, JSON.stringify([run, u, inst, vals, trash.length, links.length, asks, log, tok]));
  check("a no: they're signed out, and the link is dead", !(await child.me()) && (await answer(right.token, "yes")).status === 410 && (await answer(q2.token, "yes")).status === 410);
  const cl = (await solo.go("GET", `/api/classes/${classId}`)).body.class;
  const teenSees = (await teen.go("GET", `/api/classes/${classId}`)).text + (await teen.go("GET", "/api/classes")).text;
  check("a no: the teacher sees that it happened, a classmate doesn't", cl.tooYoung === 3 && !/too_?young/i.test(teenSees), String(cl.tooYoung));

  // One the teacher added by email, and one with work from before anyone asked.
  await solo.go("POST", `/api/classes/${classId}/invite`, { emails: ["invited@gmail.com"] });
  const inv = person(); await inv.press(await inv.link("invited@gmail.com"), {});
  check("a name the teacher added is asked too", (await inv.me())?.ageGate === "ask");
  await age(inv, y - 11); const gi = await ask(inv, "gran@parent.test");
  await answer(gi.token, "grown");
  const [left] = sql("SELECT email FROM parent_asks WHERE email = 'gran@parent.test'");
  const im = await inv.me();
  check("parent: 'they're 13 now' lifts the limits and drops the parent's address", im?.ageGate === null && !im.under13 && !left.length);
  await teen.go("PUT", `/api/notebooks/${nb}/values`, { values: [{ fieldId: box, value: "petal" }] });
  sql("UPDATE users SET age_ok_at = NULL WHERE email = 'teen@gmail.com'");
  const asked = (await teen.me())?.ageGate; await age(teen, y - 12); const tq = await ask(teen, "pa@parent.test"); await answer(tq.token, "yes");
  const back = (await teen.go("GET", `/api/notebooks/${nb}/work`)).text;
  check("a student from before we asked is stopped, and keeps their work after a yes", asked === "ask" && back.includes("petal"), asked);

  const flood = []; for (let i = 0; i < 6; i++) { const k = await enter(`flood${i}@gmail.com`); await age(k, y - 9); flood.push((await ask(k, "busy@parent.test")).status); }
  check("parent: one inbox can't be flooded", String(flood) === "200,200,200,200,200,429", String(flood));
  const again = await enter("again@gmail.com"); await age(again, y - 9);
  const sends = []; for (let i = 0; i < 6; i++) sends.push((await ask(again, "one@parent.test")).status);
  check("parent: five emails for one child, and no more", String(sends) === "200,200,200,200,200,429", String(sends));

  const pupil = person(); await pupil.press(await pupil.link("tiny@students.a.edu", { door: "student" }), {});
  check("a school's students are never asked", (await pupil.me())?.role === "student" && (await pupil.me())?.ageGate === null && (await pupil.go("GET", "/api/classes")).status === 200);
  const cols = sql("SELECT sql FROM sqlite_master WHERE type = 'table'")[0].map((r) => r.sql).join(" ");
  check("nothing in the database is a date of birth", !/birth/i.test(cols));
  globalThis.enter = enter; globalThis.age = age; globalThis.ask = ask; globalThis.answer = answer;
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
  const [before] = sql("SELECT label FROM trash WHERE kind = 'user' AND deleted_by <> 'parent'",
    `UPDATE trash SET purge_after = '${old(1)}' WHERE kind = 'user'`,
    `INSERT INTO mail_log (id, address, kind, status, created_at) VALUES ('ml1','sam@students.a.edu','magic','sent','${old(1)}'), ('ml2','old@x.test','magic','sent','${old(91)}'), ('ml3','new@x.test','magic','sent','${old(80)}')`,
    `INSERT INTO mail_queue (id, address, kind, payload, subject, status, created_at) VALUES ('mq1','sam@students.a.edu','invite','{}','s','sent','${old(1)}'), ('mq2','old@x.test','invite','{}','s','sent','${old(31)}'), ('mq3','new@x.test','invite','{}','s','sent','${old(20)}')`,
    `INSERT INTO contact_requests (id, name, email, created_at) VALUES ('c1','Old','old@x.test','${old(366)}'), ('c2','New','new@x.test','${old(300)}')`,
    `INSERT INTO trash (id, kind, target_id, label, deleted_by, deleted_at, purge_after, purged_at, detail) VALUES ('t-old','user','gone','Pat Old · pat@x.test','x','${old(60)}','${old(30)}','${old(30)}','')`);
  const run = await owner.go("POST", "/api/admin/trash/purge-due", {});
  const [trash, log, queue, contact, trail] = sql("SELECT label, detail, purged_at FROM trash WHERE kind = 'user' AND deleted_by <> 'parent'", "SELECT address FROM mail_log", "SELECT address FROM mail_queue", "SELECT id FROM contact_requests", `SELECT id FROM activity WHERE student_id = '${id}'`);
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
  };
  for (const [name, l] of Object.entries(links)) for (const [size, view] of [["desktop", desk], ["phone", phone]]) {
    const q = await open(view); await q.goto(l); await q.evaluate(() => document.fonts.ready);
    if (await q.evaluate(() => document.documentElement.scrollWidth > innerWidth)) check(`${name} ${size}: fits`, false);
    await q.screenshot({ path: `${SHOTS}/link-${name}-${size}.png` });
    if (size === "phone") {
      if (name === "adult") await q.check("[name=adult]");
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
  const needs = "adult";
  await g.route("**/api/auth/google", (r) => { const b = r.request().postDataJSON(); sent.push(b); return r.fulfill({ json: b.adult ? { ok: true } : { ok: false, needs } }); });
  await g.goto(`${B}/?signin=1&door=teacher`);
  await g.locator("#gsi").click({ force: true });
  await g.getByRole("button", { name: "Yes, that's me" }).waitFor(); await g.screenshot({ path: `${SHOTS}/google-adult-phone.png` });
  await g.getByRole("button", { name: "Yes, that's me" }).click(); await g.waitForTimeout(400);
  check("Google: a new teacher is asked too", sent.at(-1)?.adult === true, JSON.stringify(sent.at(-1)));

  // The whole of it on a phone, as a child and a parent see it.
  const kid = person(); const shot = async (pg, name) => { await pg.evaluate(() => document.fonts.ready); if (await pg.evaluate(() => document.documentElement.scrollWidth > innerWidth)) check(`${name}: fits`, false); await pg.screenshot({ path: `${SHOTS}/${name}.png` }); };
  await kid.press(await kid.link("maya.lopez@gmail.com", { door: "student", classCode: code }), {});
  const k = await open(phone, kid.cookie());
  // A pen drawn by script has no real pointer to capture.
  await k.addInitScript(() => { Element.prototype.setPointerCapture = () => {}; }); await k.goto(B);
  await k.getByRole("heading", { name: "When were you born?" }).waitFor();
  const words = (await k.locator("main").innerText()).replace(/January[\s\S]*December/, "");
  check("screen: the question gives no hint of what age counts", !/1[0-9]|older|younger|under|parent/i.test(words), words);
  await k.selectOption("#born-month", "5"); await k.fill("#born-year", String(new Date().getUTCFullYear() - 11)); await shot(k, "1-birthday");
  await k.getByRole("button", { name: "Next" }).click(); await k.getByTestId("birthday-check").waitFor(); await shot(k, "2-check");
  await k.getByRole("button", { name: "Yes, that's right" }).click(); await k.getByTestId("ask-parent").waitFor(); await k.getByText("Leaf lab").waitFor(); await shot(k, "3-ask-parent");
  await k.getByLabel("Parent's or guardian's email").fill("rosa.lopez@parent.test"); await k.getByRole("button", { name: "Send it" }).click();
  const dev = await k.getByTestId("dev-link").getAttribute("href"); await k.evaluate(() => document.querySelector("[data-testid=dev-link]").style.display = "none"); await shot(k, "4-waiting");
  const wrote = []; k.on("request", (r) => { if (r.method() !== "GET") wrote.push(`${r.method()} ${r.url()}`); });
  await k.getByRole("link", { name: "Try Leaf lab" }).click(); await k.getByTestId("trying").waitFor(); await k.locator("canvas").first().waitFor(); await k.waitForTimeout(1500);
  const cv = await k.locator("canvas").first().boundingBox();
  const pen = (type, x, yy, buttons = 1) => k.evaluate(([type, x, yy, buttons]) => document.elementFromPoint(x, yy)?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: yy, pointerId: 7, pointerType: "pen", isPrimary: true, buttons, pressure: 0.5 })), [type, x, yy, buttons]);
  const [px, py] = [cv.x + cv.width * 0.3, cv.y + cv.height * 0.6];
  await pen("pointerdown", px, py); for (let i = 1; i < 12; i++) await pen("pointermove", px + i * 8, py + Math.sin(i) * 14); await pen("pointerup", px + 90, py, 0); await k.waitForTimeout(800);
  await shot(k, "5-try"); await k.waitForTimeout(2500);
  check("screen: trying a notebook sends nothing", wrote.length === 0, wrote.join(", "));
  await k.getByRole("link", { name: "Back" }).click(); await k.getByTestId("ask-parent").waitFor();

  // Something automated opens the parent's page: it gets a button, not a yes.
  const bot = await open(phone); await bot.goto(B + dev); await bot.getByRole("button", { name: "Yes, Maya may use it" }).waitFor(); await shot(bot, "6-parent-choose");
  check("screen: a mail scanner opening the parent's page says nothing for them", (await kid.me())?.ageGate === "waiting");
  const ctx = await browser.newContext({ viewport: phone, deviceScaleFactor: 2 }); await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
  const par = await ctx.newPage(); await par.goto(B + dev); await par.getByText("That's all we need").waitFor(); await shot(par, "7-parent-yes");
  check("screen: the button in the email is a yes by itself", (await kid.me())?.ageGate === null);
  await k.reload(); await k.getByText("My notebooks").first().waitFor(); check("screen: and the child's own page opens", true);
  await par.getByRole("button", { name: "Take it back" }).click(); await par.getByRole("heading", { name: /Delete what we have/ }).waitFor(); await shot(par, "8-parent-take-back");
  await par.getByRole("button", { name: "Yes, delete it" }).click(); await par.getByText("It's deleted").waitFor();
  check("screen: taking it back deletes the account", !(await kid.me()));
  const tch = await open(desk, solo.cookie()); await tch.goto(`${B}/classes/${cls.id}`); for (const b of await tch.getByRole("button", { name: /skip/i }).all()) await b.click().catch(() => {});
  await tch.getByRole("button", { name: "Not now" }).click({ timeout: 8000 }).catch(() => {}); await tch.getByText("Roster", { exact: true }).first().click(); await tch.getByTestId("too-young").waitFor(); await shot(tch, "9-teacher-roster");
  const adm = await open(desk, owner.cookie()); await adm.goto(`${B}/admin`); await adm.getByRole("button", { name: "Users", exact: true }).click(); await adm.getByTestId("under-13").waitFor(); await shot(adm, "10-admin");
}

await browser.close();
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
