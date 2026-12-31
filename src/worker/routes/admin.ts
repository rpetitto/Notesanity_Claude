import { forgetUnanswered, thankParents } from "../lib/parents";
/**
 * Superadmin: the whole system, in one place.
 *
 * Two rules shape what's here.
 *
 * Reads are wide. A superadmin can see every user, notebook, assignment and
 * grade, because the point of the role is answering "what is actually going on"
 * without a database console.
 *
 * Writes are narrow, and deliberately so. Editing a title or a grade is
 * reversible and obviously scoped. Deleting isn't a cell edit: it's a row
 * action that asks for the name to be typed back, and it goes to Recently
 * deleted — restorable for 30 days, then erased — rather than straight out.
 */

import { app, db } from "../platform";
import {
  HttpError, handler, now, param, requireUser, uid, findUserInOrg,
  IMPERSONATE_MINUTES, setImpersonateCookie, clearImpersonateCookie, activeImpersonation,
} from "../lib/session";
import { SUPERADMIN_EMAILS } from "../schema";
import { page } from "../lib/paging";
import { guideMasterId } from "./templates";
import { PLANS, type PlanKey } from "../../shared/plans.mjs";
import { PUBLIC_MAIL_DOMAINS, checkSchoolDomains } from "../lib/session";
import { assignSubdomain, subdomainProblem } from "../lib/subdomain";
import { TRASH_DAYS, purgeExpired, purgeOldRecords, restore, trashNotebook, trashOrg, trashUser } from "../lib/trash";

export async function requireSuperadmin(c: any) {
  const user = await requireUser(c);
  // The seed list is authoritative, so a superadmin still works if the column
  // was somehow missed — the migration and this check can't disagree.
  if (!user.is_superadmin && !SUPERADMIN_EMAILS.includes(user.email)) {
    throw new HttpError(403, "Superadmin access required");
  }
  return user;
}

/** Fields a superadmin may change, per table. Anything not listed is read-only. */
const EDITABLE: Record<string, { table: string; columns: string[] }> = {
  orgs: { table: "orgs", columns: ["name", "primary_domain", "teacher_domains", "student_domains", "subdomain", "subdomain_home"] },
  users: { table: "users", columns: ["name", "role", "is_admin", "is_superadmin"] },
  notebooks: { table: "notebooks", columns: ["title", "status"] },
  assignments: { table: "assignments", columns: ["title", "due_at", "status", "points_max"] },
  submissions: { table: "submissions", columns: ["grade_points", "grade_letter", "feedback", "status"] },
};

app.get("/api/admin/overview", handler(async (c) => {
  await requireSuperadmin(c);
  const one = async (sql: string) => (await db.prepare(sql).first<{ n: number }>())?.n ?? 0;
  return c.json({
    users: await one(`SELECT COUNT(*) AS n FROM users`),
    teachers: await one(`SELECT COUNT(*) AS n FROM users WHERE role = 'teacher'`),
    students: await one(`SELECT COUNT(*) AS n FROM users WHERE role = 'student'`),
    classes: await one(`SELECT COUNT(*) AS n FROM classes`),
    notebooks: await one(`SELECT COUNT(*) AS n FROM notebooks`),
    assignments: await one(`SELECT COUNT(*) AS n FROM assignments`),
    submissions: await one(`SELECT COUNT(*) AS n FROM submissions`),
    errorsToday: await one(
      `SELECT COUNT(*) AS n FROM api_log WHERE created_at > datetime('now', '-1 day')`,
    ),
  });
}));

/**
 * The schools on the platform.
 *
 * `primary_domain` is what a new sign-in resolves against. Changing it strands
 * nobody — an existing account is found by its email, not its domain — it only
 * changes where the next new address on that domain lands.
 */
app.get("/api/admin/orgs", handler(async (c) => {
  await requireSuperadmin(c);
  return page(c, {
    select: `o.id, o.name, o.primary_domain, o.subdomain, o.subdomain_home, o.teacher_domains, o.student_domains, o.created_at,
             (SELECT COUNT(*) FROM users u WHERE u.org_id = o.id) AS users,
             (SELECT COUNT(*) FROM classes c2 WHERE c2.org_id = o.id) AS classes,
             (SELECT s.plan FROM subscriptions s
               WHERE s.org_id = o.id AND s.plan IN ('school', 'department')
                 AND s.status IN ('active', 'trialing', 'past_due')
                 AND (s.expires_at IS NULL OR s.expires_at > ?)
               ORDER BY CASE s.plan WHEN 'school' THEN 0 ELSE 1 END LIMIT 1) AS plan`,
    selectParams: [now()],
    from: `orgs o`,
    searchable: ["o.name", "o.primary_domain", "o.subdomain"],
    order: `o.created_at DESC`,
  });
}));

