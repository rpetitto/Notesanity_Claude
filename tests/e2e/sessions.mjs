// Ending access: changing a password, signing out everywhere, and an admin
// blocking someone who has left.
//   node tests/e2e/sessions.mjs http://localhost:8799 <screenshot dir>
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const [B, SHOTS = "/tmp/sessions-shots"] = process.argv.slice(2);
mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? ` — ${d}` : ""}`); };
const PW = "correct-horse-battery";

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const device = async (opts = {}) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, ...opts });
  const req = async (method, path, data, form) => {
    const r = await ctx.request.fetch(B + path, { method, data, form, maxRedirects: 0 });
    let body; try { body = await r.json(); } catch { body = null; }
    return { status: r.status(), body, location: r.headers().location };
  };
  return {
    ctx, req,
    who: async () => (await req("GET", "/api/me")).body?.user?.email ?? null,
    open: (link) => req("POST", link.replace(B, ""), undefined, { adult: "1" }),
    login: (email, password = PW) => req("POST", "/api/auth/password/login", { email, password }),
  };
};
const link = async (d, email, purpose) => (await d.req("POST", "/api/auth/magic/request", { email, purpose })).body?.devLink;
const signUp = async (email, name) => {
  const d = await device();
  const r = await d.req("POST", "/api/auth/password/register", { email, password: PW, name, door: "teacher" });
  await d.open(r.body.devLink);
  d.me = (await d.req("GET", "/api/me")).body.user;
  for (const tour of ["teacher.home", "teacher.class", "teacher.notebook"]) await d.req("POST", "/api/me/tours", { tour, status: "dismissed" });
  return d;
};

const owner = await signUp("r.petitto@gmail.com", "Platform Owner");
for (const x of ["a", "b"]) await owner.req("POST", "/api/admin/orgs", { name: `${x} school`, primaryDomain: `${x}.edu`, teacherDomains: `${x}.edu`, studentDomains: `students.${x}.edu` });
const admin = await signUp("admin@a.edu", "Ada Admin");
const lee = await signUp("lee@a.edu", "Ms. Lee");
const other = await signUp("admin@b.edu", "Other Admin");
for (const a of [admin, other]) await owner.req("PATCH", `/api/admin/users/${a.me.id}`, { column: "is_admin", value: 1 });

// ---- changing a password
{
  const second = await device(); await second.login("lee@a.edu");
  const reader = await device();
  const magic = await link(reader, "lee@a.edu"), reset = await link(reader, "lee@a.edu", "reset");
  const r = await lee.req("POST", "/api/auth/password/change", { currentPassword: PW, newPassword: "another-long-one" });
  check("password change: this device stays, the other is signed out", r.status === 200 && await lee.who() === "lee@a.edu" && await second.who() === null);
  const m = await reader.open(magic), s = await reader.open(reset);
  check("password change: earlier sign-in and reset links are canceled", [m, s].every((x) => /link_expired/.test(x.location)) && await reader.who() === null);
  await reader.open(await link(reader, "lee@a.edu"));
  check("password change: a new link still works", await reader.who() === "lee@a.edu");
  await lee.req("POST", "/api/auth/password/change", { currentPassword: "another-long-one", newPassword: PW });
}

// ---- sign out everywhere, from the page
{
  const second = await device(); await second.login("lee@a.edu");
  const reader = await device(); const pending = await link(reader, "lee@a.edu");
  const p = await lee.ctx.newPage(); p.setDefaultTimeout(10000);
  await p.goto(`${B}/settings`);
  await p.evaluate(() => localStorage.setItem("notesanity:google-tokens:x", "[]"));
  const card = p.getByTestId("signout-everywhere-card");
  await card.scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${SHOTS}/1-settings.png` });
  await card.getByRole("button").click();
  await p.getByRole("dialog").waitFor();
  await p.screenshot({ path: `${SHOTS}/2-confirm.png` });
  check("sign out everywhere: nothing happens before confirming", await second.who() === "lee@a.edu");
  await Promise.all([p.waitForURL(/signin=1/), p.getByRole("dialog").getByRole("button", { name: "Sign out everywhere" }).click()]);
  check("sign out everywhere: every device is out", await lee.who() === null && await second.who() === null);
  check("sign out everywhere: remembered Google access is dropped", await p.evaluate(() => localStorage.getItem("notesanity:google-tokens:x")) === null);
  await reader.open(pending);
  check("sign out everywhere: an unopened link is canceled", await reader.who() === null);
  check("sign out everywhere: other people stay in", await admin.who() === "admin@a.edu");
  check("sign out everywhere: signing in again works", (await lee.login("lee@a.edu")).status === 200 && await lee.who() === "lee@a.edu");
  check("sign out everywhere: refused when signed out", (await (await device()).req("POST", "/api/auth/signout-everywhere", {})).status === 401);
  await p.close();
}

