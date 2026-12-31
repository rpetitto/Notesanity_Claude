import { withoutPhotoDetails } from "../lib/photo";
import { app, db, storage } from "../platform";
import {
  fileHeaders, handler, now, uid, SQL_UUID, requireUser, requireTeacher, requireClassTeacher, requireClassMember, findUserInOrg, HttpError, param,
  orgForDomain, roleForDomain, PUBLIC_MAIL_DOMAINS, throttle,} from "../lib/session";


/**
 * Whether a teacher may make an account ahead of time for this address.
 *
 * Accounts are found by email at sign-in, so an account made here decides
 * which school the person lands in for good. An address on another school's
 * domain is never made here — otherwise anyone who signs up as a teacher
 * could claim a district's students before the district did. The reply is
 * the same whether or not the person already has an account somewhere, so
 * this can't be used to find out who does.
 */
const NOT_HERE = "That address can't be added to this school's classes.";
async function addressBelongsElsewhere(email: string, orgId: string): Promise<boolean> {
  const domain = email.split("@")[1] ?? "";
  const school = await orgForDomain(domain);
  return !!school && school.id !== orgId;
}
import { queueMail } from "../lib/mailqueue";
import { CLASS_FULL_FOR_STUDENT, CLASS_FULL_FOR_TEACHER, studentRoom } from "../lib/plans";
import { HAS_INK_BYTES } from "../lib/ink";
import { deleteNotebookCascade } from "./notebooks";

/** Where the invite should point people — this deployment, whatever it is. */
function appOrigin(c: any): string {
  const url = new URL(c.req.url);
  return `${url.protocol}//${url.host}`;
}

// Ambiguous characters (0/O, 1/I/L) omitted so codes are easy to read aloud in class.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function makeJoinCode() {
  let out = "";
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  for (let i = 0; i < 6; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

async function uniqueJoinCode(): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const code = makeJoinCode();
    const clash = await db.prepare(`SELECT id FROM classes WHERE join_code = ?`).bind(code).first();
    if (!clash) return code;
  }
  throw new HttpError(500, "Could not allocate a join code");
}

/**
 * Provision this student's instance of every published notebook in the class, and
 * flag the enrollment so the teacher gets the assignment-backfill prompt.
 */
async function provisionForStudent(classId: string, studentId: string) {
  await db.batch(provisionStatements(classId, studentId));
}

/**
 * The statements behind `provisionForStudent`, for a caller that sends them
 * with its own writes. Only the teacher's own notebooks are pushed out. A
 * student-made notebook lives in the class but is not part of it: nobody else
 * gets a copy. Two statements whatever the number of notebooks — the first
 * morning of a term is every student in the school joining at once.
 */
function provisionStatements(classId: string, studentId: string): D1PreparedStatement[] {
  const stamp = now();
  return [
    db.prepare(
      `INSERT OR IGNORE INTO instances (id, notebook_id, class_id, student_id, created_at)
       SELECT ${SQL_UUID}, n.id, ?, ?, ?
         FROM notebooks n
        WHERE n.class_id = ? AND n.status = 'published' AND n.kind = 'class' AND n.archived = 0`,
    ).bind(classId, studentId, stamp, classId),
    db.prepare(
      `UPDATE enrollments SET backfill_pending = 1
        WHERE class_id = ? AND user_id = ?
          AND EXISTS (SELECT 1 FROM assignments WHERE class_id = ? AND status = 'active')`,
    ).bind(classId, studentId, classId),
  ];
}

/** Classes I teach or am enrolled in, with student counts. */
app.get("/api/classes", handler(async (c) => {
  const user = await requireUser(c);
  // An archived class doesn't vanish for the people who were in it — it moves
  // to a shelf they can still reach, read-only. `?archived=1` is that shelf.
  const wantArchived = c.req.query("archived") === "1";
  const rows = await db
    .prepare(
      // Positional `?` only — the D1 driver rejects numbered (?1) placeholders.
      `SELECT c.*, c.cover_key IS NOT NULL AS has_cover,
              (SELECT COUNT(*) FROM enrollments e2
                WHERE e2.class_id = c.id AND e2.role = 'student' AND e2.status = 'active') AS student_count,
              (SELECT COUNT(*) FROM notebooks n WHERE n.class_id = c.id) AS notebook_count,
              CASE WHEN c.owner_id = ? THEN 'teacher' ELSE COALESCE(e.role, 'student') END AS my_role
         FROM classes c
         LEFT JOIN enrollments e ON e.class_id = c.id AND e.user_id = ? AND e.status = 'active'
        WHERE c.archived = ? AND (c.owner_id = ? OR e.id IS NOT NULL)
        ORDER BY ${wantArchived ? "c.archived_at DESC" : "c.created_at DESC"}`,
    )
    .bind(user.id, user.id, wantArchived ? 1 : 0, user.id)
    .all();
  // How many a class lost to the age rule is for its teacher (the People tab), not its students.
  return c.json({ classes: (rows.results ?? []).map(({ too_young: _young, ...cls }: any) => cls) });
}));

