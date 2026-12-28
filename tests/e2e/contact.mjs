// The contact form and its bot check (Cloudflare Turnstile, with Cloudflare's
// always-passes test keys). The worker really calls Cloudflare, so this needs
// the network; the browser's half is a stand-in script, so each thing the real
// one can do (pass, ask for a tick, be blocked, expire) happens on demand.
//   tests/e2e/run.sh contact
//   TURNSTILE_SECRET_KEY=2x0000000000000000000000000000000AA tests/e2e/run.sh contact   Cloudflare refuses
//   TURNSTILE_SECRET_KEY=wrong tests/e2e/run.sh contact                                 our secret is wrong
//   node tests/e2e/contact.mjs http://localhost:8799 <state dir> <screenshot dir>
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";

const [B, STATE, SHOTS = "/tmp/contact-shots"] = process.argv.slice(2);
mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? ` — ${d}` : ""}`); };

const GOOD = "XXXX.DUMMY.TOKEN.XXXX"; // what Cloudflare's test site key hands out
const rows = () => {
  const out = execFileSync("npx", ["wrangler", "d1", "execute", "notesanity", "--local", "--persist-to", `${STATE}/db`, "--json",
    "--command", "SELECT email, status, message FROM contact_requests ORDER BY created_at"], { stdio: ["ignore", "pipe", "ignore"] });
  return JSON.parse(out.toString())[0].results;
};
// Ten tries a minute per address is the form's own limit; each request here is a different visitor.
let visitor = 0;
const ip = () => `203.0.113.${++visitor}`;
const json = (body) => fetch(`${B}/api/contact`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip() }, body: JSON.stringify(body) });
const native = (body) => fetch(`${B}/api/contact`, { method: "POST", redirect: "manual", headers: { "cf-connecting-ip": ip() }, body: new URLSearchParams(body) });

const done = () => {
  console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
  process.exit(results.length && results.every(Boolean) ? 0 : 1);
};

// The default test secret approves any token, so the other two answers
// Cloudflare can give each need a server started with another secret.
const SECRET = process.env.TURNSTILE_SECRET_KEY ?? "";
if (SECRET) {
  const res = await json({ name: "Dana", email: "other@school.test", message: "Hello", "cf-turnstile-response": "made-up" });
  const n = rows().length;
  if (SECRET.startsWith("2x")) check("token Cloudflare refuses: turned away, nothing stored", res.status === 403 && n === 0, `${res.status}, ${n} stored`);
  else check("our own secret is wrong: the message still gets through", res.status === 200 && n === 1, `${res.status}, ${n} stored`);
  done();
}

// ---- the endpoint, as a script would hit it
let r = await json({ name: "Bot", email: "none@spam.test", message: "buy" });
check("no token: refused", r.status === 403, `${r.status} ${(await r.json()).error}`);
r = await json({ name: "Bot", email: "long@spam.test", "cf-turnstile-response": "x".repeat(3000) });
check("oversized token: refused", r.status === 403, String(r.status));
r = await json({ name: "Bot", email: "trap@spam.test", website: "http://spam.test", "cf-turnstile-response": GOOD });
check("honeypot filled: told ok", r.status === 200);
r = await native({ name: "Bot", email: "native-none@spam.test" });
check("plain form, no token: sent back with a reason", r.status === 303 && r.headers.get("location").endsWith("/contact#err-check"), r.headers.get("location"));
r = await native({ name: "Dana", email: "native@school.test", message: "Plain form", "cf-turnstile-response": GOOD });
check("plain form with a token: accepted", r.status === 303 && r.headers.get("location").endsWith("/contact#sent"), r.headers.get("location"));
r = await json({ name: "", email: "x@school.test", "cf-turnstile-response": GOOD });
check("missing name still explained", r.status === 400);

// ---- the page
const b = await chromium.launch();
const STUB = {
  pass: `window.__resets=0;window.turnstile={render(el,o){setTimeout(()=>o.callback("${GOOD}"),50);this.o=o;return "w"},reset(){window.__resets++;const o=this.o;setTimeout(()=>o.callback("${GOOD}"),50)}};contactCheckReady();`,
  slow: `window.turnstile={render(el,o){setTimeout(()=>o.callback("${GOOD}"),2500);return "w"},reset(){}};contactCheckReady();`,
  tick: `window.turnstile={render(el,o){setTimeout(()=>{o["before-interactive-callback"]();const b=document.createElement("button");b.type="button";b.id="tick";b.textContent="Verify you are human";b.onclick=()=>o.callback("${GOOD}");el.appendChild(b)},50);return "w"},reset(){}};contactCheckReady();`,
};
async function open(mode, view = { width: 1280, height: 1000 }) {
  const p = await (await b.newContext({ viewport: view, deviceScaleFactor: 2 })).newPage();
  p.setDefaultTimeout(15000);
  p.on("pageerror", (e) => check("no page errors", false, e.message));
  await p.route("https://challenges.cloudflare.com/**", (route) => STUB[mode] ? route.fulfill({ contentType: "text/javascript", body: STUB[mode] }) : route.abort());
  const from = ip();
  await p.route("**/api/contact", (route) => route.continue({ headers: { ...route.request().headers(), "cf-connecting-ip": from } }));
  await p.goto(`${B}/contact`);
  await p.addStyleTag({ content: ".site-header{position:static!important}" }); // or it covers the screenshots
  return p;
}
const fill = async (p, email, message) => {
  await p.fill("#name", "Dana Rivera");
  await p.fill("#email", email);
  await p.fill("#message", message);
};

let p = await open("pass");
await fill(p, "pass@school.test", "We'd like to try it with grade 6.");
await p.waitForTimeout(200);
await p.locator("#form-card").screenshot({ path: `${SHOTS}/1-form.png` });
await p.click("#send");
await p.locator("#sent").waitFor();
check("person: message sent", true);
await p.close();

p = await open("slow");
await fill(p, "slow@school.test", "Quick typist");
await p.click("#send");
check("sending before the check is done: waits", await p.locator("#send").isDisabled());
await p.locator("#sent").waitFor();
check("then sends by itself", true);
await p.close();

p = await open("tick");
await fill(p, "tick@school.test", "Asked to tick");
await p.locator("#tick").waitFor();
await p.click("#send");
await p.locator("#formerr").waitFor();
check("asked to tick: says so, keeps the message", /tick the box/.test(await p.locator("#formerr").textContent()) && await p.inputValue("#message") === "Asked to tick");
await p.click("#tick");
await p.click("#send");
await p.locator("#sent").waitFor();
check("after the tick: sent", true);
await p.close();

p = await open("blocked");
await fill(p, "blocked@school.test", "Line one & two\nLine three");
await p.click("#send");
const link = p.locator("#formerr a");
await link.waitFor();
const href = await link.getAttribute("href");
check("check blocked by a school filter: offers an email with their words", href.startsWith("mailto:support@notesanity.com?") && decodeURIComponent(href).includes("Line one & two\nLine three"), href);
check("the form is still filled in and usable", await p.inputValue("#message") !== "" && await p.locator("#send").isEnabled());
await p.locator("#form-card").screenshot({ path: `${SHOTS}/2-stopped.png` });
await p.close();

p = await open("pass", { width: 390, height: 844 });
await fill(p, "pass@school.test", "Second message straight away");
await p.waitForTimeout(200);
await p.click("#send");
await p.locator("#formerr").waitFor();
check("a refused send gets a fresh token for the next try", /just received/.test(await p.locator("#formerr").textContent()) && await p.evaluate(() => window.__resets) === 1);
await p.close();
await b.close();

// ---- what was kept
const kept = rows();
const emails = kept.map((k) => k.email);
check("no spam stored", !emails.some((e) => e.endsWith("spam.test")), emails.join(", "));
check("every real message stored", ["native", "pass", "slow", "tick"].every((n) => emails.filter((e) => e === `${n}@school.test`).length === 1));
check("and emailed", kept.every((k) => k.status === "new"), kept.map((k) => k.status).join(", "));
const log = readFileSync(`${STATE}/server.log`, "utf8");
console.log("mail in log:", (log.match(/support@notesanity\.com/g) ?? []).length);

done();