/**
 * Switch a school's plan on by hand — the whole of the invoice/PO path.
 *
 * An endpoint rather than a grid edit because it writes an audit trail: who
 * comped it, why, and until when. A comped row entitles exactly as a paid one
 * does; `plan: "free"` ends whatever comp is running.
 */
app.post("/api/admin/orgs/:id/plan", handler(async (c) => {
  const actor = await requireSuperadmin(c);
  const orgId = param(c, "id");
  const body = await c.req.json<{ plan?: string; reason?: string; expiresAt?: string; seatEmail?: string }>();
  const plan = String(body.plan ?? "") as PlanKey;
  if (!(plan in PLANS)) throw new HttpError(400, "Unknown plan");
  const reason = (body.reason ?? "").trim();
  if (!reason) throw new HttpError(400, "Say why — it goes on the record.");
  const org = await db.prepare(`SELECT id FROM orgs WHERE id = ?`).bind(orgId).first();
  if (!org) throw new HttpError(404, "School not found");

  const ts = now();
  // One comp at a time per school: the new one replaces whatever was running.
  await db
    .prepare(
      `UPDATE subscriptions SET status = 'canceled', ended_at = ?, updated_at = ?
        WHERE org_id = ? AND provider = 'comp' AND status = 'active'`,
    )
    .bind(ts, ts, orgId)
    .run();
  if (plan === "free") return c.json({ ok: true, plan });

  const expiresAt = body.expiresAt ? new Date(body.expiresAt).toISOString() : null;
  const id = uid();
  await db
    .prepare(
      `INSERT INTO subscriptions
         (id, org_id, plan, status, provider, seat_count, comped_by, comped_reason, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, 'active', 'comp', ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, orgId, plan, PLANS[plan].seats, actor.id, reason, expiresAt, ts, ts)
    .run();

  // A comped Pro is one person's; the address says whose.
  if (plan === "pro") {
    const email = (body.seatEmail ?? "").trim().toLowerCase();
    if (!email) throw new HttpError(400, "A Pro comp needs the teacher's email");
    const holder = await findUserInOrg(email, orgId);
    if (!holder) throw new HttpError(404, "No account with that email at this school");
    await db
      .prepare(
        `INSERT OR IGNORE INTO plan_seats (id, subscription_id, org_id, user_id, granted_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(uid(), id, orgId, holder.id, actor.id, ts)
      .run();
  }
  return c.json({ ok: true, plan, id, seats: PLANS[plan].seats });
}));

app.post("/api/admin/orgs", handler(async (c) => {
  await requireSuperadmin(c);
  const b = await c.req.json<{
    name?: string; primaryDomain?: string; teacherDomains?: string; studentDomains?: string;
  }>();
  const name = (b.name ?? "").trim();
  const domain = (b.primaryDomain ?? "").trim().toLowerCase().replace(/^@/, "");
  if (!name) throw new HttpError(400, "Give the school a name");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw new HttpError(400, "That doesn't look like an email domain");

  if (PUBLIC_MAIL_DOMAINS.has(domain)) throw new HttpError(400, `${domain} is a personal-mail domain; it can't belong to a school.`);
  const clash = await db
    .prepare(
      `SELECT name FROM orgs WHERE lower(primary_domain) = ?
          OR ',' || lower(replace(teacher_domains, ' ', '')) || ',' LIKE ?
          OR ',' || lower(replace(student_domains, ' ', '')) || ',' LIKE ? LIMIT 1`,
    )
    .bind(domain, `%,${domain},%`, `%,${domain},%`)
    .first<{ name: string }>();
  if (clash) throw new HttpError(409, `${domain} already belongs to ${clash.name}`);

  const id = uid();
  const draft = { id, primary_domain: domain };
  const teacherDomains = await checkSchoolDomains(b.teacherDomains ?? "", draft, { anyDomain: true });
  const studentDomains = await checkSchoolDomains(b.studentDomains ?? "", draft, { anyDomain: true });
  await db
    .prepare(
      `INSERT INTO orgs (id, name, primary_domain, teacher_domains, student_domains, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, name, domain, teacherDomains, studentDomains, now())
    .run();
  // Its own address comes with it — woodward.edu gets woodward.notesanity.com.
  const subdomain = await assignSubdomain(id);
  return c.json({ id, subdomain });
}));

app.get("/api/admin/users", handler(async (c) => {
  await requireSuperadmin(c);
  return page(c, {
    select: `u.id, u.email, u.name, u.role, u.is_admin, u.is_superadmin, u.blocked_at, u.created_at, u.last_seen_at,
             u.org_id, o.name AS org_name,
             (SELECT COUNT(*) FROM enrollments e WHERE e.user_id = u.id) AS classes`,
    from: `users u LEFT JOIN orgs o ON o.id = u.org_id`,
    searchable: ["u.email", "u.name", "u.role", "o.name"],
    order: `u.created_at DESC`,
  });
}));

app.get("/api/admin/notebooks", handler(async (c) => {
  await requireSuperadmin(c);
  return page(c, {
    select: `n.id, n.title, n.status, n.archived, n.page_count, n.created_at, n.updated_at,
             c.name AS class_name, u.email AS owner_email,
             (SELECT COUNT(*) FROM assignments a WHERE a.notebook_id = n.id) AS assignments`,
    from: `notebooks n
           LEFT JOIN classes c ON c.id = n.class_id
           LEFT JOIN users u ON u.id = n.owner_id`,
    searchable: ["n.title", "c.name", "u.email"],
    order: `n.updated_at DESC`,
  });
}));

app.get("/api/admin/assignments", handler(async (c) => {
  await requireSuperadmin(c);
  return page(c, {
    select: `a.id, a.title, a.status, a.due_at, a.grading, a.points_max, a.created_at,
             c.name AS class_name, n.title AS notebook_title,
             (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id) AS submissions,
             (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.graded_at IS NOT NULL) AS graded`,
    from: `assignments a
           LEFT JOIN classes c ON c.id = a.class_id
           LEFT JOIN notebooks n ON n.id = a.notebook_id`,
    searchable: ["a.title", "c.name", "n.title"],
    order: `a.created_at DESC`,
  });
}));

app.get("/api/admin/grades", handler(async (c) => {
  await requireSuperadmin(c);
  return page(c, {
    select: `s.id, u.email AS student_email, a.title AS assignment, c.name AS class_name,
             s.status, s.grade_points, s.grade_letter, s.grade_complete, s.feedback,
             a.points_max, s.submitted_at, s.returned_at, s.graded_at`,
    from: `submissions s
           LEFT JOIN users u ON u.id = s.student_id
           LEFT JOIN assignments a ON a.id = s.assignment_id
           LEFT JOIN classes c ON c.id = a.class_id`,
    searchable: ["u.email", "a.title", "c.name", "s.status"],
    order: `COALESCE(s.graded_at, s.submitted_at, s.id) DESC`,
  });
}));

app.get("/api/admin/logs", handler(async (c) => {
  await requireSuperadmin(c);
  const orgId = new URL(c.req.url).searchParams.get("org_id");
  return page(c, {
    select: `l.id, l.method, l.path, l.status, l.duration_ms, l.message, l.created_at,
             u.email AS user_email, o.name AS org_name`,
    from: `api_log l LEFT JOIN users u ON u.id = l.user_id LEFT JOIN orgs o ON o.id = l.org_id`,
    searchable: ["l.path", "l.message", "u.email"],
    order: `l.created_at DESC`,
    scope: orgId ? { condition: `l.org_id = ?`, params: [orgId] } : undefined,
  });
}));

/**
 * Row-count usage for one school — the "what's actually going on at school X"
 * question a support conversation needs answered fast. R2 storage isn't
 * included: keys are namespaced by class, not by org, so an accurate byte
 * count means joining class -> org first or walking prefixes — worth doing
 * if this becomes a frequent ask, not before.
 */
app.get("/api/admin/orgs/:id/usage", handler(async (c) => {
  await requireSuperadmin(c);
  const orgId = param(c, "id");
  const one = async (sql: string, ...params: unknown[]) =>
    (await db.prepare(sql).bind(...params).first<{ n: number }>())?.n ?? 0;
  return c.json({
    users: await one(`SELECT COUNT(*) AS n FROM users WHERE org_id = ?`, orgId),
    classes: await one(`SELECT COUNT(*) AS n FROM classes WHERE org_id = ?`, orgId),
    notebooks: await one(
      `SELECT COUNT(*) AS n FROM notebooks n2
        LEFT JOIN classes cl ON cl.id = n2.class_id
        LEFT JOIN users owner ON owner.id = n2.owner_id
        WHERE COALESCE(cl.org_id, owner.org_id) = ?`,
      orgId,
    ),
    submissions: await one(
      `SELECT COUNT(*) AS n FROM submissions s
        JOIN assignments a ON a.id = s.assignment_id
        JOIN classes cl ON cl.id = a.class_id
        WHERE cl.org_id = ?`,
      orgId,
    ),
  });
}));

/**
 * Impersonation log — the audit trail for the feature below. Read-only, and
 * deliberately not in EDITABLE: nobody, including a superadmin, edits their
 * own audit history through a spreadsheet cell.
 */
app.get("/api/admin/impersonations", handler(async (c) => {
  await requireSuperadmin(c);
  return page(c, {
    select: `i.id, i.reason, i.started_at, i.expires_at, i.ended_at,
             sa.email AS superadmin_email, tu.email AS target_email, tu.name AS target_name`,
    from: `impersonation_sessions i
           LEFT JOIN users sa ON sa.id = i.superadmin_id
           LEFT JOIN users tu ON tu.id = i.target_user_id`,
    searchable: ["sa.email", "tu.email", "tu.name", "i.reason"],
    order: `i.started_at DESC`,
  });
}));

/**
 * Start viewing as another user — for support, when the fastest way to
 * understand what someone's seeing is to see it. Read-only: the write guard
 * in lib/session.ts's handler() refuses every mutating request while a
 * session is active, this endpoint's own row is the audit trail, and the
 * session expires on its own in 30 minutes even if nobody ends it early.
 */
app.post("/api/admin/impersonate", handler(async (c) => {
  const actor = await requireSuperadmin(c);
  const body = await c.req.json<{ targetUserId?: string; reason?: string }>();
  const targetUserId = (body.targetUserId ?? "").trim();
  const reason = (body.reason ?? "").trim();
  if (!reason) throw new HttpError(400, "Say why — it goes on the record.");
  if (!targetUserId) throw new HttpError(400, "Choose who to view as");
  if (targetUserId === actor.id) throw new HttpError(400, "You're already signed in as yourself");

  const target = await db.prepare(`SELECT id, name, email, is_superadmin FROM users WHERE id = ?`).bind(targetUserId).first<any>();
  if (!target) throw new HttpError(404, "User not found");
  if (target.is_superadmin) throw new HttpError(400, "Another platform owner's account can't be viewed as.");

  const id = uid();
  const expiresAt = new Date(Date.now() + IMPERSONATE_MINUTES * 60_000).toISOString();
  await db
    .prepare(
      `INSERT INTO impersonation_sessions (id, superadmin_id, target_user_id, reason, started_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, actor.id, targetUserId, reason, now(), expiresAt)
    .run();
  setImpersonateCookie(c, id);
  return c.json({ ok: true, targetName: target.name, targetEmail: target.email, expiresAt });
}));

/** End an impersonation session early. Allowlisted in the write guard, so this works even mid-session. */
app.post("/api/admin/impersonate/end", handler(async (c) => {
  const active = await activeImpersonation(c);
  if (active) {
    await db.prepare(`UPDATE impersonation_sessions SET ended_at = ? WHERE id = ?`).bind(now(), active.id).run();
  }
  clearImpersonateCookie(c);
  return c.json({ ok: true });
}));

/**
 * Change one cell.
 *
 * The table and column are checked against the allowlist above rather than
 * interpolated from the request, so a crafted body can't reach a column — or a
 * table — that was never meant to be editable.
 */
app.patch("/api/admin/:kind/:id", handler(async (c) => {
  const actor = await requireSuperadmin(c);
  const kind = param(c, "kind");
  const id = param(c, "id");
  const spec = EDITABLE[kind];
  if (!spec) throw new HttpError(400, "That table isn't editable");

  const body = await c.req.json<{ column: string; value: unknown }>();
  if (!spec.columns.includes(body.column)) throw new HttpError(400, `Column "${body.column}" isn't editable`);

  // Nobody can strip their own superadmin: it's the one change that can leave
  // the system with no one able to undo it.
  if (kind === "users" && body.column === "is_superadmin" && id === actor.id && !body.value) {
    throw new HttpError(400, "You can't remove your own superadmin access.");
  }

  let value =
    body.value === null || body.value === undefined
      ? null
      : typeof body.value === "boolean"
        ? (body.value ? 1 : 0)
        : body.value as string | number;

  // A school's primary domain decides where every new address on it lands, so
  // it has to be a real domain, nobody else's, and never a personal-mail one.
  if (kind === "orgs" && body.column === "primary_domain") {
    const domain = String(value ?? "").trim().toLowerCase().replace(/^@/, "");
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) throw new HttpError(400, "That isn't a domain — something like school.edu.");
    if (PUBLIC_MAIL_DOMAINS.has(domain)) throw new HttpError(400, `${domain} is a personal-mail domain; it can't belong to a school.`);
    const taken = await db.prepare(`SELECT id FROM orgs WHERE lower(primary_domain) = ? AND id <> ?`).bind(domain, id).first();
    if (taken) throw new HttpError(409, `Another school already uses ${domain}.`);
    value = domain;
  }

  // A school's address: a usable name nobody else has, or empty for none.
  if (kind === "orgs" && body.column === "subdomain") {
    const slug = String(value ?? "").trim().toLowerCase();
    if (slug) {
      const problem = subdomainProblem(slug);
      if (problem) throw new HttpError(400, problem);
      const taken = await db.prepare(`SELECT name FROM orgs WHERE subdomain = ? AND id <> ?`).bind(slug, id).first<{ name: string }>();
      if (taken) throw new HttpError(409, `${taken.name} already uses ${slug}.`);
    }
    value = slug;
  }
  if (kind === "orgs" && body.column === "subdomain_home") value = value ? 1 : 0;

  // The lists decide where sign-ups land too: real domains, nobody else's.
  if (kind === "orgs" && (body.column === "teacher_domains" || body.column === "student_domains")) {
    const org = await db.prepare(`SELECT * FROM orgs WHERE id = ?`).bind(id).first<any>();
    if (!org) throw new HttpError(404, "School not found");
    value = await checkSchoolDomains(String(value ?? ""), org, { anyDomain: true });
  }
  if (kind === "users" && body.column === "role" && !["teacher", "student", "pending", "guardian"].includes(String(value))) {
    throw new HttpError(400, "Role is teacher, student, pending or guardian.");
  }

  await db
    .prepare(`UPDATE ${spec.table} SET ${body.column} = ? WHERE id = ?`)
    .bind(value, id)
    .run();

  if (kind === "orgs" && body.column === "primary_domain") await assignSubdomain(id);

  if (spec.table === "notebooks" || spec.table === "assignments") {
    await db.prepare(`UPDATE ${spec.table} SET updated_at = ? WHERE id = ?`).bind(now(), id).run();
  }
  return c.json({ ok: true });
}));


// ------------------------------------------------------------ row actions

/** Move someone to another school — for an account that landed in the wrong one. */
app.post("/api/admin/users/:id/move", handler(async (c) => {
  await requireSuperadmin(c);
  const id = param(c, "id");
  const { orgId } = await c.req.json<{ orgId?: string }>();
  const [user, org] = await Promise.all([
    db.prepare(`SELECT id, name FROM users WHERE id = ?`).bind(id).first<{ id: string; name: string }>(),
    db.prepare(`SELECT id, name FROM orgs WHERE id = ?`).bind(orgId ?? "").first<{ id: string; name: string }>(),
  ]);
  if (!user) throw new HttpError(404, "User not found");
  if (!org) throw new HttpError(404, "School not found");
  // Classes belong to a school; someone still in one would straddle two.
  const ties = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM classes WHERE owner_id = ?) AS owns,
              (SELECT COUNT(*) FROM enrollments WHERE user_id = ? AND status = 'active') AS enrolled,
              (SELECT COUNT(*) FROM guardian_links WHERE guardian_id = ? OR student_id = ?) AS families`,
    )
    .bind(id, id, id, id)
    .first<{ owns: number; enrolled: number; families: number }>();
  if (ties?.owns || ties?.enrolled) {
    throw new HttpError(400, `${user.name} is in ${(ties.owns ?? 0) + (ties.enrolled ?? 0)} class${(ties.owns ?? 0) + (ties.enrolled ?? 0) === 1 ? "" : "es"} at their current school. Remove them from those first.`);
  }
  await db.prepare(`UPDATE users SET org_id = ?, is_admin = 0 WHERE id = ?`).bind(org.id, id).run();
  return c.json({ ok: true, familiesKept: ties?.families ?? 0 });
}));

/** Archive or bring back a notebook, as its teacher could. */
app.post("/api/admin/notebooks/:id/archive", handler(async (c) => {
  await requireSuperadmin(c);
  const { archived } = await c.req.json<{ archived?: boolean }>();
  await db.prepare(`UPDATE notebooks SET archived = ?, updated_at = ? WHERE id = ?`).bind(archived ? 1 : 0, now(), param(c, "id")).run();
  return c.json({ ok: true });
}));

/** Delete to Recently deleted. Kind is checked against a fixed list. */
app.delete("/api/admin/:kind/:id", handler(async (c) => {
  const actor = await requireSuperadmin(c);
  const kind = param(c, "kind");
  const id = param(c, "id");
  const trashId =
    kind === "users" ? await trashUser(id, actor.id)
    : kind === "notebooks" ? await trashNotebook(id, actor.id)
    : kind === "orgs" ? await trashOrg(id, actor.id)
    : null;
  if (!trashId) throw new HttpError(400, "That can't be deleted from here");
  return c.json({ ok: true, trashId, restorableDays: TRASH_DAYS });
}));

/** What's been deleted, newest first, with what can still be restored. */
app.get("/api/admin/trash", handler(async (c) => {
  await requireSuperadmin(c);
  const rows = await db
    .prepare(
      `SELECT t.id, t.kind, t.label, t.deleted_at, t.purge_after, t.restored_at, t.purged_at,
              u.name AS deleted_by_name, o.name AS org_name
         FROM trash t LEFT JOIN users u ON u.id = t.deleted_by LEFT JOIN orgs o ON o.id = t.org_id
        ORDER BY t.deleted_at DESC LIMIT 200`,
    )
    .all();
  return c.json({ items: rows.results ?? [] });
}));

/** Erase whatever has passed its 30 days now, rather than waiting for the hourly run. */
app.post("/api/admin/trash/purge-due", handler(async (c) => {
  await requireSuperadmin(c);
  const purged = await purgeExpired(100);
  return c.json({ purged, records: await purgeOldRecords(), thanked: await thankParents(), unanswered: await forgetUnanswered() });
}));

app.post("/api/admin/trash/:id/restore", handler(async (c) => {
  await requireSuperadmin(c);
  await restore(param(c, "id"));
  return c.json({ ok: true });
}));

/**
 * Which template is the getting-started guide every teacher gets a copy of.
 * Only a superadmin's own template can be appointed, so the master is never
 * someone else's notebook that they might change or delete.
 */
app.get("/api/admin/guide", handler(async (c) => {
  await requireSuperadmin(c);
  const id = await guideMasterId();
  const nb = id ? await db.prepare(`SELECT id, title FROM notebooks WHERE id = ?`).bind(id).first<{ id: string; title: string }>() : null;
  const given = await db.prepare(`SELECT COUNT(*) AS n FROM users WHERE guide_given_at IS NOT NULL`).first<{ n: number }>();
  return c.json({ guide: nb, copiesGiven: given?.n ?? 0 });
}));

app.put("/api/admin/guide", handler(async (c) => {
  const user = await requireSuperadmin(c);
  const { notebookId } = await c.req.json<{ notebookId?: string | null }>();
  if (!notebookId) {
    await db.prepare(`DELETE FROM app_settings WHERE key = 'guide_notebook_id'`).run();
    return c.json({ ok: true, guide: null });
  }
  const nb = await db
    .prepare(`SELECT id, title FROM notebooks WHERE id = ? AND kind = 'template' AND owner_id = ? AND archived = 0`)
    .bind(notebookId, user.id)
    .first<{ id: string; title: string }>();
  if (!nb) throw new HttpError(400, "Choose one of your own templates to be the guide.");
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ('guide_notebook_id', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(nb.id, now())
    .run();
  return c.json({ ok: true, guide: nb });
}));