app.post("/api/classes", handler(async (c) => {
  const user = await requireTeacher(c);
  const body = await c.req.json<{ name: string; section?: string; accentColor?: string }>();
  if (body.accentColor && !/^#[0-9A-Fa-f]{6}$/.test(body.accentColor)) throw new HttpError(400, "Invalid color");
  if (!body.name?.trim()) throw new HttpError(400, "Class name is required");
  const id = uid();
  await db
    .prepare(
      `INSERT INTO classes (id, org_id, owner_id, name, section, source, join_code, accent_color, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?)`,
    )
    .bind(
      id, user.org_id, user.id, body.name.trim(), body.section?.trim() ?? "",
      await uniqueJoinCode(), body.accentColor ?? "#2E7D6B", now(), now(),
    )
    .run();
  const cls = await db.prepare(`SELECT * FROM classes WHERE id = ?`).bind(id).first();
  return c.json({ class: cls });
}));

/**
 * Create (or refresh) a class from Google Classroom. The browser holds the
 * Classroom OAuth token and posts the course + roster here, so the Worker never
 * needs Google credentials of its own.
 */
app.post("/api/classes/import-classroom", handler(async (c) => {
  const user = await requireTeacher(c);
  const body = await c.req.json<{
    courseId: string; name: string; section?: string;
    // Classroom carries these two across; level, year and subject have no API
    // field to come from, so they stay the teacher's to fill in afterwards.
    description?: string; room?: string;
    students: { email: string; name: string; photoUrl?: string }[];
  }>();
  if (!body.courseId || !body.name) throw new HttpError(400, "Course id and name are required");

  let cls = await db
    .prepare(`SELECT * FROM classes WHERE google_course_id = ? AND owner_id = ?`)
    .bind(body.courseId, user.id)
    .first<any>();

  if (!cls) {
    const id = uid();
    await db
      .prepare(
        `INSERT INTO classes (id, org_id, owner_id, name, section, description, room, source,
                              google_course_id, join_code, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'classroom', ?, ?, ?, ?)`,
      )
      .bind(
        id, user.org_id, user.id, body.name, body.section ?? "",
        (body.description ?? "").trim().slice(0, 2000), (body.room ?? "").trim().slice(0, 200),
        body.courseId, await uniqueJoinCode(), now(), now(),
      )
      .run();
    cls = await db.prepare(`SELECT * FROM classes WHERE id = ?`).bind(id).first<any>();
  }

  let added = 0;
  let room = await studentRoom(cls.id);
  // In a teacher's own space a student may turn out to be a child, whose picture we don't keep.
  const solo = !!user.org_solo;
  const skipped: { email: string; reason: string }[] = [];
  for (const s of body.students ?? []) {
    const email = s.email?.toLowerCase();
    if (!email) continue;
    const existingAnywhere = await db.prepare(`SELECT id FROM users WHERE email = ?`).bind(email).first<any>();
    let student = await findUserInOrg(email, user.org_id);
    if (!student && (existingAnywhere || (await addressBelongsElsewhere(email, user.org_id)))) {
      skipped.push({ email, reason: NOT_HERE });
      continue;
    }
    // A full class on the Free plan takes nobody new; someone already in it
    // is fine. Checked before an account is made, so a skipped address
    // leaves nothing behind.
    if (room !== null && room < 1) {
      const already = student
        ? await db.prepare(`SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'active'`).bind(cls.id, student.id).first()
        : null;
      if (!already) {
        skipped.push({ email, reason: CLASS_FULL_FOR_TEACHER });
        continue;
      }
    }
    if (!student) {
      // Pre-create the account so the roster is complete before they ever sign in.
      const sid = uid();
      await db
        .prepare(
          `INSERT INTO users (id, org_id, email, name, picture, role, is_admin, created_at)
           VALUES (?, ?, ?, ?, ?, 'student', 0, ?)`,
        )
        .bind(sid, user.org_id, email, s.name || email, solo ? null : s.photoUrl ?? null, now())
        .run();
      student = { id: sid } as any;
    }
    const existing = await db
      .prepare(`SELECT id FROM enrollments WHERE class_id = ? AND user_id = ?`)
      .bind(cls.id, student!.id)
      .first();
    if (!existing) {
      await db
        .prepare(`INSERT INTO enrollments (id, class_id, user_id, role, status, created_at) VALUES (?, ?, ?, 'student', 'active', ?)`)
        .bind(uid(), cls.id, student!.id, now())
        .run();
      await provisionForStudent(cls.id, student!.id);
      added++;
      if (room !== null) room--;
    }
  }
  // Students new to a class that already has work wait on the backfill prompt;
  // the client takes the teacher straight to it.
  const pending = added
    ? await db
        .prepare(`SELECT COUNT(*) AS n FROM enrollments WHERE class_id = ? AND role = 'student' AND status = 'active' AND backfill_pending = 1`)
        .bind(cls.id)
        .first<{ n: number }>()
    : null;
  return c.json({ class: cls, added, skipped, backfillPending: pending?.n ?? 0 });
}));

app.get("/api/classes/:id", handler(async (c) => {
  const classId = param(c, "id");
  const { user, isTeacher } = await requireClassMember(c, classId);
  const cls = await db.prepare(`SELECT * FROM classes WHERE id = ?`).bind(classId).first<any>();
  const roster = await db
    .prepare(
      `SELECT u.id, u.email, u.name, u.picture, e.role, e.status, e.backfill_pending, e.created_at AS joined_at,
              u.under_13_at IS NOT NULL AND u.age_ok_at IS NOT NULL AS under_13
         FROM enrollments e JOIN users u ON u.id = e.user_id
        WHERE e.class_id = ? AND e.status = 'active' AND e.role = 'student'
        ORDER BY u.name`,
    )
    .bind(classId)
    .all();
  const notebooks = await db
    .prepare(
      `SELECT n.id, n.title, n.status, n.page_count, n.updated_at, n.kind, n.owner_id, n.archived, n.retracted_at, n.last_published_at,
              u.name AS owner_name,
              n.accent_color, n.cover_key IS NOT NULL AS has_cover,
              p.id AS first_page_id, p.asset_key AS first_asset_key,
              p.source_index AS first_source_index, p.width AS first_width, p.height AS first_height,
              p.pattern AS first_pattern, p.pattern_color AS first_pattern_color
         FROM notebooks n
         LEFT JOIN users u ON u.id = n.owner_id
         LEFT JOIN pages p ON p.id = (
           SELECT id FROM pages WHERE notebook_id = n.id AND archived = 0 ORDER BY seq LIMIT 1
         )
        WHERE n.class_id = ?
          -- A student's own notebook is theirs and their teacher's to see;
          -- classmates never see each other's.
          AND (n.kind = 'class' OR ? = 1 OR n.owner_id = ?)
          -- And a class notebook still in draft belongs to the teacher alone
          -- until they publish it. A student's own notebook has no draft state
          -- to be in, so this only ever hides the teacher's unfinished work.
          AND (? = 1 OR n.kind <> 'class' OR n.status = 'published')
          -- An archived notebook is put away for the class; the teacher still
          -- sees it, flagged, so there is somewhere to bring it back from.
          AND (? = 1 OR n.archived = 0)
        ORDER BY n.created_at DESC`,
    )
    .bind(classId, isTeacher ? 1 : 0, user.id, isTeacher ? 1 : 0, isTeacher ? 1 : 0)
    .all();

  const teachers = await db
    .prepare(
      `SELECT u.id, u.email, u.name, u.picture,
              CASE WHEN u.id = ? THEN 1 ELSE 0 END AS is_owner
         FROM users u
        WHERE u.id = ?
        UNION
       SELECT u.id, u.email, u.name, u.picture, 0 AS is_owner
         FROM enrollments e JOIN users u ON u.id = e.user_id
        WHERE e.class_id = ? AND e.role = 'teacher' AND e.status = 'active'`,
    )
    .bind(cls.owner_id, cls.owner_id, classId)
    .all();
  return c.json({
    // The raw row minus what a student must not have: the code (so rotating
    // it after a leak actually works) and storage keys.
    class: (({ join_code: _code, cover_key: _cover, too_young: _young, ...safe }) => ({
      ...safe, hasCover: !!cls.cover_key, joinCode: isTeacher ? cls.join_code : undefined, tooYoung: isTeacher ? cls.too_young : undefined,
    }))(cls),
    myRole: isTeacher ? "teacher" : "student",
    roster: isTeacher ? roster.results ?? [] : [],
    teachers: teachers.results ?? [],
    notebooks: notebooks.results ?? [],
    me: { id: user.id },
  });
}));

/** The teacher has read that a student couldn't join because no parent agreed. */
app.post("/api/classes/:id/too-young-seen", handler(async (c) => {
  const classId = param(c, "id");
  await requireClassTeacher(c, classId);
  await db.prepare(`UPDATE classes SET too_young = 0 WHERE id = ?`).bind(classId).run();
  return c.json({ ok: true });
}));

app.patch("/api/classes/:id", handler(async (c) => {
  const classId = param(c, "id");
  await requireClassTeacher(c, classId);
  const body = await c.req.json<{
    name?: string; section?: string; accentColor?: string; archived?: boolean;
    emoji?: string; clearCover?: boolean;
    // What's on the whiteboard anyway. All optional, all free text: a "level"
    // is Year 9 in one country, 8th grade in another, and Foundation in a
    // third, and a dropdown that fits one of them is wrong for the other two.
    description?: string; room?: string; level?: string; year?: string; subject?: string;
  }>();
  const cls = await db.prepare(`SELECT * FROM classes WHERE id = ?`).bind(classId).first<any>();
  if (body.accentColor && !/^#[0-9A-Fa-f]{6}$/.test(body.accentColor)) throw new HttpError(400, "Invalid color");
  // One or two glyphs: enough for any emoji (including ZWJ sequences) without
  // letting the badge become a text field.
  const emoji = body.emoji === undefined ? cls.emoji : Array.from(body.emoji).slice(0, 3).join("");

  const archived = body.archived === undefined ? cls.archived : body.archived ? 1 : 0;
  const text = (v: string | undefined, fallback: string, limit = 200) =>
    v === undefined ? fallback : v.trim().slice(0, limit);

  await db
    .prepare(
      `UPDATE classes SET name = ?, section = ?, accent_color = ?, archived = ?, archived_at = ?,
              emoji = ?, cover_key = ?, description = ?, room = ?, level = ?, year = ?, subject = ?,
              updated_at = ?
        WHERE id = ?`,
    )
    .bind(
      body.name ?? cls.name, body.section ?? cls.section, body.accentColor ?? cls.accent_color,
      archived,
      // Stamped on the way in and cleared on the way out, so a student's
      // archive can be ordered by when a class left their list.
      archived ? (cls.archived_at ?? now()) : null,
      emoji ?? "", body.clearCover ? null : cls.cover_key,
      text(body.description, cls.description ?? "", 2000),
      text(body.room, cls.room ?? ""),
      text(body.level, cls.level ?? ""),
      text(body.year, cls.year ?? ""),
      text(body.subject, cls.subject ?? ""),
      now(), classId,
    )
    .run();
  return c.json({ ok: true });
}));

/**
 * Delete a class outright.
 *
 * Everything in it goes: notebooks, the student copies inside them, every
 * stroke, the assignments and the grades. There is no undo and nothing left to
 * appeal to, which is why archiving sits next to it everywhere this is offered
 * and why this refuses unless the caller spells the class name back.
 */
app.delete("/api/classes/:id", handler(async (c) => {
  const classId = param(c, "id");
  const user = await requireClassTeacher(c, classId);
  const cls = await db.prepare(`SELECT * FROM classes WHERE id = ?`).bind(classId).first<any>();
  if (!cls) throw new HttpError(404, "Class not found");
  // Deleting takes every notebook, submission and grade with it, so it's the
  // owner's call (or their school admin's), never a co-teacher's.
  if (cls.owner_id !== user.id && !(user.is_admin && user.org_id === cls.org_id)) {
    throw new HttpError(403, "Only the teacher who owns this class can delete it.");
  }

  const confirm = (c.req.query("confirm") ?? "").trim();
  if (confirm.toLowerCase() !== String(cls.name).trim().toLowerCase()) {
    throw new HttpError(400, `Type the class name exactly — "${cls.name}" — to delete it.`);
  }

  const notebooks = await db
    .prepare(`SELECT id FROM notebooks WHERE class_id = ?`)
    .bind(classId)
    .all<{ id: string }>();
  for (const nb of notebooks.results ?? []) await deleteNotebookCascade(nb.id);

  const assignments = await db
    .prepare(`SELECT id FROM assignments WHERE class_id = ?`)
    .bind(classId)
    .all<{ id: string }>();
  for (const a of assignments.results ?? []) {
    await db.prepare(`DELETE FROM submissions WHERE assignment_id = ?`).bind(a.id).run();
  }
  await db.prepare(`DELETE FROM assignments WHERE class_id = ?`).bind(classId).run();
  await db.prepare(`DELETE FROM enrollments WHERE class_id = ?`).bind(classId).run();
  await db.prepare(`DELETE FROM classes WHERE id = ?`).bind(classId).run();
  return c.json({ ok: true });
}));

const MAX_CLASS_COVER_BYTES = 4 * 1024 * 1024;

/** Featured image for the class tile and header. */
app.post("/api/classes/:id/cover", handler(async (c) => {
  const classId = param(c, "id");
  await requireClassTeacher(c, classId);
  const form = await c.req.parseBody();
  const file = form["file"] as File | undefined;
  if (!file) throw new HttpError(400, "No image uploaded");
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
    throw new HttpError(400, "Featured image must be a PNG, JPEG, WebP or GIF");
  }
  if (file.size > MAX_CLASS_COVER_BYTES) throw new HttpError(413, "Images are limited to 4MB");

  const key = `classes/${classId}/cover-${uid()}`;
  await storage.put(key, withoutPhotoDetails(await file.arrayBuffer()), { contentType: file.type });
  await db
    .prepare(`UPDATE classes SET cover_key = ?, updated_at = ? WHERE id = ?`)
    .bind(key, now(), classId)
    .run();
  return c.json({ ok: true, coverKey: key });
}));

app.get("/api/classes/:id/cover", handler(async (c) => {
  const classId = param(c, "id");
  await requireClassMember(c, classId);
  const cls = await db.prepare(`SELECT cover_key FROM classes WHERE id = ?`).bind(classId).first<any>();
  if (!cls?.cover_key) throw new HttpError(404, "No featured image set");
  const obj = await storage.get(cls.cover_key);
  if (!obj) throw new HttpError(404, "Image not found");
  return new Response(await obj.arrayBuffer(), {
    headers: fileHeaders(obj.contentType ?? "image/png", "private, max-age=3600"),
  });
}));

/** Rotate the join code, e.g. after a code leaks outside the class. */
app.post("/api/classes/:id/rotate-code", handler(async (c) => {
  const classId = param(c, "id");
  await requireClassTeacher(c, classId);
  const code = await uniqueJoinCode();
  await db.prepare(`UPDATE classes SET join_code = ?, updated_at = ? WHERE id = ?`).bind(code, now(), classId).run();
  return c.json({ joinCode: code });
}));

/** Student self-enrolls with a 6-character class code. */
app.post("/api/classes/join", handler(async (c) => {
  const user = await requireUser(c);
  const { code } = await c.req.json<{ code: string }>();
  await throttle(c, "strict", "join", user.id);
  return c.json({ class: await joinClass(user, code) });
}));

/** Join (or rejoin) a class by its code — the join route, and signing up with a class code. */
export async function joinClass(user: { id: string; org_id: string }, code: string) {
  const cls = await db
    .prepare(`SELECT * FROM classes WHERE join_code = ? AND archived = 0`)
    .bind((code ?? "").trim().toUpperCase())
    .first<any>();
  // A real code at another school gets the same answer as a wrong one, so
  // guessing can't find live codes anywhere.
  if (!cls || cls.org_id !== user.org_id) throw new HttpError(404, "No class matches that code");
  if (cls.owner_id === user.id) throw new HttpError(400, "You already teach this class");
  const room = await studentRoom(cls.id);
  if (room !== null && room < 1) {
    const already = await db
      .prepare(`SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'active'`)
      .bind(cls.id, user.id)
      .first();
    if (!already) throw new HttpError(403, CLASS_FULL_FOR_STUDENT);
  }

  // A co-teacher who was taken off the class doesn't get back on with the
  // code they still remember — only the class's teacher can add them again.
  const previous = await db
    .prepare(`SELECT role, status FROM enrollments WHERE class_id = ? AND user_id = ?`)
    .bind(cls.id, user.id)
    .first<{ role: string; status: string }>();
  if (previous && previous.role === "teacher" && previous.status !== "active") {
    throw new HttpError(403, "You were removed as a teacher of this class. Ask its teacher to add you back.");
  }

  // Join (or rejoin) and get every published notebook, in one batch. An
  // existing enrollment keeps its role and is only made active again.
  await db.batch([
    db.prepare(
      `INSERT INTO enrollments (id, class_id, user_id, role, status, created_at) VALUES (?, ?, ?, 'student', 'active', ?)
       ON CONFLICT(class_id, user_id) DO UPDATE SET status = 'active'`,
    ).bind(uid(), cls.id, user.id, now()),
    ...provisionStatements(cls.id, user.id),
  ]);
  return { id: cls.id as string, name: cls.name as string };
}

/** Invite students by email — creates placeholder accounts they claim on first sign-in. */
app.post("/api/classes/:id/invite", handler(async (c) => {
  const classId = param(c, "id");
  const teacher = await requireClassTeacher(c, classId);
  const { emails } = await c.req.json<{ emails: string[] }>();
  // A bare string here would be iterated character by character, and any stray
  // "@" would pass a contains-check and create a user called "@".
  if (!Array.isArray(emails)) throw new HttpError(400, "Send a list of email addresses");
  const cls = await db.prepare(`SELECT name FROM classes WHERE id = ?`).bind(classId).first<any>();
  if (!cls) throw new HttpError(404, "Class not found");
  let added = 0;
  let room = await studentRoom(classId);
  const skipped: { email: string; reason: string }[] = [];
  for (const raw of emails) {
    const email = String(raw ?? "").trim().toLowerCase();
    // Something before the @, something after, and a dot in the domain.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
    const existingAnywhere = await db.prepare(`SELECT id FROM users WHERE email = ?`).bind(email).first<any>();
    let student = await findUserInOrg(email, teacher.org_id);
    if (!student && (existingAnywhere || (await addressBelongsElsewhere(email, teacher.org_id)))) {
      skipped.push({ email, reason: NOT_HERE });
      continue;
    }
    // A full class on the Free plan takes nobody new; someone already in it
    // is fine. Checked before an account is made, so a skipped address
    // leaves nothing behind.
    if (room !== null && room < 1) {
      const already = student
        ? await db.prepare(`SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'active'`).bind(classId, student.id).first()
        : null;
      if (!already) {
        skipped.push({ email, reason: CLASS_FULL_FOR_TEACHER });
        continue;
      }
    }
    if (!student) {
      const sid = uid();
      await db
        .prepare(`INSERT INTO users (id, org_id, email, name, role, is_admin, created_at) VALUES (?, ?, ?, ?, 'student', 0, ?)`)
        .bind(sid, teacher.org_id, email, email, now())
        .run();
      student = { id: sid } as any;
    }
    const exists = await db
      .prepare(`SELECT id FROM enrollments WHERE class_id = ? AND user_id = ?`)
      .bind(classId, student!.id)
      .first();
    if (!exists) {
      await db
        .prepare(`INSERT INTO enrollments (id, class_id, user_id, role, status, created_at) VALUES (?, ?, ?, 'student', 'active', ?)`)
        .bind(uid(), classId, student!.id, now())
        .run();
      await provisionForStudent(classId, student!.id);
      if (room !== null) room--;

      /*
       * Tell them. Inviting used to create the account and the enrolment in
       * silence, so a student sat waiting for a notification that was never
       * written, let alone sent.
       *
       * No sign-in token in the link: those last twenty minutes, and an invite
       * is read whenever the person next opens their mail. They land on the
       * sign-in page and use whichever method they already have.
       */
      await queueMail({
        address: email,
        kind: "invite",
        orgId: teacher.org_id,
        subject: `${teacher.name} added you to ${cls.name} on Notesanity`,
        content: {
          preheader: `You've been added to ${cls.name}. Sign in to see your work.`,
          heading: `You're in ${cls.name}`,
          body: [
            `${teacher.name} added you to ${cls.name} on Notesanity, where you'll find the notebooks and assignments for this class.`,
            "Sign in with the same school account you use elsewhere.",
          ],
          action: { label: "Open Notesanity", url: appOrigin(c) },
          note: "If you weren't expecting this, you can ignore it — nothing happens until you sign in.",
        },
      });
      added++;
    }
  }
  // Queued, not sent: the platform allows three sends a minute, so a whole
  // class goes out over the next few minutes rather than mostly vanishing.
  return c.json({ added, invitesQueued: added, skipped });
}));

/**
 * Add co-teachers by email. A co-teacher gets the same rights over the class as
 * the owner — building notebooks, grading, managing the roster — but the owner
 * can't be removed, so a class always has someone responsible for it.
 */
app.post("/api/classes/:id/teachers", handler(async (c) => {
  const classId = param(c, "id");
  const teacher = await requireClassTeacher(c, classId);
  const { emails } = await c.req.json<{ emails: string[] }>();
  if (!Array.isArray(emails)) throw new HttpError(400, "Send a list of email addresses");
  const added: string[] = [];
  const skipped: { email: string; reason: string }[] = [];
  const org = await db.prepare(`SELECT * FROM orgs WHERE id = ?`).bind(teacher.org_id).first<any>();

  for (const raw of emails) {
    const email = String(raw ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;

    const existingAnywhere = await db.prepare(`SELECT id FROM users WHERE email = ?`).bind(email).first<any>();
    let person = await findUserInOrg(email, teacher.org_id);
    if (!person && (existingAnywhere || (await addressBelongsElsewhere(email, teacher.org_id)))) {
      skipped.push({ email, reason: NOT_HERE });
      continue;
    }
    // A teacher account is only made for an address that could be a teacher
    // here: a personal one, or the school's own that isn't a student address.
    const domain = email.split("@")[1] ?? "";
    if (!person && org && !PUBLIC_MAIL_DOMAINS.has(domain) && roleForDomain(org, domain) === "student") {
      skipped.push({ email, reason: "That's a student address at your school — an admin can make someone a teacher under People." });
      continue;
    }
    if (person && person.role !== "teacher") {
      skipped.push({ email, reason: person.role === "student"
        ? "That account is a student — an admin can change their role in Settings."
        : "That account isn't a teacher account yet — an admin can change it under People." });
      continue;
    }
    if (!person) {
      // Pre-create so they're a co-teacher the moment they first sign in.
      const pid = uid();
      await db
        .prepare(`INSERT INTO users (id, org_id, email, name, role, is_admin, created_at) VALUES (?, ?, ?, ?, 'teacher', 0, ?)`)
        .bind(pid, teacher.org_id, email, email, now())
        .run();
      person = { id: pid, role: "teacher" } as any;
    }

    const cls = await db.prepare(`SELECT owner_id FROM classes WHERE id = ?`).bind(classId).first<any>();
    if (cls?.owner_id === person!.id) { skipped.push({ email, reason: "Already the class owner" }); continue; }

    const existing = await db
      .prepare(`SELECT id, role FROM enrollments WHERE class_id = ? AND user_id = ?`)
      .bind(classId, person!.id)
      .first<any>();
    if (existing) {
      await db
        .prepare(`UPDATE enrollments SET role = 'teacher', status = 'active' WHERE id = ?`)
        .bind(existing.id)
        .run();
    } else {
      await db
        .prepare(`INSERT INTO enrollments (id, class_id, user_id, role, status, created_at) VALUES (?, ?, ?, 'teacher', 'active', ?)`)
        .bind(uid(), classId, person!.id, now())
        .run();
    }
    added.push(email);
  }
  return c.json({ added: added.length, skipped });
}));

app.delete("/api/classes/:id/teachers/:userId", handler(async (c) => {
  const classId = param(c, "id");
  await requireClassTeacher(c, classId);
  const userId = param(c, "userId");
  const cls = await db.prepare(`SELECT owner_id FROM classes WHERE id = ?`).bind(classId).first<any>();
  if (cls?.owner_id === userId) throw new HttpError(400, "The class owner can't be removed");
  await db
    .prepare(`UPDATE enrollments SET status = 'removed' WHERE class_id = ? AND user_id = ? AND role = 'teacher'`)
    .bind(classId, userId)
    .run();
  return c.json({ ok: true });
}));

/**
 * One student's notebooks in this class, for a teacher browsing their work
 * outside of any particular assignment.
 */
app.get("/api/classes/:id/students/:studentId/notebooks", handler(async (c) => {
  const classId = param(c, "id");
  await requireClassTeacher(c, classId);
  const studentId = param(c, "studentId");

  const student = await db
    .prepare(
      `SELECT u.id, u.name, u.email, u.picture FROM users u
         JOIN enrollments e ON e.user_id = u.id
        WHERE u.id = ? AND e.class_id = ? AND e.status = 'active'`,
    )
    .bind(studentId, classId)
    .first();
  if (!student) throw new HttpError(404, "That student isn't in this class");

  const notebooks = await db
    .prepare(
      `SELECT n.id, n.title, n.page_count, n.updated_at, n.accent_color,
              n.cover_key IS NOT NULL AS has_cover,
              p.asset_key AS first_asset_key, p.source_index AS first_source_index,
              p.width AS first_width, p.height AS first_height,
              p.pattern AS first_pattern, p.pattern_color AS first_pattern_color,
              (SELECT COUNT(DISTINCT l.page_id) FROM layers l
                 JOIN instances i ON i.id = l.instance_id
                WHERE i.notebook_id = n.id AND i.student_id = ?
                  AND l.kind = 'student' AND l.byte_length > ${HAS_INK_BYTES}) AS pages_worked,
              (SELECT MAX(l.updated_at) FROM layers l
                 JOIN instances i ON i.id = l.instance_id
                WHERE i.notebook_id = n.id AND i.student_id = ? AND l.kind = 'student') AS last_worked_at
         FROM notebooks n
         LEFT JOIN pages p ON p.id = (
           SELECT id FROM pages WHERE notebook_id = n.id AND archived = 0 ORDER BY seq LIMIT 1
         )
        WHERE n.class_id = ? AND n.status = 'published'
        ORDER BY n.created_at DESC`,
    )
    .bind(studentId, studentId, classId)
    .all();

  return c.json({ student, notebooks: notebooks.results ?? [] });
}));

app.delete("/api/classes/:id/students/:userId", handler(async (c) => {
  const classId = param(c, "id");
  await requireClassTeacher(c, classId);
  await db
    .prepare(`UPDATE enrollments SET status = 'removed' WHERE class_id = ? AND user_id = ?`)
    .bind(classId, param(c, "userId"))
    .run();
  return c.json({ ok: true });
}));

/**
 * Late-enrollment backfill. Lists students who joined after assignments already
 * existed, plus the class's active assignments a teacher can hold them to.
 */
app.get("/api/classes/:id/backfill", handler(async (c) => {
  const classId = param(c, "id");
  await requireClassTeacher(c, classId);
  const [students, assignments] = await db.batch([
    db.prepare(
      `SELECT u.id, u.name, u.email, u.picture, e.created_at AS joined_at
         FROM enrollments e JOIN users u ON u.id = e.user_id
        WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'active' AND e.backfill_pending = 1
        ORDER BY u.name`,
    ).bind(classId),
    db.prepare(
      `SELECT a.id, a.title, a.due_at, a.release_at, a.grading, a.points_max
         FROM assignments a JOIN notebooks n ON n.id = a.notebook_id
        WHERE a.class_id = ? AND a.status = 'active' AND n.status = 'published'
        ORDER BY COALESCE(a.due_at, a.created_at) DESC`,
    ).bind(classId),
  ]);
  return c.json({ students: students.results ?? [], assignments: assignments.results ?? [] });
}));

/**
 * Settle the backfill for one or more late joiners at once.
 *
 * Ticked assignments are theirs: a submission row, and — when the teacher gives
 * one — a new due date for any whose class date falls before it, so a student
 * who arrived in week six isn't "missing" from day one. Unticked assignments
 * are excused for them: out of their lists and not counted as missing. Work
 * they've already started or handed in is never excused. `skip` clears the
 * prompt and changes nothing else.
 */
app.post("/api/classes/:id/backfill", handler(async (c) => {
  const classId = param(c, "id");
  await requireClassTeacher(c, classId);
  const body = await c.req.json<{
    studentId?: string; studentIds?: string[]; assignmentIds?: string[];
    dueAt?: string | null; skip?: boolean;
  }>();
  const asked = (Array.isArray(body.studentIds) ? body.studentIds : body.studentId ? [body.studentId] : [])
    // D1 takes at most 100 bound values a statement; nobody adds 90 late joiners at once.
    .map(String).slice(0, 90);
  if (!asked.length) throw new HttpError(400, "Choose at least one student");

  const marks = asked.map(() => "?").join(",");
  const enrolled = await db
    .prepare(
      `SELECT user_id FROM enrollments
        WHERE class_id = ? AND role = 'student' AND status = 'active' AND user_id IN (${marks})`,
    )
    .bind(classId, ...asked)
    .all<{ user_id: string }>();
  const studentIds = (enrolled.results ?? []).map((r) => r.user_id);
  if (!studentIds.length) throw new HttpError(404, "Those students aren't in this class");

  let newDue: string | null = null;
  if (body.dueAt) {
    const d = new Date(body.dueAt);
    if (Number.isNaN(d.getTime())) throw new HttpError(400, "That isn't a date");
    newDue = d.toISOString();
  }

  const statements: D1PreparedStatement[] = [];
  let assigned = 0;
  let excused = 0;
  if (!body.skip) {
    const all = await db
      .prepare(`SELECT id, due_at FROM assignments WHERE class_id = ? AND status = 'active'`)
      .bind(classId)
      .all<{ id: string; due_at: string | null }>();
    const chosen = new Set((Array.isArray(body.assignmentIds) ? body.assignmentIds : []).map(String));
    const stamp = now();
    for (const a of all.results ?? []) {
      const take = chosen.has(a.id);
      // Only a date that is earlier than the new one moves; a later class date stays.
      const classDue = a.due_at ? new Date(a.due_at.includes("T") ? a.due_at : a.due_at.replace(" ", "T") + "Z") : null;
      const extend = take && newDue && classDue && classDue.getTime() < new Date(newDue).getTime() ? newDue : null;
      if (take) assigned++;
      else excused++;
      for (const sid of studentIds) {
        if (take) {
          statements.push(
            db.prepare(
              `INSERT INTO submissions (id, assignment_id, student_id, status, due_override, excused, created_at, updated_at)
               VALUES (?, ?, ?, 'not_started', ?, 0, ?, ?)
               ON CONFLICT(assignment_id, student_id) DO UPDATE SET
                 excused = 0,
                 due_override = COALESCE(excluded.due_override, submissions.due_override),
                 updated_at = excluded.updated_at`,
            ).bind(uid(), a.id, sid, extend, stamp, stamp),
          );
        } else {
          statements.push(
            db.prepare(
              `INSERT INTO submissions (id, assignment_id, student_id, status, excused, created_at, updated_at)
               VALUES (?, ?, ?, 'not_started', 1, ?, ?)
               ON CONFLICT(assignment_id, student_id) DO UPDATE SET excused = 1, updated_at = excluded.updated_at
                 WHERE submissions.submitted_at IS NULL AND submissions.graded_at IS NULL`,
            ).bind(uid(), a.id, sid, stamp, stamp),
          );
        }
      }
    }
  }
  statements.push(
    db.prepare(`UPDATE enrollments SET backfill_pending = 0 WHERE class_id = ? AND user_id IN (${studentIds.map(() => "?").join(",")})`)
      .bind(classId, ...studentIds),
  );
  // D1 caps a batch; a big roster against a long term goes in slices.
  for (let i = 0; i < statements.length; i += 400) await db.batch(statements.slice(i, i + 400));
  return c.json({ ok: true, students: studentIds.length, assigned, excused });
}));