// ---- who may block whom
const put = (d, id, blocked = true) => d.req("PUT", `/api/org/users/${id}/blocked`, { blocked });
check("block: a teacher who isn't an admin can't", (await put(lee, admin.me.id)).status === 403);
check("block: another school's admin can't", (await put(other, lee.me.id)).status === 404 && await lee.who() === "lee@a.edu");
check("block: signed out can't", (await put(await device(), lee.me.id)).status === 401);
check("block: not yourself", (await put(admin, admin.me.id)).status === 400);
check("block: not a platform owner", [400, 404].includes((await put(admin, owner.me.id)).status) && await owner.who() !== null);

// ---- blocking, from the page
{
  const cls = (await lee.req("POST", "/api/classes", { name: "Period 1" })).body.class;
  const reader = await device();
  const pending = await link(reader, "lee@a.edu");
  const p = await admin.ctx.newPage(); p.setDefaultTimeout(10000);
  await p.goto(`${B}/admin`);
  const btn = p.getByRole("button", { name: "Block Ms. Lee", exact: true });
  await btn.scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${SHOTS}/3-people.png` });
  check("block: no button beside your own name", await p.getByRole("button", { name: "Block Ada Admin" }).count() === 0);
  await btn.click(); await p.getByRole("dialog").waitFor();
  await p.screenshot({ path: `${SHOTS}/4-block-confirm.png` });
  await p.getByRole("dialog").getByRole("button", { name: "Block", exact: true }).click();
  await p.getByRole("button", { name: "Unblock Ms. Lee" }).waitFor();
  await p.screenshot({ path: `${SHOTS}/5-blocked.png` });
  check("block: signed out at once", await lee.who() === null && (await lee.req("GET", "/api/classes")).status === 401);
  await reader.open(pending);
  check("block: an earlier link is canceled", await reader.who() === null);
  const right = await lee.login("lee@a.edu"), wrong = await lee.login("lee@a.edu", "not-the-password");
  check("block: password refused, and only the right one is told why", right.status === 403 && /blocked/.test(right.body.error) && wrong.status === 401 && !/blocked/.test(wrong.body.error), `${right.status}/${wrong.status}`);
  const ask = await reader.req("POST", "/api/auth/magic/request", { email: "lee@a.edu" });
  check("block: no new link is sent, and the reply doesn't say so", ask.status === 200 && JSON.stringify(ask.body) === '{"ok":true}');
  const reg = await reader.req("POST", "/api/auth/password/register", { email: "lee@a.edu", password: PW, name: "x", door: "teacher" });
  check("block: signing up again gets nowhere", reg.status === 200 && !reg.body.devLink);

  const phone = await device({ viewport: { width: 390, height: 844 } }); await phone.login("admin@a.edu");
  const q = await phone.ctx.newPage(); await q.goto(`${B}/admin`);
  await q.getByRole("button", { name: "Unblock Ms. Lee" }).scrollIntoViewIfNeeded();
  await q.screenshot({ path: `${SHOTS}/6-people-phone.png` });
  check("block: People fits a phone", await q.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  await p.getByRole("button", { name: "Unblock Ms. Lee" }).click();
  await p.getByRole("button", { name: "Block Ms. Lee", exact: true }).waitFor();
  await lee.login("lee@a.edu");
  const mine = (await lee.req("GET", "/api/classes")).body.classes ?? [];
  check("unblock: back in, with their class", await lee.who() === "lee@a.edu" && mine.some((c) => c.id === cls.id));
  check("block: the platform owner can, in any school", (await put(owner, other.me.id)).status === 200 && await other.who() === null);
  const out = await device(); const o = await out.ctx.newPage(); await o.goto(`${B}/?auth_error=blocked`);
  check("a blocked sign-in link says why", await o.getByText("This account is blocked").waitFor({ timeout: 8000 }).then(() => true, () => false));
}

// ---- a superadmin's support view ends with their sessions
{
  await owner.req("POST", "/api/admin/impersonate", { targetUserId: lee.me.id, reason: "test" });
  const copy = await device(); await copy.ctx.addCookies(await owner.ctx.cookies());
  const during = await copy.who();
  const own = await device(); await own.login("r.petitto@gmail.com");
  await own.req("POST", "/api/auth/signout-everywhere", {});
  check("support view ends when its owner signs out everywhere", during === "lee@a.edu" && await copy.who() === null, `during: ${during}`);
}

await browser.close();
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
