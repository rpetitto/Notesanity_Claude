// District addresses (woodward.notesanity.com), against a made-up base domain.
//   npx wrangler dev --port 8799 --persist-to <fresh dir> --var AUTH_DEV_LINKS:1 --var BASE_DOMAIN:notesanity.test
//   node tests/e2e/subdomains.mjs http://localhost:8799 <state dir> <screenshot dir>
//
// Chromium is told that notesanity.test and every *.notesanity.test are this
// machine, so cookies, redirects and the sign-in page behave as they will on
// the real domain.
import { openLink } from "./open-link.mjs";
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import http from "node:http";

const [B, STATE, SHOTS = "/tmp/subdomain-shots"] = process.argv.slice(2);
mkdirSync(SHOTS, { recursive: true });
const port = new URL(B).port;
const MAIN = `http://notesanity.test:${port}`;
const WOOD = `http://woodward.notesanity.test:${port}`;
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? ` — ${d}` : ""}`); };
/**
 * fetch() won't send a Host header of our choosing, and that header is the
 * whole point here, so requests "to" a district address go through node:http.
 */
function hfetch(url, { method = "GET", headers = {}, body, redirect } = {}) {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: u.port, path: u.pathname + u.search, method, headers }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        const sc = [].concat(res.headers["set-cookie"] ?? []);
        resolve({
          ok: res.statusCode < 400, status: res.statusCode,
          headers: { getSetCookie: () => sc, get: (k) => res.headers[k.toLowerCase()] ?? null },
          json: async () => JSON.parse(data), text: async () => data,
        });
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}
const sql = (q) => execFileSync("npx", ["wrangler", "d1", "execute", "notesanity", "--local", "--persist-to", `${STATE}/db`, "--command", q], { stdio: "pipe" });

// The first sign-up founds the school, which gets its address from its domain.
const PASSWORD = "correct horse battery";
const TEACHER = "teacher@woodward.edu";
{
  const r = await fetch(`${B}/api/auth/password/register`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: TEACHER, password: PASSWORD, name: "Ms Teacher", door: "teacher" }),
  }).then((r) => r.json());
  await openLink(r.devLink);
}
const d = await hfetch(`${B}/api/district`, { headers: { host: `woodward.notesanity.test:${port}` } }).then((r) => r.json());
sql(`UPDATE orgs SET name = 'Woodward Academy' WHERE subdomain = 'woodward'`);
check("a new school gets an address from its domain", d.district?.subdomain === "woodward", JSON.stringify(d));

// Cookies off the real domain stay host-only.
{
  const r = await fetch(`${B}/api/auth/password/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: TEACHER, password: PASSWORD }) });
  const sc = r.headers.getSetCookie().join(" | ");
  check("on localhost the session cookie has no Domain", r.ok && !/Domain=/i.test(sc), sc);
}

const browser = await chromium.launch({
  args: [`--host-resolver-rules=MAP notesanity.test 127.0.0.1, MAP *.notesanity.test 127.0.0.1`],
});
const fresh = async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
  return [ctx, await ctx.newPage()];
};

{
  const [ctx, page] = await fresh();
  // A name no school has goes to the main site.
  await page.goto(`http://nobody.notesanity.test:${port}/`);
  await page.waitForLoadState("networkidle");
  check("an unknown address goes to the main site", new URL(page.url()).host === `notesanity.test:${port}`, page.url());

  // Woodward's own address is its sign-in page, with its name on it.
  await page.goto(`${WOOD}/`);
  await page.getByText("Woodward Academy · Sign in").waitFor({ timeout: 15000 });
  check("the district address shows the district's sign-in", true);
  await page.screenshot({ path: `${SHOTS}/1-district-signin.png` });
  check("the header's home link goes to the main site", (await page.getByRole("link", { name: /Back to\s*home/ }).getAttribute("href")) === `${MAIN}/`);
  await page.getByText("Teacher", { exact: true }).click();
  const google = await page.getByRole("link", { name: "Continue with Google" }).getAttribute("href");
  check("Google sign-in goes to the main address", google?.startsWith(`${MAIN}/?signin=1`) && google.includes("district=woodward") && google.includes("door=teacher"), google);
  await page.screenshot({ path: `${SHOTS}/2-district-teacher.png` });

  // The main address, signing in on Woodward's behalf, says so too.
  await page.goto(google);
  await page.getByText("Woodward Academy · Sign in").waitFor({ timeout: 15000 });
  check("the main address keeps the district's name and the chosen door", await page.getByText("Signing in as a teacher").isVisible());
  await ctx.close();
}

