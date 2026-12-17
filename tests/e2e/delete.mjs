// Deleting a class notebook: a draft goes at once; one students have used needs
// a confirmation, only its owner, the class owner or an admin may do it, and it
// goes to the trash, from which it comes back whole.
//   npx wrangler dev --port 8799 --persist-to <fresh dir> --var AUTH_DEV_LINKS:1
//   node tests/e2e/delete.mjs http://localhost:8799 tests/e2e/fixtures/two-pages.pdf <screenshot dir>
import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";

const [B, PDF, SHOTS = "/tmp/delete-shots"] = process.argv.slice(2);
mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? ` — ${d}` : ""}`); };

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
      const fr = await fetch(j.devLink, { redirect: "manual", headers: { cookie } });
      const sc2 = fr.headers.get("set-cookie");
      if (sc2) cookie = sc2.split(";")[0];
    }
    return j;
  };
  call.cookie = () => cookie;
  call.status = async (m, p, body) => (await fetch(B + p, { method: m, headers: { "content-type": "application/json", cookie }, body: body ? JSON.stringify(body) : undefined })).status;
  return call;
}

const PW = "correct-horse-battery";
const T = session();
await T("POST", "/api/auth/password/register", { email: "lee@example.edu", password: PW, name: "Ms. Lee", door: "teacher" });
await T("PATCH", "/api/org", { teacherDomains: "example.edu", studentDomains: "students.example.edu" });
const cls = (await T("POST", "/api/classes", { name: "Period 1" })).class;
const code = (await T("GET", `/api/classes/${cls.id}`)).class.joinCode;

const C = session(); // a co-teacher
await C("POST", "/api/auth/password/register", { email: "pat@example.edu", password: PW, name: "Mr. Pat", door: "teacher" });
await T("POST", `/api/classes/${cls.id}/teachers`, { emails: ["pat@example.edu"] });

const S = session();
await S("POST", "/api/auth/password/register", { email: "ann@students.example.edu", password: PW, name: "Ann Avery", door: "student" });
await S("POST", "/api/classes/join", { code });
const ann = (await S("GET", "/api/me")).user.id;

async function notebook(title, publish = true) {
  const f = new FormData();
  f.append("file", new Blob([readFileSync(PDF)], { type: "application/pdf" }), "w.pdf");
  f.append("title", title);
  const id = (await T("POST", `/api/classes/${cls.id}/notebooks`, f, true)).notebook.id;
  await T("POST", `/api/notebooks/${id}/pages`, { pages: [{ sourceIndex: 0, width: 612, height: 792 }] });
  if (publish) await T("POST", `/api/notebooks/${id}/publish`, {});
  return id;
}

// A draft nobody has seen.
{
  const draft = await notebook("Draft", false);
  const impact = await T("GET", `/api/notebooks/${draft}/delete-impact`);
  check("a draft has nothing to lose", !impact.published && impact.students === 0 && impact.assignments === 0, JSON.stringify(impact));
  await T("DELETE", `/api/notebooks/${draft}`);
  check("…and deletes straight away", (await T.status("GET", `/api/notebooks/${draft}`)) === 404);
}

// A notebook the class has used: work, an assignment, a grade, a mark, a share link.
const used = await notebook("Fractions");
const page = (await T("GET", `/api/notebooks/${used}`)).pages[0].id;
const field = (await T("POST", `/api/notebooks/${used}/fields`, { pageId: page, type: "text", x: 80, y: 100, w: 160, h: 28 })).field.id;
await T("PATCH", `/api/notebooks/${used}/fields/${field}`, { answerKey: { accept: ["4"] } });
await S("PUT", `/api/notebooks/${used}/values`, { values: [{ fieldId: field, value: "four-ish" }] });
const asg = (await T("POST", `/api/classes/${cls.id}/assignments`, { title: "Quiz", notebookId: used, pageIds: [page], status: "active", grading: "points", pointsMax: 10 })).assignment.id;
await T("POST", `/api/assignments/${asg}/marks`, { studentId: ann, fieldId: field, correct: true });
await T("POST", `/api/assignments/${asg}/grade`, { studentId: ann, points: 9 });
const share = (await T("POST", `/api/notebooks/${used}/share`, {})).share.token;

{
  const impact = await T("GET", `/api/notebooks/${used}/delete-impact`);
  check("the confirmation knows what goes: one student's work, one assignment, one grade", impact.published && impact.students === 1 && impact.assignments === 1 && impact.grades === 1, JSON.stringify(impact));
  check("a student can't delete it", (await S.status("DELETE", `/api/notebooks/${used}?confirm=work`)) === 403);
  check("a co-teacher can't take everyone's work with it", (await C.status("DELETE", `/api/notebooks/${used}?confirm=work`)) === 403);
  check("the owner can't either without confirming", (await T.status("DELETE", `/api/notebooks/${used}`)) === 409);
}

let trashId;
{
  const r = await T("DELETE", `/api/notebooks/${used}?confirm=work`);
  trashId = r.trashId;
  check("confirmed, the owner deletes it — into the trash, restorable", !!trashId && r.restorableDays === 30, JSON.stringify(r));
  check("it's gone for the student", (await S.status("GET", `/api/notebooks/${used}`)) === 404 && (await S.status("GET", `/api/assignments/${asg}`)) === 404);
  const gb = await T("GET", `/api/classes/${cls.id}/gradebook`);
  check("and from the gradebook", !JSON.stringify(gb).includes(asg));
  check("its share link stops working", (await fetch(`${B}/api/shares/${share}`)).status === 404);
}

// Back from the trash, whole.
{
  const A = session();
  await A("POST", "/api/auth/password/register", { email: "r.petitto@gmail.com", password: PW, name: "Robert", door: "teacher" });
  await A("POST", "/api/auth/password/login", { email: "r.petitto@gmail.com", password: PW });
  await A("POST", `/api/admin/trash/${trashId}/restore`, {});
  const work = await S("GET", `/api/notebooks/${used}/work`);
  check("restored: the student's answer is back", work.values.some((v) => v.value === "four-ish"));
  const sheet = await T("GET", `/api/assignments/${asg}/check`);
  const mine = sheet.students.find((s) => s.student.id === ann);
  check("so are the assignment, the grade and the mark over the key", mine?.answers[field]?.mark === true && mine.grade.points === 9, JSON.stringify(mine?.grade));
  check("and the share link works again", (await fetch(`${B}/api/shares/${share}`)).ok);
}

// In the browser.
for (const tour of ["teacher.home", "teacher.class", "teacher.notebook"]) await T("POST", "/api/me/tours", { tour, status: "dismissed" });
const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
{ const [n, v] = T.cookie().split("="); await ctx.addCookies([{ name: n, value: v, url: B }]); }
const p = await ctx.newPage();
p.setDefaultTimeout(10000);
const errors = [];
p.on("pageerror", (e) => { errors.push(e.message); console.log("pageerror:", e.message); });
await p.goto(`${B}/notebooks/${used}/edit`);
await p.locator('[data-tour="nb-more"] button').first().click();
const menu = p.getByRole("menu");
check("the menu offers Delete on a published notebook", await menu.getByRole("menuitem", { name: "Delete notebook" }).isEnabled());
check("…and says what Archive does", await menu.getByRole("menuitem", { name: "Archive (hide from students)" }).count() === 1);
await menu.getByRole("menuitem", { name: "Delete notebook" }).click();
const dialog = p.getByRole("dialog");
await dialog.locator("[data-testid=delete-used]").waitFor();
const text = await dialog.innerText();
check("the dialog says how much goes", /1 student's work in it/.test(text) && /1 assignment built on it, with 1 grade/.test(text), text.replace(/\n/g, " ").slice(0, 200));
const del = dialog.getByRole("button", { name: "Delete notebook" });
check("Delete waits for the tick", await del.isDisabled());
check("archiving is offered as the way out", await dialog.getByRole("button", { name: "archive it instead" }).count() === 1);
await p.screenshot({ path: `${SHOTS}/delete-dialog.png` });
await dialog.getByRole("checkbox").check();
await del.click();
await p.waitForURL(new RegExp(`/classes/${cls.id}`));
check("deleting lands back on the class", true);
check("and the notebook is gone", (await T.status("GET", `/api/notebooks/${used}`)) === 404);

check("no page errors", errors.length === 0, errors.join(" | "));
await b.close();
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
