import { db, storage } from "../platform";
import { HttpError, now, uid } from "./session";
import { deleteInk, inkKey } from "./ink";

/**
 * Restorable deletes, for the superadmin console.
 *
 * Deleting moves rows out rather than flagging them: a snapshot of every row
 * the thing owns goes to storage, then the rows leave the live tables. So no
 * query anywhere needs to learn to skip deleted things, and restoring is
 * putting the same rows back with the same ids. Files in storage stay where
 * they are until the 30 days are up, then go with the snapshot.
 */

export const TRASH_DAYS = 30;

type Part = { table: string; where: string; params: unknown[] };
type Snapshot = { parts: { table: string; rows: Record<string, unknown>[] }[]; prefixes: string[]; studentWork?: string };

const snapshotKey = (id: string) => `trash/${id}.json`;

// Tables and columns come only from the code below, never from a request.
async function capture(parts: Part[]) {
  const out: Snapshot["parts"] = [];
  for (const p of parts) {
    const res = await db.prepare(`SELECT * FROM ${p.table} WHERE ${p.where}`).bind(...p.params).all<Record<string, unknown>>();
    out.push({ table: p.table, rows: res.results ?? [] });
  }
  return out;
}

async function remove(parts: Part[]) {
  // Children first, so a subquery that finds them still has its parent.
  for (const p of [...parts].reverse()) {
    await db.prepare(`DELETE FROM ${p.table} WHERE ${p.where}`).bind(...p.params).run();
  }
}

