import { app, db } from "../platform";
import {
  handler, now, uid, SQL_UUID, requireUser, requireClassTeacher, requireClassMember, HttpError, param, isUnder13 } from "../lib/session";
import { gradeContribution } from "../../shared/grades.mjs";
import { KEYABLE, checkAnswer, letterFor } from "../../shared/answers.mjs";
import { logActivity } from "../lib/activity";
import { HAS_INK_BYTES, inkKey, parseShape, readInkMany } from "../lib/ink";

async function loadAssignment(c: any, assignmentId: string) {
  const a = await db.prepare(`SELECT * FROM assignments WHERE id = ?`).bind(assignmentId).first<any>();
  if (!a) throw new HttpError(404, "Assignment not found");
  const { user, isTeacher } = await requireClassMember(c, a.class_id);
  // To a student, an assignment exists once it's live: active, past its
  // release time, on a published notebook. Before then its id opens nothing —
  // the same rule the class's assignment list already follows.
  if (!isTeacher) {
    const released = !a.release_at || new Date(String(a.release_at).includes("T") ? a.release_at : `${a.release_at.replace(" ", "T")}Z`).getTime() <= Date.now();
    const nb = await db.prepare(`SELECT status FROM notebooks WHERE id = ?`).bind(a.notebook_id).first<{ status: string }>();
    if (a.status !== "active" || !released || nb?.status !== "published") throw new HttpError(404, "Assignment not found");
  }
  return { a, user, isTeacher };
}

/**
 * Has this student done anything on these pages, and when last?
 *
 * Deliberately not a fraction. Counting "completion" meant deciding what
 * counts as done, and any answer to that was wrong for somebody: a page of
 * free annotation over a PDF has nothing to tally, a page of questions can be
 * filled with a single character each, and reference pages have nothing to do
 * at all. What a teacher actually needs to know is who has started and who
 * went quiet, so that is what this reports.
 *
 * Ink and typed answers count equally — annotating a diagram is work in the
 * same way that filling a box is.
 */
/**
 * The same signal for every student in a notebook at once, keyed by instance.
 *
 * Asking per student cost two round trips each, so a lecture section of 300 ran
 * over six hundred queries to draw one status grid. The instances are reached
 * through a subquery rather than a bound list of ids so that the number of
 * parameters stays tied to the assignment's page count, not to the roster.
 *
 * This is also why `layers` kept its row when the ink itself moved to R2:
 * `byte_length` is what makes "who has started" answerable in one query. Object
 * storage cannot be asked this, so do not be tempted to move that column out.
 */
async function workSignals(
  notebookId: string,
  pageIds: string[],
): Promise<Map<string, { started: boolean; lastWorkedAt: string | null }>> {
  const signals = new Map<string, { started: boolean; lastWorkedAt: string | null }>();
  if (pageIds.length === 0) return signals;
  const placeholders = pageIds.map(() => "?").join(",");

  const record = (instanceId: string | null, t: string | null) => {
    if (!instanceId || !t) return;
    const prev = signals.get(instanceId);
    // Latest of the two sources wins: ink and typing are equally "work".
    if (!prev || !prev.lastWorkedAt || t > prev.lastWorkedAt) {
      signals.set(instanceId, { started: true, lastWorkedAt: t });
    }
  };

  const ink = await db
    .prepare(
      `SELECT instance_id, MAX(updated_at) AS t FROM layers
        WHERE instance_id IN (SELECT id FROM instances WHERE notebook_id = ?)
          AND kind = 'student' AND byte_length > ${HAS_INK_BYTES}
          AND page_id IN (${placeholders})
        GROUP BY instance_id`,
    )
    .bind(notebookId, ...pageIds)
    .all<{ instance_id: string; t: string | null }>();

  const typed = await db
    .prepare(
      `SELECT v.instance_id, MAX(v.updated_at) AS t FROM field_values v
         JOIN fields f ON f.id = v.field_id
        WHERE v.instance_id IN (SELECT id FROM instances WHERE notebook_id = ?)
          AND f.archived = 0 AND f.page_id IN (${placeholders})
          AND (TRIM(v.value) <> '' OR v.asset_key IS NOT NULL)
        GROUP BY v.instance_id`,
    )
    .bind(notebookId, ...pageIds)
    .all<{ instance_id: string; t: string | null }>();

  for (const r of ink.results ?? []) record(r.instance_id, r.t);
  for (const r of typed.results ?? []) record(r.instance_id, r.t);
  return signals;
}

app.get("/api/classes/:id/assignments", handler(async (c) => {
  const classId = param(c, "id");
  const { user, isTeacher } = await requireClassMember(c, classId);
  const rows = await db
    .prepare(
      // The roster's progress (for a teacher) or the caller's own row (for a
      // student) comes back with each assignment, not as a query per row.
      `SELECT a.*, n.title AS notebook_title, n.accent_color AS notebook_color,
              n.cover_key IS NOT NULL AS notebook_has_cover,
              ${isTeacher ? `(SELECT SUM(CASE WHEN submitted_at IS NOT NULL THEN 1 ELSE 0 END) FROM submissions WHERE assignment_id = a.id) AS s_submitted,
              (SELECT SUM(CASE WHEN status = 'returned' THEN 1 ELSE 0 END) FROM submissions WHERE assignment_id = a.id) AS s_returned,
              (SELECT SUM(CASE WHEN graded_at IS NOT NULL THEN 1 ELSE 0 END) FROM submissions WHERE assignment_id = a.id) AS s_graded,
              (SELECT COUNT(*) FROM submissions WHERE assignment_id = a.id AND excused = 0) AS s_total` : `ms.status AS my_status, ms.grade_points AS my_points, ms.grade_letter AS my_letter,
              ms.grade_complete AS my_complete, ms.feedback AS my_feedback, ms.returned_at AS my_returned_at,
              ms.due_override AS my_due`}
         FROM assignments a
         JOIN notebooks n ON n.id = a.notebook_id
         ${isTeacher ? "" : "LEFT JOIN submissions ms ON ms.assignment_id = a.id AND ms.student_id = ?"}
        WHERE a.class_id = ? ${isTeacher ? "" : "AND a.status = 'active' AND n.status = 'published' AND (a.release_at IS NULL OR a.release_at <= datetime('now')) AND COALESCE(ms.excused, 0) = 0"}
        ORDER BY COALESCE(a.due_at, a.created_at) DESC`,
    )
    .bind(...(isTeacher ? [classId] : [user.id, classId]))
    .all<any>();

  const assignments = [];
  for (const a of rows.results ?? []) {
    const pageIds: string[] = JSON.parse(a.page_ids || "[]");
    const base = {
      id: a.id, title: a.title, notebookId: a.notebook_id, notebookTitle: a.notebook_title,
      notebookColor: a.notebook_color ?? "#2E7D6B", notebookHasCover: !!a.notebook_has_cover,
      pageCount: pageIds.length, releaseAt: a.release_at, dueAt: (!isTeacher && a.my_due) || a.due_at,
      grading: a.grading, pointsMax: a.points_max, status: a.status,
    };
    if (isTeacher) {
      assignments.push({
        ...base,
        submitted: a.s_submitted ?? 0, returned: a.s_returned ?? 0, total: a.s_total ?? 0,
        googleCourseworkId: a.google_coursework_id ?? null,
        googleCourseworkLink: a.google_coursework_link ?? null,
      });
    } else {
      assignments.push({
        ...base,
        myStatus: a.my_status ?? "not_started",
        grade: a.my_returned_at
          ? { points: a.my_points, letter: a.my_letter, complete: a.my_complete, feedback: a.my_feedback }
          : null,
      });
    }
  }
  return c.json({ assignments, isTeacher });
}));

/**
 * The same notebook in the teacher's other classes: every class copy of the
 * template this one was pushed from, in a class they still teach. A notebook
 * uploaded straight into one class has no template, and so no siblings.
 *
 * Pages are matched through the template page each copy mirrors, which is
 * the only mapping that survives reordering and renaming in one class. A page
 * added to just one copy has no template page, and can't carry over; an
 * archived page in the other copy doesn't either, since students can't see it.
 */