// Sign in over the API on the district address and hand the cookie to a browser.
async function signedInContext(host) {
  const r = await hfetch(`${B}/api/auth/password/login`, {
    method: "POST", headers: { "content-type": "application/json", host },
    body: JSON.stringify({ email: TEACHER, password: PASSWORD }),
  });
  const sc = r.headers.getSetCookie();
  return sc;
}
{
  const sc = await signedInContext(`woodward.notesanity.test:${port}`);
  const set = sc.find((c) => c.startsWith("notesanity_session=") && /Domain=notesanity\.test/i.test(c));
  check("signing in on a district address sets the cookie for the whole domain", !!set, sc.join(" | "));
  const value = set.split(";")[0].split("=")[1];

  const [ctx, page] = await fresh();
  await ctx.addCookies([{ name: "notesanity_session", value, domain: ".notesanity.test", path: "/", httpOnly: true, sameSite: "Lax" }]);

  // Not working there yet: a signed-in person is moved to the main address.
  await page.goto(`${WOOD}/classes`);
  await page.waitForURL((u) => u.host === `notesanity.test:${port}`, { timeout: 15000 });
  await page.waitForLoadState("networkidle");
  check("while the school works on the main address, people are moved there, signed in",
    new URL(page.url()).pathname === "/classes" && !(await page.getByText("Who's signing in?").isVisible()), page.url());

  // Switch Woodward to working on its own address.
  sql(`UPDATE orgs SET subdomain_home = 1 WHERE subdomain = 'woodward'`);
  await page.goto(`${MAIN}/classes`);
  await page.waitForURL((u) => u.host === `woodward.notesanity.test:${port}`, { timeout: 15000 });
  await page.waitForLoadState("networkidle");
  check("once it works there, the main address moves people to the school's", new URL(page.url()).pathname === "/classes", page.url());
  await page.screenshot({ path: `${SHOTS}/3-working-on-district.png` });
  check("still signed in on the school's address", !(await page.getByText("Who's signing in?").isVisible()));

  // My School shows the address.
  await page.goto(`${WOOD}/admin`);
  await page.getByText("Your school's own sign-in page").waitFor({ timeout: 15000 }).then(() => check("My School shows the school's address", true), () => check("My School shows the school's address", false));
  await page.screenshot({ path: `${SHOTS}/4-my-school.png`, fullPage: false });
  await ctx.close();
}

// A session from before addresses (host-only on the main address) is widened, not lost.
{
  const r = await fetch(`${B}/api/auth/password/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: TEACHER, password: PASSWORD }) });
  const value = r.headers.getSetCookie().find((c) => c.startsWith("notesanity_session="))?.split(";")[0].split("=")[1];
  const me = await hfetch(`${B}/api/me`, { headers: { host: `notesanity.test:${port}`, cookie: `notesanity_session=${value}` } });
  const sc = me.headers.getSetCookie();
  check("an old main-address cookie is re-issued for the whole domain",
    sc.some((c) => c.startsWith(`notesanity_session=${value}`) && /Domain=notesanity\.test/i.test(c)) &&
    sc.some((c) => c.startsWith("notesanity_session=;") && !/Domain=/i.test(c)), sc.join(" | "));
}

// Signing out clears both kinds.
{
  const r = await hfetch(`${B}/api/auth/leave`, { redirect: "manual", headers: { host: `woodward.notesanity.test:${port}`, cookie: "notesanity_session=x" } });
  const sc = r.headers.getSetCookie();
  check("signing out clears the domain-wide cookie", sc.some((c) => /^notesanity_session=;.*Domain=notesanity\.test.*Max-Age=0/i.test(c)), sc.join(" | "));
}

// The superadmin grid validates names.
{
  const status = await hfetch(`${B}/api/district?slug=woodward`, { headers: { host: `notesanity.test:${port}` } }).then((r) => r.json());
  check("the main address can look up a district by name", status.district?.name === "Woodward Academy", JSON.stringify(status));
}

await browser.close();
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