async function reinsert(parts: Snapshot["parts"]) {
  for (const { table, rows } of parts) {
    for (const row of rows) {
      const cols = Object.keys(row);
      if (!cols.length) continue;
      await db
        .prepare(`INSERT OR IGNORE INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
        .bind(...cols.map((c) => row[c]))
        .run();
    }
  }
}

/** Everything a notebook owns in the database, parents first. */
function notebookParts(id: string): Part[] {
  const inst = `SELECT id FROM instances WHERE notebook_id = ?`;
  return [
    { table: "notebooks", where: "id = ?", params: [id] },
    { table: "pages", where: "notebook_id = ?", params: [id] },
    { table: "fields", where: "notebook_id = ?", params: [id] },
    { table: "page_annotations", where: "notebook_id = ?", params: [id] },
    { table: "instances", where: "notebook_id = ?", params: [id] },
    { table: "layers", where: `instance_id IN (${inst})`, params: [id] },
    { table: "layer_chunks", where: `layer_id IN (SELECT id FROM layers WHERE instance_id IN (${inst}))`, params: [id] },
    { table: "field_values", where: `instance_id IN (${inst})`, params: [id] },
    { table: "assignments", where: "notebook_id = ?", params: [id] },
    { table: "submissions", where: "assignment_id IN (SELECT id FROM assignments WHERE notebook_id = ?)", params: [id] },
    // Marks overruling the answer key hang off the assignment and would go
    // with it by cascade, so they're captured to come back with it.
    { table: "answer_marks", where: "assignment_id IN (SELECT id FROM assignments WHERE notebook_id = ?)", params: [id] },
    { table: "notebook_shares", where: "notebook_id = ?", params: [id] },
  ];
}

/**
 * Who a user is, and what places them anywhere. Their work in class notebooks
 * stays where it is, unreachable without an enrollment or an account, and is
 * erased at the end of the 30 days; their own notebooks travel with them.
 */
function userParts(id: string): Part[] {
  return [
    { table: "users", where: "id = ?", params: [id] },
    { table: "credentials", where: "user_id = ?", params: [id] },
    { table: "enrollments", where: "user_id = ?", params: [id] },
    { table: "submissions", where: "student_id = ?", params: [id] },
    { table: "guardian_links", where: "guardian_id = ? OR student_id = ?", params: [id, id] },
    { table: "family_codes", where: "student_id = ?", params: [id] },
    { table: "user_tours", where: "user_id = ?", params: [id] },
    { table: "plan_seats", where: "user_id = ?", params: [id] },
    { table: "parent_asks", where: "user_id = ?", params: [id] },
    { table: "parent_links", where: "user_id = ?", params: [id] },
  ];
}

async function record(kind: string, targetId: string, label: string, orgId: string | null, actorId: string, snap: Snapshot, detail = "", classId: string | null = null) {
  const id = uid();
  await storage.put(snapshotKey(id), JSON.stringify(snap), { contentType: "application/json" });
  await db
    .prepare(
      `INSERT INTO trash (id, kind, target_id, label, org_id, deleted_by, deleted_at, purge_after, detail, class_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, kind, targetId, label, orgId, actorId, now(), new Date(Date.now() + TRASH_DAYS * 86_400_000).toISOString(), detail, classId)
    .run();
  return id;
}

/**
 * Move a notebook, with its students' work, assignments and grades, to the
 * trash. `detail` is a line for whoever looks at the trash later — a teacher
 * deleting from their class says what was in it, so the class's "Recently
 * deleted" list can say what restoring would bring back.
 */
export async function trashNotebook(notebookId: string, actorId: string, detail = "") {
  const nb = await db
    .prepare(`SELECT n.id, n.title, n.class_id, c.org_id FROM notebooks n LEFT JOIN classes c ON c.id = n.class_id WHERE n.id = ?`)
    .bind(notebookId)
    .first<{ id: string; title: string; class_id: string | null; org_id: string | null }>();
  if (!nb) throw new HttpError(404, "Notebook not found");
  const parts = notebookParts(nb.id);
  const snap: Snapshot = { parts: await capture(parts), prefixes: [`notebooks/${nb.id}/`] };
  const id = await record("notebook", nb.id, nb.title, nb.org_id, actorId, snap, detail, nb.class_id);
  await remove(parts);
  return id;
}

export async function trashUser(userId: string, actorId: string) {
  const u = await db.prepare(`SELECT id, name, email, org_id, is_superadmin FROM users WHERE id = ?`).bind(userId).first<any>();
  if (!u) throw new HttpError(404, "User not found");
  if (u.id === actorId) throw new HttpError(400, "You can't delete your own account from here.");
  if (u.is_superadmin) throw new HttpError(400, "Remove their superadmin access first.");
  const owns = await db.prepare(`SELECT COUNT(*) AS n FROM classes WHERE owner_id = ?`).bind(u.id).first<{ n: number }>();
  if (owns?.n) {
    throw new HttpError(400, `${u.name} owns ${owns.n} class${owns.n === 1 ? "" : "es"}. Delete those classes first, from inside each class — their students' work goes with them.`);
  }
  // Their own notebooks (personal ones, and their own notebooks in classes) go too.
  const own = await db
    .prepare(`SELECT id FROM notebooks WHERE owner_id = ? AND kind IN ('personal', 'student', 'template')`)
    .bind(u.id)
    .all<{ id: string }>();
  const parts = [...userParts(u.id), ...(own.results ?? []).flatMap((n) => notebookParts(n.id))];
  const snap: Snapshot = {
    parts: await capture(parts),
    prefixes: (own.results ?? []).map((n) => `notebooks/${n.id}/`),
    studentWork: u.id,
  };
  const id = await record("user", u.id, `${u.name} · ${u.email}`, u.org_id, actorId, snap);
  await remove(parts);
  await db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(u.id).run();
  return id;
}

export async function trashOrg(orgId: string, actorId: string) {
  const org = await db.prepare(`SELECT id, name FROM orgs WHERE id = ?`).bind(orgId).first<{ id: string; name: string }>();
  if (!org) throw new HttpError(404, "School not found");
  const users = await db.prepare(`SELECT COUNT(*) AS n FROM users WHERE org_id = ?`).bind(org.id).first<{ n: number }>();
  if (users?.n) throw new HttpError(400, `${org.name} still has ${users.n} account${users.n === 1 ? "" : "s"}. Move or delete them first.`);
  const parts: Part[] = [{ table: "orgs", where: "id = ?", params: [org.id] }];
  const snap: Snapshot = { parts: await capture(parts), prefixes: [] };
  const id = await record("school", org.id, org.name, org.id, actorId, snap);
  await remove(parts);
  return id;
}

export async function restore(trashId: string) {
  const t = await db.prepare(`SELECT * FROM trash WHERE id = ?`).bind(trashId).first<any>();
  if (!t) throw new HttpError(404, "Not found");
  if (t.restored_at) throw new HttpError(400, "That was already restored.");
  if (t.purged_at) throw new HttpError(410, "That has been erased for good.");
  const obj = await storage.get(snapshotKey(t.id));
  if (!obj) throw new HttpError(410, "The saved copy is gone.");
  const snap = JSON.parse(await obj.text()) as Snapshot;
  // An address that someone has signed up with since can't take its old account back.
  const userRow = snap.parts.find((p) => p.table === "users")?.rows[0] as { email?: string } | undefined;
  if (userRow?.email) {
    const taken = await db.prepare(`SELECT 1 AS yes FROM users WHERE email = ?`).bind(userRow.email).first();
    if (taken) throw new HttpError(409, `${userRow.email} has a new account now, so the old one can't come back. Delete the new one first if it should.`);
  }
  const orgRow = snap.parts.find((p) => p.table === "orgs")?.rows[0] as { primary_domain?: string } | undefined;
  if (orgRow?.primary_domain) {
    const taken = await db.prepare(`SELECT 1 AS yes FROM orgs WHERE lower(primary_domain) = lower(?)`).bind(orgRow.primary_domain).first();
    if (taken) throw new HttpError(409, `Another school uses ${orgRow.primary_domain} now.`);
  }
  await reinsert(snap.parts);
  await db.prepare(`UPDATE trash SET restored_at = ? WHERE id = ?`).bind(now(), t.id).run();
  await storage.deleteMany([snapshotKey(t.id)]);
}

/** What's left on the list once something is gone: that it existed, never whose it was. */
const erasedLabel = (kind: string) => `Erased ${kind === "user" ? "account" : kind}`;

/** What a person leaves outside their notebooks: saved pages and comments, mail to them, and their trail. */
async function erasePerson(t: { target_id: string; label: string }, snap: Snapshot) {
  const id = t.target_id;
  const saved = await storage.listAll(`library/${id}/`);
  await storage.deleteMany(saved.keys.map((o) => o.key));
  // The saved copy knows the address; if it's gone, the label ends with it.
  const row = snap.parts.find((p) => p.table === "users")?.rows[0] as { email?: string } | undefined;
  const email = row?.email ?? t.label.split(" · ").pop() ?? "";
  // Someone who signed up again with the same address is a new person here; their mail is theirs.
  const back = await db.prepare(`SELECT 1 AS yes FROM users WHERE email = ?`).bind(email).first();
  await db.batch([
    db.prepare(`DELETE FROM library_pages WHERE owner_id = ?`).bind(id),
    db.prepare(`DELETE FROM comment_bank WHERE owner_id = ?`).bind(id),
    db.prepare(`DELETE FROM activity WHERE student_id = ?`).bind(id),
    db.prepare(`DELETE FROM api_log WHERE user_id = ?`).bind(id),
    ...(back ? [] : ["mail_log", "mail_queue"].map((table) => db.prepare(`DELETE FROM ${table} WHERE address = ?`).bind(email))),
    ...(back ? [] : [db.prepare(`DELETE FROM auth_tokens WHERE email = ?`).bind(email)]),
  ]);
}

const DAY = 86_400_000;

/**
 * Records kept to run the service, each for as long as the privacy page says
 * and no longer. Keep the two in step.
 */
export async function purgeOldRecords() {
  const before = (days: number) => new Date(Date.now() - days * DAY).toISOString();
  const res = await db.batch([
    db.prepare(`DELETE FROM mail_queue WHERE status <> 'pending' AND created_at < ?`).bind(before(30)),
    db.prepare(`DELETE FROM mail_log WHERE created_at < ?`).bind(before(90)),
    db.prepare(`DELETE FROM api_log WHERE created_at < ?`).bind(before(90)),
    db.prepare(`DELETE FROM contact_requests WHERE created_at < ?`).bind(before(365)),
    // Erased before labels were cleared too.
    ...["user", "notebook", "school"].map((kind) =>
      db.prepare(`UPDATE trash SET label = ?, detail = '' WHERE kind = ? AND purged_at IS NOT NULL AND label <> ?`).bind(erasedLabel(kind), kind, erasedLabel(kind))),
  ]);
  return res.reduce((n, r) => n + (r.meta?.changes ?? 0), 0);
}

/** Erase what's been in the trash for 30 days. Run by the cron job; each item is idempotent. */
export async function purgeExpired(limit = 20) {
  const due = await db
    .prepare(`SELECT * FROM trash WHERE restored_at IS NULL AND purged_at IS NULL AND purge_after <= ? ORDER BY purge_after LIMIT ?`)
    .bind(now(), limit)
    .all<any>();
  for (const t of due.results ?? []) await eraseTrash(t);
  return (due.results ?? []).length;
}

/** Delete an account and everything in it now, with no 30 days to change anyone's mind: a child whose parent didn't agree. */
export async function eraseUserNow(userId: string, actorId: string) {
  const id = await trashUser(userId, actorId);
  await eraseTrash(await db.prepare(`SELECT * FROM trash WHERE id = ?`).bind(id).first<any>());
}

async function eraseTrash(t: any) {
  const obj = await storage.get(snapshotKey(t.id));
  const snap = obj ? (JSON.parse(await obj.text()) as Snapshot) : { parts: [], prefixes: [] };
  for (const prefix of snap.prefixes) {
    const objects = await storage.listAll(prefix);
    await storage.deleteMany(objects.keys.map((o) => o.key));
  }
  // A student's work in class notebooks, left in place while it could come back.
  if (snap.studentWork) {
    const insts = await db
      .prepare(`SELECT id, notebook_id FROM instances WHERE student_id = ?`)
      .bind(snap.studentWork)
      .all<{ id: string; notebook_id: string }>();
    for (const i of insts.results ?? []) {
      const layers = await db.prepare(`SELECT page_id, kind FROM layers WHERE instance_id = ?`).bind(i.id).all<{ page_id: string; kind: string }>();
      await deleteInk((layers.results ?? []).map((l) => inkKey(i.notebook_id, i.id, l.page_id, l.kind)));
      const uploads = await db.prepare(`SELECT asset_key FROM field_values WHERE instance_id = ? AND asset_key IS NOT NULL`).bind(i.id).all<{ asset_key: string }>();
      await storage.deleteMany((uploads.results ?? []).map((u) => u.asset_key));
      await db.batch([
        db.prepare(`DELETE FROM layer_chunks WHERE layer_id IN (SELECT id FROM layers WHERE instance_id = ?)`).bind(i.id),
        db.prepare(`DELETE FROM layers WHERE instance_id = ?`).bind(i.id),
        db.prepare(`DELETE FROM field_values WHERE instance_id = ?`).bind(i.id),
        db.prepare(`DELETE FROM instances WHERE id = ?`).bind(i.id),
      ]);
    }
  }
  if (t.kind === "user") await erasePerson(t, snap);
  await storage.deleteMany([snapshotKey(t.id)]);
  await db.prepare(`UPDATE trash SET purged_at = ?, label = ?, detail = '' WHERE id = ?`).bind(now(), erasedLabel(t.kind), t.id).run();
}