async function siblingCopies(userId: string, notebookId: string) {
  const [classesRes, pagesRes] = await db.batch([
    db.prepare(
      `SELECT n.id AS notebook_id, n.status, c.id AS class_id, c.name, c.section, c.google_course_id
         FROM notebooks src
         JOIN notebooks n ON n.template_id = src.template_id AND n.id != src.id AND n.kind = 'class' AND n.archived = 0
         JOIN classes c ON c.id = n.class_id AND c.archived = 0
        WHERE src.id = ? AND src.template_id IS NOT NULL
          AND (c.owner_id = ? OR EXISTS (
                SELECT 1 FROM enrollments e
                 WHERE e.class_id = c.id AND e.user_id = ? AND e.role = 'teacher' AND e.status = 'active'))
        ORDER BY c.name, c.section`,
    ).bind(notebookId, userId, userId),
    db.prepare(
      `SELECT sp.id AS src, tp.id AS dst, tp.notebook_id
         FROM pages sp
         JOIN pages tp ON tp.template_page_id = sp.template_page_id AND tp.notebook_id != sp.notebook_id AND tp.archived = 0
        WHERE sp.notebook_id = ? AND sp.template_page_id IS NOT NULL`,
    ).bind(notebookId),
  ]);
  const maps = new Map<string, Record<string, string>>();
  for (const r of (pagesRes.results ?? []) as { src: string; dst: string; notebook_id: string }[]) {
    const m = maps.get(r.notebook_id) ?? {};
    m[r.src] = r.dst;
    maps.set(r.notebook_id, m);
  }
  return ((classesRes.results ?? []) as any[]).map((r) => ({
    classId: r.class_id as string,
    className: r.section ? `${r.name} · ${r.section}` : (r.name as string),
    notebookId: r.notebook_id as string,
    published: r.status === "published",
    googleCourseId: (r.google_course_id as string | null) ?? null,
    pageMap: maps.get(r.notebook_id) ?? {},
  }));
}

app.get("/api/notebooks/:id/sibling-classes", handler(async (c) => {
  const notebookId = param(c, "id");
  const nb = await db.prepare(`SELECT class_id FROM notebooks WHERE id = ? AND kind = 'class'`).bind(notebookId).first<{ class_id: string }>();
  if (!nb) throw new HttpError(404, "Notebook not found");
  const user = await requireClassTeacher(c, nb.class_id);
  return c.json({ classes: await siblingCopies(user.id, notebookId) });
}));

