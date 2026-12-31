// "Open class settings" on a class card's menu (Classes page) opens the
// settings popup over the list instead of navigating into the class.
//   node tests/e2e/class-settings.mjs http://localhost:8799 <screenshot dir>
import { openLink } from "./open-link.mjs";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const [B, SHOTS = "/tmp/class-settings-shots"] = process.argv.slice(2);
mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? ` — ${d}` : ""}`); };

let cookie = "";
const T = async (m, p, body) => {
  const r = await fetch(B + p, { method: m, headers: { "content-type": "application/json", cookie }, body: body ? JSON.stringify(body) : undefined });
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

await T("POST", "/api/auth/password/register", { email: "lee@example.edu", password: "correct-horse-battery", name: "Ms. Lee", door: "teacher" });
const cls = (await T("POST", "/api/classes", { name: "PTO Notesanity Class" })).class;
await T("POST", "/api/classes", { name: "Period 2" });
for (const tour of ["teacher.home", "teacher.class", "teacher.notebook"]) await T("POST", "/api/me/tours", { tour, status: "dismissed" });

const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
{ const [n, v] = cookie.split("="); await ctx.addCookies([{ name: n, value: v, url: B }]); }
const p = await ctx.newPage();
p.setDefaultTimeout(10000);
p.on("pageerror", (e) => console.log("pageerror:", e.message));

await p.goto(`${B}/classes`);
await p.getByText("PTO Notesanity Class").first().waitFor();
const card = p.locator("a", { hasText: "PTO Notesanity Class" }).first();
await card.getByRole("button").last().click();
await p.getByText("Open class settings").waitFor();
check("card menu: no Archive item", await p.getByRole("menuitem", { name: /archive/i }).count() === 0 && await p.getByText("Archive class").count() === 0);
check("card menu: no descriptions", await p.getByText("Details, emoji").count() === 0);
await p.screenshot({ path: `${SHOTS}/1-menu.png` });
await p.getByText("Open class settings").click();

const dialog = p.getByRole("dialog");
await dialog.getByText("Class settings").waitFor();
check("popup opens", await dialog.count() === 1);
check("stays on the Classes page", new URL(p.url()).pathname === "/classes", p.url());
await p.locator("#cls-room").waitFor();
await p.screenshot({ path: `${SHOTS}/2-settings-popup.png` });

await p.locator("#cls-room").fill("MS201");
await dialog.getByRole("button", { name: /save/i }).click();
await p.getByText("Class details saved").waitFor();
const saved = (await T("GET", `/api/classes/${cls.id}`)).class;
check("details save from the popup", saved.room === "MS201", saved.room);

await dialog.getByRole("button", { name: "Style" }).click();
await p.screenshot({ path: `${SHOTS}/3-style-tab.png` });

await p.keyboard.press("Escape");
await p.waitForTimeout(300);
check("Escape closes it", await p.getByRole("dialog").count() === 0);
check("still on the Classes page after closing", new URL(p.url()).pathname === "/classes");

// Clicking the card itself still opens the class.
await card.locator("text=PTO Notesanity Class").click();
await p.waitForURL(`**/classes/${cls.id}`);
check("card click still opens the class", new URL(p.url()).pathname === `/classes/${cls.id}`);

// Archive from the popup, then bring it back from the Archived list.
const arch = (await T("POST", "/api/classes", { name: "Spring Seminar" })).class;
await p.goto(`${B}/classes`);
await p.getByText("Spring Seminar").first().waitFor();
await p.locator("a", { hasText: "Spring Seminar" }).first().getByRole("button").last().click();
await p.getByText("Open class settings").click();
await p.getByRole("button", { name: "Archive this class" }).click();
await p.getByText("Archive this class?").waitFor();
await p.screenshot({ path: `${SHOTS}/5-archive-confirm.png` });
await p.getByRole("button", { name: "Archive the class" }).click();
await p.getByText("Class archived").waitFor();
await p.waitForTimeout(300);
check("archive: popup closed, class off the list", await p.getByRole("dialog").count() === 0 && await p.getByText("Spring Seminar").count() === 0);
check("archive: server agrees", !!(await T("GET", `/api/classes/${arch.id}`)).class.archived);
await p.getByRole("button", { name: "Archived" }).click();
await p.getByText("Spring Seminar").first().waitFor();
await p.locator("a", { hasText: "Spring Seminar" }).first().getByRole("button").last().click();
await p.getByText("Open class settings").click();
await p.getByRole("button", { name: "Bring the class back" }).click();
await p.getByText("Class is back").waitFor();
check("bring back from the popup", !(await T("GET", `/api/classes/${arch.id}`)).class.archived);
await p.keyboard.press("Escape");
await p.getByRole("button", { name: "Back to my classes" }).click();

// Delete from the popup on the Classes page.
const doomed = (await T("POST", "/api/classes", { name: "Old Elective" })).class;
await p.goto(`${B}/classes`);
await p.getByText("Old Elective").first().waitFor();
await p.locator("a", { hasText: "Old Elective" }).first().getByRole("button").last().click();
await p.getByText("Open class settings").click();
await p.getByRole("button", { name: "Delete this class" }).click();
await p.getByText("Delete this class?").waitFor();
const goBtn = p.getByRole("button", { name: "Delete for good" });
check("delete needs the name typed", await goBtn.isDisabled());
await p.screenshot({ path: `${SHOTS}/4-delete-confirm.png` });
await p.keyboard.press("Escape");
await p.getByText("Class settings").waitFor();
check("Escape on the confirmation goes back to settings", await p.getByText("Delete this class?").count() === 0);
await p.getByRole("button", { name: "Delete this class" }).click();
await p.locator("#del-class").fill("old elective");
await goBtn.click();
await p.getByText("Class deleted").waitFor();
await p.waitForTimeout(300);
check("deleted from the popup, popup closed", await p.getByRole("dialog").count() === 0);
check("class gone from the list", await p.getByText("Old Elective").count() === 0);
check("still on Classes", new URL(p.url()).pathname === "/classes");
const gone = await fetch(`${B}/api/classes/${doomed.id}`, { headers: { cookie } });
check("server agrees it's gone", gone.status === 404 || gone.status === 403, String(gone.status));

// Delete from the class page's own Customize popup lands on Classes.
const doomed2 = (await T("POST", "/api/classes", { name: "Summer Bridge" })).class;
await p.goto(`${B}/classes/${doomed2.id}`);
await p.getByRole("button", { name: "Customize" }).click();
await p.getByRole("button", { name: "Delete this class" }).click();
await p.locator("#del-class").fill("Summer Bridge");
await p.getByRole("button", { name: "Delete for good" }).click();
await p.waitForURL(`${B}/classes`);
await p.getByText("Class deleted").waitFor();
check("class page: delete from popup lands on Classes", new URL(p.url()).pathname === "/classes");
check("class page: class gone from list", await p.getByText("Summer Bridge").count() === 0);

await b.close();
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