app.post("/api/classes/:id/assignments", handler(async (c) => {
  const classId = param(c, "id");
  const user = await requireClassTeacher(c, classId);
  const b = await c.req.json<any>();
  if (!b.title?.trim()) throw new HttpError(400, "Title is required");
  if (!b.notebookId) throw new HttpError(400, "Pick a notebook");
  if (!Array.isArray(b.pageIds) || b.pageIds.length === 0) throw new HttpError(400, "Select at least one page");
  const nb = await db
    // `kind = 'class'`: a student's own notebook is never assignable, even by
    // the teacher who can see it.
    .prepare(`SELECT id FROM notebooks WHERE id = ? AND class_id = ? AND kind = 'class'`)
    .bind(b.notebookId, classId)
    .first();
  if (!nb) throw new HttpError(404, "Notebook not found in this class");

  const status = b.status === "active" ? "active" : "draft";
  // Checked before the insert, not after: a refusal that leaves an active
  // assignment behind is the exact state this is here to prevent.
  if (status === "active") await requirePublishedNotebook(b.notebookId);

  type Row = { id: string; classId: string; notebookId: string; pageIds: string[]; releaseAt: string | null; dueAt: string | null; status: string };
  const rows: Row[] = [{
    id: uid(), classId, notebookId: b.notebookId, pageIds: b.pageIds,
    releaseAt: b.releaseAt || null, dueAt: b.dueAt || null, status,
  }];

  // The same assignment in other classes with a copy of this notebook. Each
  // is its own assignment from here on; they're only made together, in one
  // transaction, so a failure can't leave some periods assigned and not others.
  // Class and pages are resolved here rather than taken from the request: a
  // class id is only honored if it's one of this teacher's copies.
  const skipped: { classId: string; reason: string }[] = [];
  if (Array.isArray(b.alsoIn) && b.alsoIn.length) {
    const siblings = new Map((await siblingCopies(user.id, b.notebookId)).map((s) => [s.classId, s]));
    for (const want of b.alsoIn as { classId: string; releaseAt?: string; dueAt?: string }[]) {
      const sib = siblings.get(want.classId);
      if (!sib) { skipped.push({ classId: want.classId, reason: "not a copy of this notebook you teach" }); continue; }
      const mapped = (b.pageIds as string[]).map((pid) => sib.pageMap[pid]).filter(Boolean);
      if (!mapped.length) { skipped.push({ classId: sib.classId, reason: "none of these pages are in that class's copy" }); continue; }
      rows.push({
        id: uid(), classId: sib.classId, notebookId: sib.notebookId, pageIds: mapped,
        releaseAt: want.releaseAt || null, dueAt: want.dueAt || null,
        // A copy students can't open yet gets a draft, not a refusal.
        status: status === "active" && sib.published ? "active" : "draft",
      });
    }
  }

  const stamp = now();
  const statements = rows.flatMap((r) => [
    db.prepare(
      `INSERT INTO assignments (id, class_id, notebook_id, title, instructions, page_ids, release_at, due_at, grading, points_max, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      r.id, r.classId, r.notebookId, b.title.trim(), b.instructions ?? "", JSON.stringify(r.pageIds),
      r.releaseAt, r.dueAt, b.grading ?? "points", b.pointsMax ?? 100, r.status, stamp, stamp,
    ),
    ...(r.status === "active" ? [submissionsFor(r.id, r.classId)] : []),
  ]);
  await db.batch(statements);

  const [first, ...others] = rows;
  return c.json({
    assignment: { id: first.id },
    alsoIn: others.map((r) => ({ id: r.id, classId: r.classId, status: r.status, pages: r.pageIds.length })),
    skipped,
  });
}));

/**
 * Refuse to set work over a notebook the class can't open yet.
 *
 * Activating an assignment is what puts a notebook in front of students, so it
 * is the third door into a draft — the other two being the class listing and a
 * direct link. Draft assignments over draft notebooks are fine and useful:
 * both are the teacher's unfinished work, and neither is visible. It is only
 * the moment of going active that has to insist the notebook went first.
 */
async function requirePublishedNotebook(notebookId: string) {
  const nb = await db
    .prepare(`SELECT status FROM notebooks WHERE id = ?`)
    .bind(notebookId)
    .first<{ status: string }>();
  if (nb?.status !== "published") {
    throw new HttpError(
      400,
      "That notebook hasn't been published to students yet — publish it first, then set the work.",
    );
  }
}

/**
 * Create a submission row for every active student, so the dashboard is
 * complete from the start. One statement for the whole roster; OR IGNORE
 * leaves the rows students already have — including their work's status —
 * exactly as they are, and settles two of these running at once.
 */
async function ensureSubmissions(assignmentId: string, classId: string) {
  await submissionsFor(assignmentId, classId).run();
}

/** A not-started submission for every active student, as one statement a batch can carry. */
function submissionsFor(assignmentId: string, classId: string) {
  const stamp = now();
  return db
    .prepare(
      `INSERT OR IGNORE INTO submissions (id, assignment_id, student_id, status, created_at, updated_at)
       SELECT ${SQL_UUID}, ?, e.user_id, 'not_started', ?, ?
         FROM enrollments e
        WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'active'`,
    )
    .bind(assignmentId, stamp, stamp, classId);
}

app.patch("/api/assignments/:id", handler(async (c) => {
  const { a, isTeacher } = await loadAssignment(c, param(c, "id"));
  if (!isTeacher) throw new HttpError(403, "Teacher access required");
  const b = await c.req.json<any>();
  const status = b.status ?? a.status;
  if (status === "active") await requirePublishedNotebook(a.notebook_id);
  await db
    .prepare(
      `UPDATE assignments SET title = ?, instructions = ?, page_ids = ?, release_at = ?, due_at = ?,
              grading = ?, points_max = ?, status = ?, updated_at = ? WHERE id = ?`,
    )
    .bind(
      b.title ?? a.title, b.instructions ?? a.instructions,
      b.pageIds ? JSON.stringify(b.pageIds) : a.page_ids,
      b.releaseAt === undefined ? a.release_at : b.releaseAt || null,
      b.dueAt === undefined ? a.due_at : b.dueAt || null,
      b.grading ?? a.grading, b.pointsMax ?? a.points_max, status, now(), a.id,
    )
    .run();
  if (status === "active") await ensureSubmissions(a.id, a.class_id);
  return c.json({ ok: true });
}));

/**
 * What an edit or deletion would actually disturb.
 *
 * Editing an assignment is safe for student *work* — that lives on the notebook
 * instance and is anchored to page UUIDs — but narrowing the page scope hides
 * pages a student may already have filled in, and changing the grading scheme
 * strands grades recorded under the old one. The UI asks for this before showing
 * a confirmation so the warning names real numbers rather than hypotheticals.
 */
app.get("/api/assignments/:id/impact", handler(async (c) => {
  const { a, isTeacher } = await loadAssignment(c, param(c, "id"));
  if (!isTeacher) throw new HttpError(403, "Teacher access required");
  const counts = await db
    .prepare(
      `SELECT SUM(CASE WHEN submitted_at IS NOT NULL THEN 1 ELSE 0 END) AS submitted,
              SUM(CASE WHEN graded_at IS NOT NULL THEN 1 ELSE 0 END) AS graded,
              SUM(CASE WHEN returned_at IS NOT NULL THEN 1 ELSE 0 END) AS returned,
              COUNT(*) AS total
         FROM submissions WHERE assignment_id = ?`,
    )
    .bind(a.id)
    .first<any>();

  // Students who have put something on the assigned pages, submitted or not.
  const pageIds: string[] = JSON.parse(a.page_ids || "[]");
  let started = 0;
  if (pageIds.length) {
    const placeholders = pageIds.map(() => "?").join(",");
    const row = await db
      .prepare(
        `SELECT COUNT(DISTINCT i.student_id) AS n
           FROM layers l JOIN instances i ON i.id = l.instance_id
          WHERE i.notebook_id = ? AND l.kind = 'student'
            AND l.byte_length > ${HAS_INK_BYTES} AND l.page_id IN (${placeholders})`,
      )
      .bind(a.notebook_id, ...pageIds)
      .first<{ n: number }>();
    started = row?.n ?? 0;
  }

  return c.json({
    submitted: counts?.submitted ?? 0,
    graded: counts?.graded ?? 0,
    returned: counts?.returned ?? 0,
    total: counts?.total ?? 0,
    started,
    grading: a.grading,
    status: a.status,
  });
}));

/**
 * Delete an assignment. Submissions and grades go with it; the pages and every
 * stroke students drew on them stay, because those belong to the notebook rather
 * than to the assignment.
 */
app.delete("/api/assignments/:id", handler(async (c) => {
  const { a, isTeacher } = await loadAssignment(c, param(c, "id"));
  if (!isTeacher) throw new HttpError(403, "Teacher access required");
  const counts = await db
    .prepare(`SELECT COUNT(*) AS n FROM submissions WHERE assignment_id = ?`)
    .bind(a.id)
    .first<{ n: number }>();
  await db.prepare(`DELETE FROM submissions WHERE assignment_id = ?`).bind(a.id).run();
  await db.prepare(`DELETE FROM assignments WHERE id = ?`).bind(a.id).run();
  return c.json({ ok: true, deletedSubmissions: counts?.n ?? 0 });
}));

/** Assignment detail: the teacher status grid, or the student's own progress. */
app.get("/api/assignments/:id", handler(async (c) => {
  const { a, user, isTeacher } = await loadAssignment(c, param(c, "id"));
  const pageIds: string[] = JSON.parse(a.page_ids || "[]");

  // Resolve each assigned page to its position in the notebook, so the UI can
  // say "pages 4, 7–9" rather than just a count.
  const notebookPages = await db
    .prepare(`SELECT id, seq, label FROM pages WHERE notebook_id = ? AND archived = 0 ORDER BY seq`)
    .bind(a.notebook_id)
    .all<{ id: string; seq: number; label: string }>();
  const ordinal = new Map<string, number>();
  (notebookPages.results ?? []).forEach((p, i) => ordinal.set(p.id, i + 1));

  const pages = (notebookPages.results ?? [])
    .filter((p) => pageIds.includes(p.id))
    .map((p) => ({ ...p, number: ordinal.get(p.id) ?? 0 }));
  const pageNumbers = pages.map((p) => p.number).filter((n) => n > 0);

  const base = {
    id: a.id, classId: a.class_id, notebookId: a.notebook_id, title: a.title,
    instructions: a.instructions, pageIds, pages, pageNumbers,
    releaseAt: a.release_at, dueAt: a.due_at,
    grading: a.grading, pointsMax: a.points_max, status: a.status,
  };

  if (!isTeacher) {
    const sub = await db
      .prepare(`SELECT * FROM submissions WHERE assignment_id = ? AND student_id = ?`)
      .bind(a.id, user.id)
      .first<any>();
    // Posted to Classroom from here: the student's browser turns it in there
    // too, with their own Google permission, when they hand it in here.
    const course = a.google_coursework_id
      ? await db.prepare(`SELECT google_course_id FROM classes WHERE id = ?`).bind(a.class_id).first<{ google_course_id: string | null }>()
      : null;
    return c.json({
      // Their own due date when they have an extension; the class's otherwise.
      assignment: { ...base, dueAt: sub?.due_override ?? base.dueAt, extended: !!sub?.due_override },
      isTeacher: false,
      studentId: user.id,
      // A child's work isn't passed on to Google (lib/parents.ts).
      classroom: course?.google_course_id && !isUnder13(user) ? { courseId: course.google_course_id, courseworkId: a.google_coursework_id as string } : null,
      submission: {
        status: sub?.status ?? "not_started",
        submittedAt: sub?.submitted_at ?? null,
        returnedAt: sub?.returned_at ?? null,
        // The client mirrors the server's lock rather than inferring it, so the
        // page can never offer an action the server would refuse.
        locked: !!sub?.locked,
        graded: !!sub?.graded_at,
        grade: sub?.returned_at
          ? { points: sub.grade_points, letter: sub.grade_letter, complete: sub.grade_complete, feedback: sub.feedback }
          : null,
      },
    });
  }

  const roster = await db
    .prepare(
      `SELECT u.id, u.name, u.email, u.picture, u.under_13_at IS NOT NULL AS under13 FROM enrollments e JOIN users u ON u.id = e.user_id
        WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'active' ORDER BY u.name`,
    )
    .bind(a.class_id)
    .all<any>();

  // Everything the grid needs is fetched for the whole roster at once. Reading
  // it per student turned a 30-name class into 67 queries and a 300-name one
  // into 609; these four cost the same whatever the roster size.
  const submissions = await db
    .prepare(`SELECT * FROM submissions WHERE assignment_id = ?`)
    .bind(a.id)
    .all<any>();
  const subByStudent = new Map<string, any>();
  for (const s of submissions.results ?? []) subByStudent.set(s.student_id, s);

  const instances = await db
    .prepare(`SELECT id, student_id FROM instances WHERE notebook_id = ?`)
    .bind(a.notebook_id)
    .all<{ id: string; student_id: string }>();
  const instanceByStudent = new Map<string, string>();
  for (const i of instances.results ?? []) instanceByStudent.set(i.student_id, i.id);

  const signals = await workSignals(a.notebook_id, pageIds);

  const rows = [];
  for (const s of roster.results ?? []) {
    const sub = subByStudent.get(s.id);
    const instanceId = instanceByStudent.get(s.id);
    const { started, lastWorkedAt } = (instanceId ? signals.get(instanceId) : undefined)
      ?? { started: false, lastWorkedAt: null };
    let status = sub?.status ?? "not_started";
    if (status === "not_started" && started) status = "in_progress";
    rows.push({
      student: s,
      status,
      submittedAt: sub?.submitted_at ?? null,
      returnedAt: sub?.returned_at ?? null,
      // When they last touched it — the thing a teacher actually scans for.
      lastWorkedAt,
      grade: { points: sub?.grade_points ?? null, letter: sub?.grade_letter ?? null, complete: sub?.grade_complete ?? null },
      feedback: sub?.feedback ?? "",
      graded: !!sub?.graded_at,
      dueOverride: sub?.due_override ?? null,
      excused: !!sub?.excused,
    });
  }
  // The course id lives on the class, but the post and the grade passback both
  // happen from the assignment screen, so it is answered here rather than
  // costing the client a second fetch of the whole class.
  const cls = await db
    .prepare(`SELECT google_course_id FROM classes WHERE id = ?`)
    .bind(a.class_id)
    .first<{ google_course_id: string | null }>();

  return c.json({
    assignment: {
      ...base,
      googleCourseId: cls?.google_course_id ?? null,
      googleCourseworkId: a.google_coursework_id ?? null,
      googleCourseworkLink: a.google_coursework_link ?? null,
      googlePostedAt: a.google_posted_at ?? null,
    },
    isTeacher: true,
    rows,
  });
}));

/**
 * Remember which Google Classroom assignment this became.
 *
 * The post itself happens in the teacher's browser with their own Classroom
 * token — the Worker holds no Google credentials, the same arrangement the
 * roster import uses. All that comes back here is the id, which is the only
 * thing that makes a grade sendable later: Google refuses to modify coursework
 * a different app created, so an id we didn't get from our own post is worthless.
 */
app.post("/api/assignments/:id/classroom", handler(async (c) => {
  const { a, isTeacher } = await loadAssignment(c, param(c, "id"));
  if (!isTeacher) throw new HttpError(403, "Teacher access required");
  const b = await c.req.json<{ courseworkId?: string | null; link?: string | null }>();

  // Clearing is how "it was deleted in Classroom" gets recorded, so an empty
  // id is a valid request rather than a bad one.
  const id = (b.courseworkId ?? "").trim();
  if (!id) {
    await db
      .prepare(`UPDATE assignments SET google_coursework_id = NULL, google_coursework_link = NULL, google_posted_at = NULL, updated_at = ? WHERE id = ?`)
      .bind(now(), a.id)
      .run();
    return c.json({ ok: true, linked: false });
  }
  if (id.length > 64 || !/^[A-Za-z0-9_-]+$/.test(id)) throw new HttpError(400, "That doesn't look like a Classroom assignment id");
  const link = (b.link ?? "").trim();
  if (link && !link.startsWith("https://classroom.google.com/")) {
    throw new HttpError(400, "That isn't a Google Classroom link");
  }

  await db
    .prepare(`UPDATE assignments SET google_coursework_id = ?, google_coursework_link = ?, google_posted_at = ?, updated_at = ? WHERE id = ?`)
    .bind(id, link || null, now(), now(), a.id)
    .run();
  // Deliberately not logged to `activity`: that log is the record of what
  // happened to a piece of student work, and this happened to the assignment.
  // `google_posted_at` is the record of this.
  return c.json({ ok: true, linked: true });
}));

app.post("/api/assignments/:id/submit", handler(async (c) => {
  const { a, user, isTeacher } = await loadAssignment(c, param(c, "id"));
  if (isTeacher) throw new HttpError(400, "Teachers don't submit assignments");
  const existing = await db
    .prepare(`SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?`)
    .bind(a.id, user.id)
    .first<{ id: string }>();
  if (existing) {
    await db
      .prepare(`UPDATE submissions SET status = 'submitted', submitted_at = ?, locked = 1, updated_at = ? WHERE id = ?`)
      .bind(now(), now(), existing.id)
      .run();
  } else {
    await db
      .prepare(`INSERT INTO submissions (id, assignment_id, student_id, status, submitted_at, locked, created_at, updated_at) VALUES (?, ?, ?, 'submitted', ?, 1, ?, ?)`)
      .bind(uid(), a.id, user.id, now(), now(), now())
      .run();
  }
  await logActivity({
    actorId: user.id, actorRole: "student", action: "submit",
    detail: `Handed in "${a.title}"`, assignmentId: a.id, notebookId: a.notebook_id, studentId: user.id,
  });
  return c.json({ ok: true });
}));

/** Students may unsubmit while the work is still unreturned — a common classroom need. */
app.post("/api/assignments/:id/unsubmit", handler(async (c) => {
  const { a, user, isTeacher } = await loadAssignment(c, param(c, "id"));
  if (isTeacher) throw new HttpError(400, "Not applicable to teachers");
  const sub = await db
    .prepare(`SELECT * FROM submissions WHERE assignment_id = ? AND student_id = ?`)
    .bind(a.id, user.id)
    .first<any>();
  if (!sub) throw new HttpError(404, "Nothing submitted yet");
  if (sub.returned_at) throw new HttpError(400, "This work has already been returned");
  if (sub.graded_at) {
    throw new HttpError(400, "Your teacher has already marked this. Ask them to reopen it if you need to change something.");
  }
  await db
    .prepare(`UPDATE submissions SET status = 'in_progress', submitted_at = NULL, locked = 0, updated_at = ? WHERE id = ?`)
    .bind(now(), sub.id)
    .run();
  await logActivity({
    actorId: user.id, actorRole: "student", action: "unsubmit",
    detail: `Took back "${a.title}" before it was marked`, assignmentId: a.id,
    notebookId: a.notebook_id, studentId: user.id,
  });
  return c.json({ ok: true });
}));

/** Save a grade privately (draft mode) — nothing is visible to the student until returned. */
app.post("/api/assignments/:id/grade", handler(async (c) => {
  const { a, user, isTeacher } = await loadAssignment(c, param(c, "id"));
  if (!isTeacher) throw new HttpError(403, "Teacher access required");
  const b = await c.req.json<{ studentId: string; points?: number | null; letter?: string | null; complete?: boolean | null; feedback?: string }>();
  const existing = await db
    .prepare(`SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?`)
    .bind(a.id, b.studentId)
    .first<{ id: string }>();
  // A grade goes to someone in this class, never to an id from anywhere else.
  if (!existing) {
    const enrolled = await db
      .prepare(`SELECT 1 AS yes FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'student' AND status = 'active'`)
      .bind(a.class_id, String(b.studentId ?? ""))
      .first();
    if (!enrolled) throw new HttpError(404, "That student isn't in this class");
  }
  const completeVal = b.complete === null || b.complete === undefined ? null : b.complete ? 1 : 0;
  if (existing) {
    await db
      .prepare(
        `UPDATE submissions SET grade_points = ?, grade_letter = ?, grade_complete = ?, feedback = ?, graded_at = ?, graded_by = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(b.points ?? null, b.letter ?? null, completeVal, b.feedback ?? "", now(), user.id, now(), existing.id)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO submissions (id, assignment_id, student_id, status, grade_points, grade_letter, grade_complete, feedback, graded_at, graded_by, created_at, updated_at)
         VALUES (?, ?, ?, 'in_progress', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(uid(), a.id, b.studentId, b.points ?? null, b.letter ?? null, completeVal, b.feedback ?? "", now(), user.id, now(), now())
      .run();
  }
  await logActivity({
    actorId: user.id, actorRole: "teacher", action: "grade",
    detail: `Graded "${a.title}"`, assignmentId: a.id, notebookId: a.notebook_id, studentId: b.studentId,
  });
  return c.json({ ok: true });
}));

/**
 * Give one student their own due date — an extension, an accommodation — or
 * take it away (`dueAt: null`) so the class's date applies again. Teachers
 * only, and only for a student in the class.
 */
app.post("/api/assignments/:id/extension", handler(async (c) => {
  const { a, isTeacher } = await loadAssignment(c, param(c, "id"));
  if (!isTeacher) throw new HttpError(403, "Teacher access required");
  const b = await c.req.json<{ studentId?: string; dueAt?: string | null }>();
  const studentId = String(b.studentId ?? "");
  const enrolled = await db
    .prepare(`SELECT 1 AS yes FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'student' AND status = 'active'`)
    .bind(a.class_id, studentId)
    .first();
  if (!enrolled) throw new HttpError(404, "That student isn't in this class");
  let due: string | null = null;
  if (b.dueAt) {
    const d = new Date(b.dueAt);
    if (Number.isNaN(d.getTime())) throw new HttpError(400, "That isn't a date");
    due = d.toISOString();
  }
  await db
    .prepare(
      `INSERT INTO submissions (id, assignment_id, student_id, status, due_override, created_at, updated_at)
       VALUES (?, ?, ?, 'not_started', ?, ?, ?)
       ON CONFLICT(assignment_id, student_id) DO UPDATE SET due_override = excluded.due_override, updated_at = excluded.updated_at`,
    )
    .bind(uid(), a.id, studentId, due, now(), now())
    .run();
  return c.json({ ok: true, dueAt: due });
}));

/**
 * Excuse one student from an assignment, or take the excuse back. Excused work
 * leaves their lists and isn't counted as missing. Teachers only; work already
 * handed in or graded can't be excused.
 */
app.post("/api/assignments/:id/excuse", handler(async (c) => {
  const { a, isTeacher } = await loadAssignment(c, param(c, "id"));
  if (!isTeacher) throw new HttpError(403, "Teacher access required");
  const b = await c.req.json<{ studentId?: string; excused?: boolean }>();
  const studentId = String(b.studentId ?? "");
  const enrolled = await db
    .prepare(`SELECT 1 AS yes FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'student' AND status = 'active'`)
    .bind(a.class_id, studentId)
    .first();
  if (!enrolled) throw new HttpError(404, "That student isn't in this class");
  const excused = b.excused ? 1 : 0;
  if (excused) {
    const sub = await db
      .prepare(`SELECT submitted_at, graded_at FROM submissions WHERE assignment_id = ? AND student_id = ?`)
      .bind(a.id, studentId)
      .first<{ submitted_at: string | null; graded_at: string | null }>();
    if (sub?.submitted_at || sub?.graded_at) throw new HttpError(409, "They've already handed this in, so it can't be excused");
  }
  await db
    .prepare(
      `INSERT INTO submissions (id, assignment_id, student_id, status, excused, created_at, updated_at)
       VALUES (?, ?, ?, 'not_started', ?, ?, ?)
       ON CONFLICT(assignment_id, student_id) DO UPDATE SET excused = excluded.excused, updated_at = excluded.updated_at`,
    )
    .bind(uid(), a.id, studentId, excused, now(), now())
    .run();
  return c.json({ ok: true, excused: !!excused });
}));

// ---------------------------------------------------------------------------
// Checking by question.
//
// A box with an answer key is checked as the work is read: every student's
// answer to it against the key, in one place, with the teacher able to
// overrule any single decision. A box without a key can still be marked by
// hand, and once anyone's answer to it has been marked it counts for everyone
// (the ones nobody has marked yet show as still to check, not as wrong).
//
// Keys and marks are teacher-only. Nothing here is reachable by a student,
// and the routes students use select their columns by name, so a key never
// rides along with their own work.
// ---------------------------------------------------------------------------

const KEYABLE_SQL = [...KEYABLE].map((t) => `'${t}'`).join(",");

async function requireTeacherOf(c: any, assignmentId: string) {
  const loaded = await loadAssignment(c, assignmentId);
  if (!loaded.isTeacher) throw new HttpError(403, "Teacher access required");
  return loaded;
}

/** The assignment's boxes, every student's answers to them, and what's been decided. */
async function checkSheet(a: any) {
  const pageIds: string[] = JSON.parse(a.page_ids || "[]");
  const empty = { pages: [] as any[], fields: [] as any[], students: [] as any[] };
  if (pageIds.length === 0) return empty;
  const ph = pageIds.map(() => "?").join(",");
  const [pagesRes, fieldsRes, rosterRes, instRes, valuesRes, marksRes, subsRes] = await db.batch([
    db.prepare(
      `SELECT id, seq, asset_key, source_index, width, height, label, pattern, pattern_color
         FROM pages WHERE notebook_id = ? AND archived = 0 AND id IN (${ph}) ORDER BY seq`,
    ).bind(a.notebook_id, ...pageIds),
    db.prepare(
      `SELECT id, page_id, type, x, y, w, h, label, options, prompt, answer_key, points
         FROM fields WHERE notebook_id = ? AND archived = 0 AND type IN (${KEYABLE_SQL}) AND page_id IN (${ph})`,
    ).bind(a.notebook_id, ...pageIds),
    db.prepare(
      `SELECT u.id, u.name, u.email, u.picture, u.under_13_at IS NOT NULL AS under13 FROM enrollments e JOIN users u ON u.id = e.user_id
        WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'active' ORDER BY u.name`,
    ).bind(a.class_id),
    db.prepare(`SELECT id, student_id FROM instances WHERE notebook_id = ?`).bind(a.notebook_id),
    db.prepare(
      `SELECT v.instance_id, v.field_id, v.value FROM field_values v JOIN fields f ON f.id = v.field_id
        WHERE f.notebook_id = ? AND f.archived = 0 AND f.page_id IN (${ph})
          AND v.instance_id IN (SELECT id FROM instances WHERE notebook_id = ?)`,
    ).bind(a.notebook_id, ...pageIds, a.notebook_id),
    db.prepare(`SELECT student_id, field_id, correct FROM answer_marks WHERE assignment_id = ?`).bind(a.id),
    db.prepare(
      `SELECT student_id, status, grade_points, grade_letter, graded_at FROM submissions WHERE assignment_id = ?`,
    ).bind(a.id),
  ]) as D1Result<any>[];

  const pages = pagesRes.results ?? [];
  const pageOrder = new Map(pages.map((p: any, i: number) => [p.id, i]));
  // Reading order: page by page, then top to bottom, then left to right — with
  // boxes on roughly the same line read left to right rather than by a pixel.
  const fields = (fieldsRes.results ?? [])
    .filter((f: any) => pageOrder.has(f.page_id))
    .sort((x: any, y: any) =>
      (pageOrder.get(x.page_id)! - pageOrder.get(y.page_id)!)
      || (Math.abs(x.y - y.y) > Math.min(x.h, y.h) / 2 ? x.y - y.y : x.x - y.x));

  const studentOf = new Map<string, string>();
  for (const i of instRes.results ?? []) studentOf.set(i.id, i.student_id);
  const values = new Map<string, string>();
  for (const v of valuesRes.results ?? []) {
    const sid = studentOf.get(v.instance_id);
    if (sid) values.set(`${sid}:${v.field_id}`, v.value ?? "");
  }
  const marks = new Map<string, boolean>();
  const markedFields = new Set<string>();
  for (const m of marksRes.results ?? []) {
    marks.set(`${m.student_id}:${m.field_id}`, !!m.correct);
    markedFields.add(m.field_id);
  }
  const subs = new Map<string, any>();
  for (const s of subsRes.results ?? []) subs.set(s.student_id, s);

  // A box counts toward the score once it has a key or anyone has been marked on it.
  const counted = new Set(fields.filter((f: any) => f.answer_key || markedFields.has(f.id)).map((f: any) => f.id));
  const possible = fields.reduce((n: number, f: any) => n + (counted.has(f.id) ? Number(f.points) || 0 : 0), 0);

  const students = (rosterRes.results ?? []).map((u: any) => {
    let earned = 0;
    let pending = 0;
    let answered = 0;
    const answers: Record<string, { value: string; auto: boolean | null; mark: boolean | null }> = {};
    for (const f of fields) {
      const k = `${u.id}:${f.id}`;
      const value = values.get(k) ?? "";
      const auto = checkAnswer(f.type, f.answer_key, value);
      const mark = marks.has(k) ? marks.get(k)! : null;
      answers[f.id] = { value, auto, mark };
      if (!counted.has(f.id)) continue;
      if (value.trim() || mark !== null) answered++;
      const result = mark ?? auto;
      if (result === null) pending++;
      else if (result) earned += Number(f.points) || 0;
    }
    const sub = subs.get(u.id);
    return {
      student: u,
      answers,
      score: { earned: Math.round(earned * 100) / 100, possible: Math.round(possible * 100) / 100, pending, answered },
      status: sub?.status ?? "not_started",
      graded: !!sub?.graded_at,
      grade: { points: sub?.grade_points ?? null, letter: sub?.grade_letter ?? null },
    };
  });

  return {
    pages,
    fields: fields.map((f: any) => ({ ...f, counted: counted.has(f.id) })),
    students,
  };
}

/** What a score comes to under this assignment's grading: points, or a letter. */
function gradeFromScore(a: any, earned: number, possible: number) {
  if (possible <= 0) return null;
  const pct = (earned / possible) * 100;
  if (a.grading === "points") return { points: Math.round((earned / possible) * Number(a.points_max ?? 100) * 100) / 100, letter: null };
  if (a.grading === "letter") return { points: null, letter: letterFor(pct) };
  return null;
}

app.get("/api/assignments/:id/check", handler(async (c) => {
  const { a } = await requireTeacherOf(c, param(c, "id"));
  const sheet = await checkSheet(a);
  return c.json({
    assignment: { id: a.id, title: a.title, notebookId: a.notebook_id, classId: a.class_id, grading: a.grading, pointsMax: a.points_max },
    ...sheet,
  });
}));

/**
 * Overrule the key for students' answers to one box: right, wrong, or
 * (`correct: null`) back to whatever the key says. `studentIds` marks a group
 * at once — everyone who gave the same answer — and every one of them has to
 * be in the class, or nothing is marked.
 */
app.post("/api/assignments/:id/marks", handler(async (c) => {
  const { a, user } = await requireTeacherOf(c, param(c, "id"));
  const b = await c.req.json<{ studentId?: string; studentIds?: string[]; fieldId?: string; correct?: boolean | null }>();
  const ids = [...new Set((Array.isArray(b.studentIds) ? b.studentIds : [b.studentId]).map((v) => String(v ?? "")).filter(Boolean))];
  if (ids.length === 0 || ids.length > 1000) throw new HttpError(400, "Say which students");
  const fieldId = String(b.fieldId ?? "");
  const pageIds: string[] = JSON.parse(a.page_ids || "[]");
  // The box has to be on this assignment's pages in this assignment's notebook.
  const field = await db.prepare(`SELECT id, page_id, type FROM fields WHERE id = ? AND notebook_id = ? AND archived = 0`)
    .bind(fieldId, a.notebook_id).first<{ id: string; page_id: string; type: string }>();
  if (!field || !pageIds.includes(field.page_id) || !KEYABLE.has(field.type)) throw new HttpError(404, "That question isn't part of this assignment");
  const enrolled = new Set<string>();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const res = await db
      .prepare(
        `SELECT user_id FROM enrollments WHERE class_id = ? AND role = 'student' AND status = 'active'
            AND user_id IN (${chunk.map(() => "?").join(",")})`,
      )
      .bind(a.class_id, ...chunk)
      .all<{ user_id: string }>();
    for (const r of res.results ?? []) enrolled.add(r.user_id);
  }
  if (ids.some((id) => !enrolled.has(id))) throw new HttpError(404, "That student isn't in this class");
  const stamp = now();
  const statements = ids.map((studentId) =>
    b.correct === null || b.correct === undefined
      ? db.prepare(`DELETE FROM answer_marks WHERE assignment_id = ? AND student_id = ? AND field_id = ?`).bind(a.id, studentId, fieldId)
      : db
        .prepare(
          `INSERT INTO answer_marks (id, assignment_id, student_id, field_id, correct, marked_by, marked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(assignment_id, student_id, field_id) DO UPDATE SET correct = excluded.correct, marked_by = excluded.marked_by, marked_at = excluded.marked_at`,
        )
        .bind(uid(), a.id, studentId, fieldId, b.correct ? 1 : 0, user.id, stamp),
  );
  for (let i = 0; i < statements.length; i += 50) await db.batch(statements.slice(i, i + 50));
  return c.json({ ok: true, marked: ids.length });
}));

/**
 * Turn checked scores into grades, for everyone or the students named.
 *
 * Leaves alone, and reports, anyone it shouldn't decide for: work already
 * returned, a grade the teacher already gave (unless `overwrite`), anyone
 * with an answer nobody has checked yet, and anyone who answered nothing —
 * work not done is the teacher's to call missing, not ours to call zero.
 * Feedback is never touched.
 */
app.post("/api/assignments/:id/apply-scores", handler(async (c) => {
  const { a, user } = await requireTeacherOf(c, param(c, "id"));
  if (a.grading !== "points" && a.grading !== "letter") {
    throw new HttpError(400, "Scores can become grades on points or letter assignments — this one is graded another way.");
  }
  const b = await c.req.json<{ studentIds?: string[]; overwrite?: boolean }>().catch(() => ({} as { studentIds?: string[]; overwrite?: boolean }));
  const only = Array.isArray(b.studentIds) ? new Set(b.studentIds.map(String)) : null;
  const sheet = await checkSheet(a);
  const skipped = { returned: 0, graded: 0, pending: 0, blank: 0 };
  const stamp = now();
  const statements: D1PreparedStatement[] = [];
  for (const s of sheet.students) {
    if (only && !only.has(s.student.id)) continue;
    if (s.status === "returned") { skipped.returned++; continue; }
    if (s.graded && !b.overwrite) { skipped.graded++; continue; }
    // Nothing typed and nothing marked: that's missing work, not a zero to record.
    if (s.score.answered === 0) { skipped.blank++; continue; }
    if (s.score.pending > 0) { skipped.pending++; continue; }
    const g = gradeFromScore(a, s.score.earned, s.score.possible);
    if (!g) { skipped.blank++; continue; }
    statements.push(
      db.prepare(
        `INSERT INTO submissions (id, assignment_id, student_id, status, grade_points, grade_letter, graded_at, graded_by, created_at, updated_at)
         VALUES (?, ?, ?, 'not_started', ?, ?, ?, ?, ?, ?)
         ON CONFLICT(assignment_id, student_id) DO UPDATE SET grade_points = excluded.grade_points, grade_letter = excluded.grade_letter,
                graded_at = excluded.graded_at, graded_by = excluded.graded_by, updated_at = excluded.updated_at`,
      ).bind(uid(), a.id, s.student.id, g.points, g.letter, stamp, user.id, stamp, stamp),
    );
  }
  for (let i = 0; i < statements.length; i += 50) await db.batch(statements.slice(i, i + 50));
  if (statements.length) {
    await logActivity({
      actorId: user.id, actorRole: "teacher", action: "grade",
      detail: `Graded "${a.title}" from the answer key (${statements.length})`, assignmentId: a.id, notebookId: a.notebook_id,
    });
  }
  return c.json({ applied: statements.length, skipped });
}));

/**
 * Every student's own ink on one page of the assignment, so the check view can
 * show what each of them wrote around a box as well as what they typed.
 */
app.get("/api/assignments/:id/page-ink", handler(async (c) => {
  const { a } = await requireTeacherOf(c, param(c, "id"));
  const pageId = c.req.query("pageId") ?? "";
  const pageIds: string[] = JSON.parse(a.page_ids || "[]");
  if (!pageIds.includes(pageId)) throw new HttpError(404, "That page isn't part of this assignment");
  const rows = await db
    .prepare(
      `SELECT i.student_id, l.instance_id, l.data, l.byte_length FROM layers l
         JOIN instances i ON i.id = l.instance_id
         JOIN enrollments e ON e.class_id = ? AND e.user_id = i.student_id AND e.role = 'student' AND e.status = 'active'
        WHERE i.notebook_id = ? AND l.page_id = ? AND l.kind = 'student'
          AND (l.byte_length > ${HAS_INK_BYTES} OR l.data <> '')`,
    )
    .bind(a.class_id, a.notebook_id, pageId)
    .all<{ student_id: string; instance_id: string; data: string; byte_length: number }>();
  const list = rows.results ?? [];
  const keys = list.map((r) => inkKey(a.notebook_id, r.instance_id, pageId, "student"));
  const blobs = await readInkMany(keys);
  const ink: Record<string, string> = {};
  list.forEach((r, i) => {
    const { v, s, x, e } = blobs.get(keys[i]) ?? parseShape(r.data);
    if (s.length || x.length || e.length) ink[r.student_id] = JSON.stringify({ v, s, x, e, c: [] });
  });
  return c.json({ pageId, ink });
}));

/** Release grades — one student, or the whole class at once. */
app.post("/api/assignments/:id/return", handler(async (c) => {
  const { a, user, isTeacher } = await loadAssignment(c, param(c, "id"));
  if (!isTeacher) throw new HttpError(403, "Teacher access required");
  const { studentId, all } = await c.req.json<{ studentId?: string; all?: boolean }>();
  if (all) {
    await db
      .prepare(`UPDATE submissions SET status = 'returned', returned_at = ?, updated_at = ? WHERE assignment_id = ? AND graded_at IS NOT NULL`)
      .bind(now(), now(), a.id)
      .run();
    await logActivity({
      actorId: user.id, actorRole: "teacher", action: "return",
      detail: `Returned "${a.title}" to the class`, assignmentId: a.id, notebookId: a.notebook_id,
    });
    return c.json({ ok: true, scope: "all" });
  }
  if (!studentId) throw new HttpError(400, "studentId or all is required");
  await db
    .prepare(`UPDATE submissions SET status = 'returned', returned_at = ?, updated_at = ? WHERE assignment_id = ? AND student_id = ?`)
    .bind(now(), now(), a.id, studentId)
    .run();
  await logActivity({
    actorId: user.id, actorRole: "teacher", action: "return",
    detail: `Returned "${a.title}"`, assignmentId: a.id, notebookId: a.notebook_id, studentId,
  });
  return c.json({ ok: true, scope: "one" });
}));

/**
 * Reopen a student's submission so they can work on it again.
 *
 * This is the only way a locked page becomes editable after it was handed in,
 * and it is recorded, so "the page changed after marking" always has an
 * accountable answer.
 */
app.post("/api/assignments/:id/reopen", handler(async (c) => {
  const { a, user, isTeacher } = await loadAssignment(c, param(c, "id"));
  if (!isTeacher) throw new HttpError(403, "Teacher access required");
  const { studentId } = await c.req.json<{ studentId: string }>();
  if (!studentId) throw new HttpError(400, "Which student?");
  const sub = await db
    .prepare(`SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?`)
    .bind(a.id, studentId)
    .first<{ id: string }>();
  if (!sub) throw new HttpError(404, "No submission to reopen");

  // `returned_at` is cleared too: the work is back with the student, so it is
  // no longer returned, and it should show up as waiting to be handed in and
  // returned again. The grade itself stays, so a teacher reopening a piece for
  // one more paragraph doesn't have to retype the mark they already gave.
  await db
    .prepare(
      `UPDATE submissions
          SET locked = 0, status = 'in_progress', reopened_at = ?, submitted_at = NULL,
              returned_at = NULL, updated_at = ?
        WHERE id = ?`,
    )
    .bind(now(), now(), sub.id)
    .run();
  await logActivity({
    actorId: user.id, actorRole: "teacher", action: "reopen",
    detail: `Reopened "${a.title}" for more work`, assignmentId: a.id,
    notebookId: a.notebook_id, studentId,
  });
  return c.json({ ok: true });
}));

/**
 * The shared history of a piece of work. A student sees their own; a teacher of
 * the class sees any of their students'. Both see the same entries.
 */
app.get("/api/activity", handler(async (c) => {
  const user = await requireUser(c);
  const assignmentId = c.req.query("assignment");
  const notebookId = c.req.query("notebook");
  const studentParam = c.req.query("student");

  let studentId = user.id;
  if (studentParam && studentParam !== user.id) {
    // Only a teacher of the relevant class may read someone else's history.
    const cls = assignmentId
      ? await db.prepare(`SELECT class_id FROM assignments WHERE id = ?`).bind(assignmentId).first<any>()
      : await db.prepare(`SELECT class_id FROM notebooks WHERE id = ?`).bind(notebookId ?? "").first<any>();
    if (!cls) throw new HttpError(404, "Not found");
    await requireClassTeacher(c, cls.class_id);
    studentId = studentParam;
  }

  const clauses = ["student_id = ?"];
  const binds: any[] = [studentId];

  if (assignmentId) {
    // Page edits are logged against the page, not the assignment, so asking for
    // an assignment's history has to pull in work on the pages it covers —
    // otherwise "they edited it after I marked it" wouldn't show up at all.
    const a = await db
      .prepare(`SELECT notebook_id, page_ids FROM assignments WHERE id = ?`)
      .bind(assignmentId)
      .first<any>();
    const pageIds: string[] = a ? JSON.parse(a.page_ids || "[]") : [];
    if (a && pageIds.length) {
      const holes = pageIds.map(() => "?").join(",");
      clauses.push(`(assignment_id = ? OR (notebook_id = ? AND page_id IN (${holes})))`);
      binds.push(assignmentId, a.notebook_id, ...pageIds);
    } else {
      clauses.push("assignment_id = ?");
      binds.push(assignmentId);
    }
  } else if (notebookId) {
    clauses.push("notebook_id = ?");
    binds.push(notebookId);
  }

  const rows = await db
    .prepare(
      `SELECT a.id, a.action, a.detail, a.created_at, a.page_id, a.actor_role, u.name AS actor_name
         FROM activity a LEFT JOIN users u ON u.id = a.actor_id
        WHERE ${clauses.join(" AND ")}
        ORDER BY a.created_at DESC LIMIT 200`,
    )
    .bind(...binds)
    .all<any>();

  return c.json({
    events: (rows.results ?? []).map((r) => ({
      // Entries written before "grade" replaced "mark" read the same as new ones.
      id: r.id, action: r.action, detail: String(r.detail ?? "").replace(/^Marked "/, 'Graded "'), at: r.created_at,
      pageId: r.page_id, actor: r.actor_name ?? "Someone", actorRole: r.actor_role,
    })),
  });
}));

/** Class gradebook: every active assignment across every student. */
app.get("/api/classes/:id/gradebook", handler(async (c) => {
  const classId = param(c, "id");
  await requireClassTeacher(c, classId);
  const assignments = await db
    .prepare(`SELECT id, title, grading, points_max, due_at, created_at FROM assignments WHERE class_id = ? AND status = 'active' ORDER BY COALESCE(due_at, created_at)`)
    .bind(classId)
    .all<any>();
  const students = await db
    .prepare(
      `SELECT u.id, u.name, u.email FROM enrollments e JOIN users u ON u.id = e.user_id
        WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'active' ORDER BY u.name`,
    )
    .bind(classId)
    .all<any>();
  const subs = await db
    .prepare(
      `SELECT s.assignment_id, s.student_id, s.status, s.grade_points, s.grade_letter, s.grade_complete, s.due_override, s.excused
         FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.class_id = ?`,
    )
    .bind(classId)
    .all<any>();
  return c.json({
    assignments: assignments.results ?? [],
    students: students.results ?? [],
    submissions: subs.results ?? [],
  });
}));

/**
 * A student's own grades for one class. The teacher gradebook is a matrix of
 * everyone; this is the single row that belongs to the caller, so students get a
 * real grades view instead of a permission error.
 */
app.get("/api/classes/:id/my-grades", handler(async (c) => {
  const classId = param(c, "id");
  const { user } = await requireClassMember(c, classId);
  const cls = await db.prepare(`SELECT name, accent_color FROM classes WHERE id = ?`).bind(classId).first<any>();

  const rows = await db
    .prepare(
      `SELECT a.id, a.title, COALESCE(s.due_override, a.due_at) AS due_at, a.grading, a.points_max, a.notebook_id,
              s.status, s.submitted_at, s.returned_at, s.grade_points, s.grade_letter,
              s.grade_complete, s.feedback
         FROM assignments a
         LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_id = ?
        WHERE a.class_id = ? AND a.status = 'active'
          AND (a.release_at IS NULL OR a.release_at <= datetime('now'))
          AND COALESCE(s.excused, 0) = 0
        ORDER BY COALESCE(a.due_at, a.created_at)`,
    )
    .bind(user.id, classId)
    .all<any>();

  let earned = 0;
  let possible = 0;
  const assignments = (rows.results ?? []).map((r) => {
    // Only returned work counts — a grade the teacher hasn't released yet must
    // stay invisible to the student.
    const released = !!r.returned_at;
    // Counted the same way the teacher's gradebook counts it — see shared/grades.mjs.
    const counts = released
      ? gradeContribution({ grading: r.grading, pointsMax: r.points_max, points: r.grade_points, letter: r.grade_letter, complete: r.grade_complete })
      : null;
    if (counts) {
      earned += counts.earned;
      possible += counts.possible;
    }
    return {
      id: r.id,
      title: r.title,
      notebookId: r.notebook_id,
      dueAt: r.due_at,
      grading: r.grading,
      pointsMax: r.points_max,
      status: r.status ?? "not_started",
      submittedAt: r.submitted_at,
      returnedAt: r.returned_at,
      grade: released
        ? {
            points: r.grade_points,
            letter: r.grade_letter,
            complete: r.grade_complete,
            feedback: r.feedback ?? "",
          }
        : null,
    };
  });

  return c.json({
    className: cls?.name ?? "",
    accentColor: cls?.accent_color ?? "#2E7D6B",
    assignments,
    totals: possible > 0
      ? { earned: Math.round(earned * 10) / 10, possible, percent: Math.round((earned / possible) * 100) }
      : null,
  });
}));

app.get("/api/classes/:id/gradebook.csv", handler(async (c) => {
  const classId = param(c, "id");
  await requireClassTeacher(c, classId);
  const cls = await db.prepare(`SELECT name FROM classes WHERE id = ?`).bind(classId).first<any>();
  const assignments = await db
    .prepare(`SELECT id, title, grading, points_max FROM assignments WHERE class_id = ? AND status = 'active' ORDER BY COALESCE(due_at, created_at)`)
    .bind(classId)
    .all<any>();
  const students = await db
    .prepare(
      `SELECT u.id, u.name, u.email FROM enrollments e JOIN users u ON u.id = e.user_id
        WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'active' ORDER BY u.name`,
    )
    .bind(classId)
    .all<any>();
  const subs = await db
    .prepare(
      `SELECT s.assignment_id, s.student_id, s.grade_points, s.grade_letter, s.grade_complete, s.excused
         FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.class_id = ?`,
    )
    .bind(classId)
    .all<any>();

  const key = (aid: string, sid: string) => `${aid}:${sid}`;
  const map = new Map<string, any>();
  for (const s of subs.results ?? []) map.set(key(s.assignment_id, s.student_id), s);

  const esc = (v: any) => {
    let s = v === null || v === undefined ? "" : String(v);
    // A cell that starts like a formula is run by a spreadsheet; names and
    // titles come from people, so they're made plain text first.
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const header = ["Student", "Email", "Average %", ...(assignments.results ?? []).map((a: any) =>
    a.grading === "points" ? `${a.title} (/${a.points_max})` : a.title)];
  const lines = [header.map(esc).join(",")];
  for (const st of students.results ?? []) {
    let earned = 0;
    let possible = 0;
    for (const a of assignments.results ?? []) {
      const s = map.get(key(a.id, st.id));
      const counts = s && gradeContribution({ grading: a.grading, pointsMax: a.points_max, points: s.grade_points, letter: s.grade_letter, complete: s.grade_complete });
      if (counts) { earned += counts.earned; possible += counts.possible; }
    }
    const row = [st.name, st.email, possible ? Math.round((earned / possible) * 1000) / 10 : ""];
    for (const a of assignments.results ?? []) {
      const s = map.get(key(a.id, st.id));
      let cell = "";
      if (s?.excused) cell = "Excused";
      else if (s) {
        if (a.grading === "points") cell = s.grade_points ?? "";
        else if (a.grading === "letter") cell = s.grade_letter ?? "";
        else if (a.grading === "complete") cell = s.grade_complete === null ? "" : s.grade_complete ? "Complete" : "Incomplete";
      }
      row.push(cell);
    }
    lines.push(row.map(esc).join(","));
  }

  const filename = `${(cls?.name ?? "class").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-gradebook.csv`;
  return new Response(lines.join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}));

/** Every assignment across the classes this teacher runs — the top-level view. */
app.get("/api/my/teaching", handler(async (c) => {
  const user = await requireUser(c);
  const rows = await db
    .prepare(
      `SELECT a.*, c.name AS class_name, c.accent_color, c.emoji AS class_emoji,
              n.title AS notebook_title, n.accent_color AS notebook_color,
              n.cover_key IS NOT NULL AS notebook_has_cover,
              (SELECT SUM(CASE WHEN submitted_at IS NOT NULL THEN 1 ELSE 0 END) FROM submissions WHERE assignment_id = a.id) AS s_submitted,
              (SELECT SUM(CASE WHEN status = 'returned' THEN 1 ELSE 0 END) FROM submissions WHERE assignment_id = a.id) AS s_returned,
              (SELECT SUM(CASE WHEN graded_at IS NOT NULL THEN 1 ELSE 0 END) FROM submissions WHERE assignment_id = a.id) AS s_graded,
              (SELECT COUNT(*) FROM submissions WHERE assignment_id = a.id AND excused = 0) AS s_total
         FROM assignments a
         JOIN classes c ON c.id = a.class_id
         JOIN notebooks n ON n.id = a.notebook_id
         LEFT JOIN enrollments e ON e.class_id = c.id AND e.user_id = ? AND e.role = 'teacher' AND e.status = 'active'
        WHERE c.archived = 0 AND (c.owner_id = ? OR e.id IS NOT NULL)
        ORDER BY COALESCE(a.due_at, a.created_at) DESC`,
    )
    .bind(user.id, user.id)
    .all<any>();

  const assignments = [];
  for (const a of rows.results ?? []) {
    const counts = { submitted: a.s_submitted, returned: a.s_returned, graded: a.s_graded, total: a.s_total };
    assignments.push({
      id: a.id, title: a.title, classId: a.class_id, className: a.class_name,
      accentColor: a.accent_color, classEmoji: a.class_emoji ?? "",
      notebookId: a.notebook_id, notebookTitle: a.notebook_title,
      notebookColor: a.notebook_color ?? "#2E7D6B", notebookHasCover: !!a.notebook_has_cover,
      pageCount: JSON.parse(a.page_ids || "[]").length,
      dueAt: a.due_at, releaseAt: a.release_at, grading: a.grading, pointsMax: a.points_max,
      status: a.status,
      submitted: counts?.submitted ?? 0, returned: counts?.returned ?? 0,
      graded: counts?.graded ?? 0, total: counts?.total ?? 0,
      googleCourseworkId: a.google_coursework_id ?? null,
      googleCourseworkLink: a.google_coursework_link ?? null,
    });
  }
  return c.json({ assignments });
}));

/** Everything on the signed-in student's plate, across all classes. */
app.get("/api/my/assignments", handler(async (c) => {
  const user = await requireUser(c);
  const rows = await db
    .prepare(
      `SELECT a.*, c.name AS class_name, c.accent_color, c.emoji AS class_emoji,
              n.title AS notebook_title, n.accent_color AS notebook_color,
              ms.status AS my_status, ms.grade_points AS my_points, ms.grade_letter AS my_letter,
              ms.grade_complete AS my_complete, ms.feedback AS my_feedback, ms.returned_at AS my_returned_at,
              ms.due_override AS my_due
         FROM assignments a
         JOIN classes c ON c.id = a.class_id
         JOIN enrollments e ON e.class_id = c.id AND e.user_id = ? AND e.status = 'active' AND e.role = 'student'
         JOIN notebooks n ON n.id = a.notebook_id
         LEFT JOIN submissions ms ON ms.assignment_id = a.id AND ms.student_id = e.user_id
        WHERE a.status = 'active' AND n.status = 'published'
          AND (a.release_at IS NULL OR a.release_at <= datetime('now')) AND c.archived = 0
          AND COALESCE(ms.excused, 0) = 0
        ORDER BY COALESCE(a.due_at, a.created_at)`,
    )
    .bind(user.id)
    .all<any>();

  const out = [];
  for (const a of rows.results ?? []) {
    const sub = a.my_status == null && a.my_returned_at == null ? null : {
      status: a.my_status, returned_at: a.my_returned_at,
      grade_points: a.my_points, grade_letter: a.my_letter, grade_complete: a.my_complete,
    };
    const pageIds: string[] = JSON.parse(a.page_ids || "[]");
    out.push({
      id: a.id, title: a.title, classId: a.class_id, className: a.class_name,
      accentColor: a.accent_color, classEmoji: a.class_emoji ?? "",
      notebookId: a.notebook_id, notebookTitle: a.notebook_title,
      notebookColor: a.notebook_color ?? "#2E7D6B",
      dueAt: a.my_due || a.due_at, grading: a.grading, pointsMax: a.points_max,
      total: pageIds.length,
      status: sub?.status ?? "not_started",
      grade: sub?.returned_at ? { points: sub.grade_points, letter: sub.grade_letter, complete: sub.grade_complete } : null,
    });
  }
  return c.json({ assignments: out });
}));
