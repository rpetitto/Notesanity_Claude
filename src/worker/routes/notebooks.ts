import { ageGate, currentUser } from "../lib/session";
import { waitingNotebook } from "../lib/parents";
import { withoutPhotoDetails } from "../lib/photo";
import { app, db, storage } from "../platform";
import {
  fileHeaders, handler, now, uid, SQL_UUID, requireUser, requireClassTeacher, requireClassMember, requireTeacher, HttpError, param,} from "../lib/session";
import { fieldContent, importedLinks, linkLabel } from "../lib/links";
import { serializeKey } from "../../shared/answers.mjs";
import { deleteInk, inkKey, MAX_LAYER_BYTES } from "../lib/ink";
import type { LibraryField } from "../lib/page-library";
import { requireNotebookRoom, requirePlan } from "../lib/plans";
import { childrenInClass } from "../lib/family";
import { TRASH_DAYS, restore as restoreFromTrash, trashNotebook } from "../lib/trash";
import { MAX_TEMPLATE_PAGES, TEMPLATES, templateFor } from "../lib/templates";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
/** A spoken comment is a sentence or two, not a lecture. */
const MAX_COMMENT_AUDIO_BYTES = 8 * 1024 * 1024;

/** Everything a teacher can place on a page. */
export const FIELD_TYPES = [
  // Things a student fills in.
  "text", "checkbox", "choice", "prompt", "image", "audio",
  // Things the teacher writes or shows, which take no answer.
  "richtext", "figure",
  // A region of the page that opens an address — see lib/links.ts.
  "link",
];

/**
 * Why someone with no authoring rights here hasn't got them.
 *
 * "Teacher access required" was the answer to every one of these, which is
 * actively misleading to the commonest case: an account that *is* a teacher but
 * is enrolled in this particular class as a student. Rights come from the
 * enrollment, not the account, and the message should say which.
 */
const NOT_THIS_CLASS =
  "You're in this class as a student, so its notebooks are read-only for you. " +
  "Rights come from how you're enrolled, not from your account role.";
const OTHERS_NOTEBOOK =
  "This is the student's own notebook — you can read it, not write in it.";
const FAMILY_READS = "Families can look at a child's work, not change it.";

/** Teacher-or-enrolled-student access to a notebook, resolved via its class. */
export async function notebookAccess(c: any, notebookId: string) {
  const nb = await db.prepare(`SELECT * FROM notebooks WHERE id = ?`).bind(notebookId).first<any>();
  if (!nb) throw new HttpError(404, "Notebook not found");

  // A child waiting for a parent may try a class notebook (lib/parents.ts):
  // that takes the page document and the pictures on it, and nothing else here.
  if (c.req.method === "GET" && /\/(asset|media)$/.test(new URL(c.req.url).pathname)) {
    const child = await currentUser(c);
    if (child && ageGate(child) === "waiting") return { nb: await waitingNotebook(child, notebookId), user: child, isTeacher: false };
  }

  // A family reading along: only reads, only a class one of their children is
  // in, and only what that child could open themselves — so the page images
  // and pictures behind the family view load, and nothing else opens up.
  if (c.req.method === "GET" && nb.class_id && (nb.kind === "class" || nb.kind === "student")) {
    const user = await requireUser(c);
    const kids = await childrenInClass(user.id, nb.class_id);
    const mine = await db.prepare(`SELECT 1 AS yes FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'active'`)
      .bind(nb.class_id, user.id).first();
    if (kids.length && !mine && !(await db.prepare(`SELECT 1 AS yes FROM classes WHERE id = ? AND owner_id = ?`).bind(nb.class_id, user.id).first())) {
      const visible = nb.kind === "class"
        ? nb.status === "published" && !nb.archived
        : kids.includes(nb.owner_id) && !nb.archived;
      if (!visible) throw new HttpError(404, "Notebook not found");
      return { nb, user, isTeacher: false, denied: FAMILY_READS };
    }
  }

  // A personal notebook has no class to be a member of. Only its owner may
  // touch it, and they hold the editing rights a teacher holds over a class
  // notebook — it's their own book, so adding pages is theirs to do. A
  // template is the same shape: a teacher's own, outside any class.
  if (nb.kind === "personal" || nb.kind === "template") {
    const user = await requireUser(c);
    if (nb.owner_id !== user.id) throw new HttpError(404, "Notebook not found");
    return { nb, user, isTeacher: true };
  }

  // A student's own notebook inside a class. The owner holds the authoring
  // rights a teacher holds over a class notebook — it is their book. A teacher
  // of the class may look in, and that is all: every write in this file is
  // already gated on `isTeacher`, so handing them `false` makes the whole
  // notebook read-only to them without a second rule to keep in step.
  if (nb.kind === "student") {
    const { user, isTeacher: teachesClass } = await requireClassMember(c, nb.class_id);
    if (nb.owner_id === user.id) return { nb, user, isTeacher: true };
    if (teachesClass) return { nb, user, isTeacher: false, denied: OTHERS_NOTEBOOK };
    // Classmates never see each other's notebooks.
    throw new HttpError(404, "Notebook not found");
  }

  const { user, isTeacher } = await requireClassMember(c, nb.class_id);
  // A draft is the teacher's private workbench. Until they publish it, it does
  // not exist as far as a student is concerned — 404 rather than 403, because
  // "you may not see this" still tells them a notebook is there and what it's
  // called, and a half-built worksheet is exactly the thing a class shouldn't
  // be reading over the teacher's shoulder.
  if (!isTeacher && nb.status !== "published") throw new HttpError(404, "Notebook not found");
  // Archiving is the teacher putting it away for everyone, so it leaves a
  // student's world at the same moment it leaves the class list.
  if (!isTeacher && nb.archived) throw new HttpError(404, "Notebook not found");
  return { nb, user, isTeacher, denied: isTeacher ? undefined : NOT_THIS_CLASS };
}

/**
 * The guard every authoring route in this file runs.
 *
 * It exists so the refusal can explain itself — `notebookAccess` knows exactly
 * why it withheld authoring rights, and this is what carries that reason out to
 * the person instead of flattening every case into "Teacher access required".
 */
export function requireNotebookTeacher<T extends { isTeacher: boolean; denied?: string }>(access: T): T {
  if (!access.isTeacher) throw new HttpError(403, access.denied ?? "Teacher access required");
  return access;
}

/**
 * Upload a source PDF. The client converts DOCX/PPTX to PDF via the teacher's own
 * Google Drive before calling this, so the Worker only ever handles PDFs.
 * Page records are created in a second call once the client has parsed the PDF.
 */
app.post("/api/classes/:id/notebooks", handler(async (c) => {
  const classId = param(c, "id");
  const teacher = await requireClassTeacher(c, classId);
  await requireNotebookRoom(teacher);
  const form = await c.req.parseBody();
  const file = form["file"] as File | undefined;
  const title = String(form["title"] ?? "").trim();
  if (!file) throw new HttpError(400, "No file uploaded");
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new HttpError(413, `That file is ${(file.size / 1048576).toFixed(1)}MB — the limit is 25MB.`);
  }

  const notebookId = uid();
  const assetKey = `notebooks/${notebookId}/${uid()}.pdf`;
  await storage.put(assetKey, await file.arrayBuffer(), { contentType: "application/pdf" });

  await db
    .prepare(
      `INSERT INTO notebooks (id, class_id, owner_id, title, source_name, asset_key, page_count, status, kind, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 'draft', 'class', ?, ?)`,
    )
    .bind(notebookId, classId, teacher.id, title || file.name.replace(/\.[^.]+$/, ""), file.name, assetKey, now(), now())
    .run();

  return c.json({ notebook: { id: notebookId, assetKey } });
}));

/** Upload an additional source PDF whose pages can be appended to an existing notebook. */
app.post("/api/notebooks/:id/assets", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const form = await c.req.parseBody();
  const file = form["file"] as File | undefined;
  if (!file) throw new HttpError(400, "No file uploaded");
  if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, "File exceeds the 25MB limit");
  const assetKey = `notebooks/${nb.id}/${uid()}.pdf`;
  await storage.put(assetKey, await file.arrayBuffer(), { contentType: "application/pdf" });
  return c.json({ assetKey });
}));

/** Stream a source PDF to any class member. */
app.get("/api/notebooks/:id/asset", handler(async (c) => {
  const { nb, isTeacher } = await notebookAccess(c, param(c, "id"));
  const key = c.req.query("key") || nb.asset_key;
  if (!key || !String(key).startsWith(`notebooks/${nb.id}/`)) throw new HttpError(400, "Invalid asset key");
  // This route serves page documents. To anyone but a teacher of the
  // notebook that means the document behind a page they can see — not ink,
  // uploads or recordings that happen to share the prefix.
  if (!isTeacher) {
    const shown = await db
      .prepare(`SELECT 1 AS yes FROM pages WHERE notebook_id = ? AND asset_key = ? AND archived = 0 LIMIT 1`)
      .bind(nb.id, key)
      .first();
    if (!shown) throw new HttpError(404, "Asset not found");
  }
  // Immutable: asset keys are content-addressed by uuid and never rewritten.
  // Served in ranges, so a thumbnail or a first page doesn't wait for the whole file.
  const res = await storage.respond(key, c.req.raw, fileHeaders("application/pdf", "private, max-age=31536000, immutable"));
  if (!res) throw new HttpError(404, "Asset not found");
  return res;
}));

/** Full notebook: pages (ordered) plus their form fields. */
app.get("/api/notebooks/:id", handler(async (c) => {
  const { nb, isTeacher } = await notebookAccess(c, param(c, "id"));
  const includeArchived = isTeacher && c.req.query("archived") === "1";
  const pages = await db
    .prepare(
      `SELECT id, seq, asset_key, source_index, width, height, label, group_name, archived,
              pattern, pattern_color
         FROM pages WHERE notebook_id = ? ${includeArchived ? "" : "AND archived = 0"}
        ORDER BY seq`,
    )
    .bind(nb.id)
    .all();
  const fields = await db
    // Answer keys are a teacher's: they're selected only for one.
    .prepare(`SELECT id, page_id, type, x, y, w, h, label, options, prompt, content, media_key IS NOT NULL AS has_media
              ${isTeacher ? ", answer_key, points" : ""}
         FROM fields WHERE notebook_id = ? AND archived = 0`)
    .bind(nb.id)
    .all();
  return c.json({
    notebook: {
      id: nb.id, classId: nb.class_id, title: nb.title, status: nb.status,
      pageCount: nb.page_count, assetKey: nb.asset_key, lastPublishedAt: nb.last_published_at, retractedAt: nb.retracted_at ?? null,
      accentColor: nb.accent_color ?? "#2E7D6B", hasCover: !!nb.cover_key,
      kind: nb.kind ?? "class", ownerId: nb.owner_id, archived: !!nb.archived,
      allowExport: nb.allow_export !== 0,
      // Where a class copy came from, so the editor can say so.
      templateId: nb.template_id ?? null,
    },
    pages: pages.results ?? [],
    fields: fields.results ?? [],
    isTeacher,
  });
}));

/**
 * Where a run of `count` new pages should sit in the ordering.
 *
 * `seq` is a real number precisely so pages can be slotted between two
 * existing ones without renumbering the notebook: the run is spread evenly
 * across the gap after the anchor. With no anchor the run goes on the end.
 */
export async function seqWindow(notebookId: string, insertAfterPageId: string | null | undefined, count: number) {
  if (insertAfterPageId) {
    const anchor = await db
      .prepare(`SELECT seq, group_name FROM pages WHERE id = ? AND notebook_id = ?`)
      .bind(insertAfterPageId, notebookId)
      .first<{ seq: number; group_name: string }>();
    if (!anchor) throw new HttpError(404, "Anchor page not found");
    const next = await db
      .prepare(`SELECT seq FROM pages WHERE notebook_id = ? AND seq > ? ORDER BY seq LIMIT 1`)
      .bind(notebookId, anchor.seq)
      .first<{ seq: number }>();
    const gap = (next ? next.seq : anchor.seq + 1) - anchor.seq;
    // A page dropped into the middle of a section belongs to that section —
    // otherwise inserting one silently cuts the section in two.
    return { start: anchor.seq, step: gap / (count + 1), groupName: anchor.group_name ?? "" };
  }
  // Appending is "after the last page", so it inherits the same way. Choosing
  // "at the end" and choosing "after page N" where N is last are the same
  // request, and must not give different answers.
  const last = await db
    .prepare(`SELECT seq, group_name FROM pages WHERE notebook_id = ? ORDER BY seq DESC LIMIT 1`)
    .bind(notebookId)
    .first<{ seq: number; group_name: string }>();
  return { start: last?.seq ?? 0, step: 1, groupName: last?.group_name ?? "" };
}

/** Keep `notebooks.page_count` in step after pages are added or removed. */
export async function syncPageCount(notebookId: string) {
  // One statement rather than a read then a write: one round trip, and no
  // window for another edit to land between the count and the update.
  await db
    .prepare(
      `UPDATE notebooks SET updated_at = ?,
              page_count = (SELECT COUNT(*) FROM pages WHERE notebook_id = ? AND archived = 0)
        WHERE id = ?`,
    )
    .bind(now(), notebookId, notebookId)
    .run();
}

/**
 * Append pages. The client parses the PDF with pdf.js and reports each page's
 * index and dimensions. New pages always get fresh UUIDs, so existing student
 * work is never re-anchored.
 */
app.post("/api/notebooks/:id/pages", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const body = await c.req.json<{
    assetKey?: string;
    /** `links`: the file's own links on that page, read by the browser — see lib/links.ts. */
    pages: { sourceIndex: number; width: number; height: number; links?: unknown }[];
    insertAfterPageId?: string | null;
  }>();
  const assetKey = body.assetKey || nb.asset_key;
  if (!assetKey) throw new HttpError(400, "No asset to draw pages from");
  // A page draws on a document this notebook owns: one just uploaded to it,
  // or one its pages already use. Any other key would let a page — and
  // everything that copies pages — reach into another notebook's files.
  if (assetKey !== nb.asset_key && !new RegExp(`^notebooks/${nb.id}/[0-9a-f-]{36}\\.pdf$`).test(assetKey)) {
    const used = await db.prepare(`SELECT 1 AS yes FROM pages WHERE notebook_id = ? AND asset_key = ? LIMIT 1`).bind(nb.id, assetKey).first();
    if (!used) throw new HttpError(400, "That document doesn't belong to this notebook");
  }
  if ((body.pages?.length ?? 0) > 500) throw new HttpError(400, "Add at most 500 pages at a time");

  const { start, step, groupName } = await seqWindow(nb.id, body.insertAfterPageId, body.pages?.length ?? 1);

  // A hundred-page PDF is a hundred rows; they go in batches, not one by one.
  // A page's links travel with it, so a worksheet's links work the moment it
  // exists rather than after some second pass.
  const created: string[] = [];
  const inserts = (body.pages ?? []).flatMap((p, k) => {
    const id = uid();
    created.push(id);
    return [
      db
        .prepare(
          `INSERT INTO pages (id, notebook_id, seq, asset_key, source_index, width, height, group_name, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, nb.id, start + step * (k + 1), assetKey, p.sourceIndex, p.width, p.height, groupName, now()),
      ...importedLinks(p).map((l) =>
        db
          .prepare(
            `INSERT INTO fields (id, notebook_id, page_id, type, x, y, w, h, label, options, prompt, content, created_at, updated_at)
             VALUES (?, ?, ?, 'link', ?, ?, ?, ?, ?, '[]', '', ?, ?, ?)`,
          )
          .bind(uid(), nb.id, id, l.x, l.y, l.w, l.h, l.label, l.content, now(), now()),
      ),
    ];
  });
  for (const part of chunked(inserts, 80)) await db.batch(part);
  await syncPageCount(nb.id);
  return c.json({ created });
}));

/** Rulings a blank page may carry — mirrored from the client's `PatternKey`. */
export const PAGE_PATTERNS = [
  "blank", "lined-wide", "lined-college", "dot", "graph",
  "music", "engineering", "isometric", "coordinate",
];
const MAX_BLANK_PAGES = 50;

/**
 * Insert blank pages carrying a drawn ruling rather than a source document.
 *
 * There's no asset and no upload: the page stores the pattern name and rule
 * color, and the client draws it. Size is taken from the notebook's existing
 * pages so an inserted sheet lines up with the ones around it, falling back to
 * US Letter for a notebook that has none yet.
 */
app.post("/api/notebooks/:id/pages/blank", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const body = await c.req.json<{
    pattern?: string;
    color?: string;
    count?: number;
    insertAfterPageId?: string | null;
  }>();

  const pattern = body.pattern ?? "";
  if (!PAGE_PATTERNS.includes(pattern)) throw new HttpError(400, "Unknown page pattern");
  const color = (body.color ?? "").trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new HttpError(400, "Rule color must be a hex value");
  const count = Math.floor(body.count ?? 1);
  if (!Number.isFinite(count) || count < 1) throw new HttpError(400, "Add at least one page");
  if (count > MAX_BLANK_PAGES) throw new HttpError(400, `Add at most ${MAX_BLANK_PAGES} pages at a time`);

  // Match the notebook's own paper. The anchor page wins when there is one, so
  // a page inserted into a run of A4 doesn't come out Letter-sized.
  const sizeSource = body.insertAfterPageId
    ? await db
        .prepare(`SELECT width, height FROM pages WHERE id = ? AND notebook_id = ?`)
        .bind(body.insertAfterPageId, nb.id)
        .first<{ width: number; height: number }>()
    : await db
        .prepare(`SELECT width, height FROM pages WHERE notebook_id = ? AND archived = 0 ORDER BY seq LIMIT 1`)
        .bind(nb.id)
        .first<{ width: number; height: number }>();
  const width = sizeSource?.width ?? 612;
  const height = sizeSource?.height ?? 792;

  const { start, step, groupName } = await seqWindow(nb.id, body.insertAfterPageId, count);

  const created: string[] = [];
  const inserts: D1PreparedStatement[] = [];
  for (let i = 1; i <= count; i++) {
    const id = uid();
    inserts.push(
      db.prepare(
        `INSERT INTO pages (id, notebook_id, seq, asset_key, source_index, width, height, pattern, pattern_color, group_name, created_at)
         VALUES (?, ?, ?, '', -1, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, nb.id, start + step * i, width, height, pattern, color, groupName, now()),
    );
    created.push(id);
  }
  await db.batch(inserts);
  await syncPageCount(nb.id);
  return c.json({ created });
}));

/**
 * Drop a page out of the teacher's library into this notebook.
 *
 * Everything the saved page is made of comes across with fresh ids — the
 * document behind it, its form fields, the teacher's markup — exactly as
 * duplicating a page within a notebook does, and for the same reason: a page
 * is its boxes and its markup, not just its background.
 *
 * The document is copied back under this notebook's own prefix rather than
 * referenced where it sits in the library, because a notebook has to own every
 * byte it renders — that is the invariant `deleteNotebookCascade`'s prefix
 * sweep relies on. The name is derived from the library key, so inserting the
 * same saved page twice into one notebook reuses the first copy.
 */
app.post("/api/notebooks/:id/pages/from-library", handler(async (c) => {
  const { nb, user } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  await requirePlan(user, "pro", "The page library");

  const body = await c.req.json<{ entryId?: string; insertAfterPageId?: string | null }>();
  const entry = await db
    .prepare(`SELECT * FROM library_pages WHERE id = ? AND owner_id = ?`)
    .bind(String(body.entryId ?? ""), user.id)
    .first<any>();
  if (!entry) throw new HttpError(404, "That page isn't in your library");

  const pageId = await insertLibraryPage(nb.id, entry, body.insertAfterPageId ?? null);
  return c.json({ page: { id: pageId } });
}));

/**
 * One saved page into one notebook, with fresh ids for everything on it.
 *
 * `hidden` puts the page in hidden from students — the same state as "Hide from
 * students" in the notebook's page list, and undone the same way. `showMarkup`
 * publishes the teacher's markup with it; otherwise the markup arrives as a
 * draft and waits for the notebook's next update, like any other markup.
 */
async function insertLibraryPage(
  notebookId: string,
  entry: any,
  insertAfterPageId: string | null,
  opts: { hidden?: boolean; showMarkup?: boolean } = {},
): Promise<string> {
  let assetKey = "";
  if (entry.asset_key) {
    assetKey = `notebooks/${notebookId}/lib-${entry.asset_key.replace(/[^A-Za-z0-9._-]/g, "-").slice(-80)}`;
    await storage.copy(entry.asset_key, assetKey);
  }

  const { start, step, groupName } = await seqWindow(notebookId, insertAfterPageId, 1);
  const pageId = uid();
  await db
    .prepare(
      `INSERT INTO pages (id, notebook_id, seq, asset_key, source_index, width, height, label,
                          group_name, archived, pattern, pattern_color, teacher_annotate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    )
    .bind(
      pageId, notebookId, start + step, assetKey, entry.source_index ?? 0, entry.width, entry.height,
      entry.title ?? "", groupName, opts.hidden ? 1 : 0, entry.pattern ?? "", entry.pattern_color ?? "",
    )
    .run();

  for (const f of JSON.parse(entry.fields || "[]") as LibraryField[]) {
    let mediaKey: string | null = null;
    if (f.media_key) {
      mediaKey = `notebooks/${notebookId}/fields/${uid()}`;
      await storage.copy(f.media_key, mediaKey);
    }
    await db
      .prepare(
        `INSERT INTO fields (id, notebook_id, page_id, type, x, y, w, h, label, options, prompt,
                             content, media_key, answer_key, points, archived, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .bind(
        uid(), notebookId, pageId, f.type, f.x, f.y, f.w, f.h, f.label ?? "", f.options ?? "",
        f.prompt ?? "", f.content ?? "", mediaKey, f.answer_key ?? "", f.points ?? 1, now(),
      )
      .run();
  }

  if (entry.annotation) {
    await db
      .prepare(
        `INSERT INTO page_annotations (page_id, notebook_id, draft_data, published_data, rev, updated_at)
         VALUES (?, ?, ?, ?, 1, ?)`,
      )
      .bind(pageId, notebookId, entry.annotation, opts.showMarkup ? entry.annotation : "", now())
      .run();
  }

  await syncPageCount(notebookId);
  return pageId;
}

/**
 * Push one saved page into several notebooks at once, from the library.
 *
 * Only notebooks this teacher can edit and that are still in use: their own
 * templates, and class notebooks that aren't archived in classes that aren't
 * archived. Anything else in the list is skipped and counted, not refused, so
 * a stale selection doesn't lose the rest of the push.
 *
 * `visibility` is the teacher's call per push: "students" shows the page (and
 * its markup) now; "draft" adds it hidden from students, to show from the
 * notebook's page list when they're ready. Templates have no students, so the
 * page simply goes in; it reaches classes when the template's updates are sent.
 */
app.post("/api/my/page-library/:id/push", handler(async (c) => {
  const user = await requireTeacher(c);
  await requirePlan(user, "pro", "The page library");
  const entry = await db
    .prepare(`SELECT * FROM library_pages WHERE id = ? AND owner_id = ?`)
    .bind(param(c, "id"), user.id)
    .first<any>();
  if (!entry) throw new HttpError(404, "That page isn't in your library");

  const body = await c.req.json<{ notebookIds?: string[]; visibility?: "students" | "draft" }>();
  const wanted = [...new Set((body.notebookIds ?? []).map(String))].slice(0, 200);
  if (!wanted.length) throw new HttpError(400, "Choose at least one notebook");
  const draft = body.visibility === "draft";

  const rows = await db
    .prepare(
      `SELECT n.id, n.kind, n.status FROM notebooks n
         LEFT JOIN classes c ON c.id = n.class_id
         LEFT JOIN enrollments e ON e.class_id = c.id AND e.user_id = ? AND e.role = 'teacher' AND e.status = 'active'
        WHERE n.id IN (${wanted.map(() => "?").join(",")}) AND n.archived = 0
          AND ((n.kind = 'template' AND n.owner_id = ?)
            OR (n.kind = 'class' AND c.archived = 0 AND (c.owner_id = ? OR e.id IS NOT NULL)))`,
    )
    .bind(user.id, ...wanted, user.id, user.id)
    .all<{ id: string; kind: string; status: string }>();
  const targets = rows.results ?? [];

  let shown = 0, hidden = 0, templates = 0, unpublished = 0;
  for (const nb of targets) {
    const isTemplate = nb.kind === "template";
    await insertLibraryPage(nb.id, entry, null, {
      hidden: draft && !isTemplate,
      showMarkup: !draft && !isTemplate,
    });
    if (isTemplate) templates++;
    else if (draft) hidden++;
    else { shown++; if (nb.status !== "published") unpublished++; }
  }
  return c.json({ added: targets.length, shown, hidden, templates, unpublished, skipped: wanted.length - targets.length });
}));

/**
 * Copy a page, with everything on it, and slot the copy in behind the original.
 *
 * The fields are copied too, with fresh ids — that is the whole reason to do
 * this server-side rather than as a "new page then re-place the boxes" dance.
 * Student work is *not* copied, and can't be: work is anchored to a page id,
 * the copy has a new one, and a duplicate carrying somebody's answers into a
 * second page would be a bug wearing a feature's clothes.
 */
app.post("/api/notebooks/:id/pages/:pageId/duplicate", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const source = await db
    .prepare(`SELECT * FROM pages WHERE id = ? AND notebook_id = ?`)
    .bind(param(c, "pageId"), nb.id)
    .first<any>();
  if (!source) throw new HttpError(404, "Page not found");

  // `start + step`, not `start`: `start` is the anchor's own seq, so a copy
  // taking it landed on exactly the same number as its original and the two
  // were then ordered arbitrarily against each other.
  const { start, step } = await seqWindow(nb.id, source.id, 1);
  const seq = start + step;
  const newId = uid();
  await db
    .prepare(
      `INSERT INTO pages (id, notebook_id, seq, asset_key, source_index, width, height, label,
                          group_name, archived, pattern, pattern_color, teacher_annotate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    )
    .bind(
      newId, nb.id, seq, source.asset_key, source.source_index, source.width, source.height,
      copyLabel(source.label), source.group_name ?? "",
      source.pattern ?? "", source.pattern_color ?? "", source.teacher_annotate ?? 0,
    )
    .run();

  const fields = await db
    .prepare(`SELECT * FROM fields WHERE notebook_id = ? AND page_id = ? AND archived = 0`)
    .bind(nb.id, source.id)
    .all<any>();
  for (const f of fields.results ?? []) {
    await db
      .prepare(
        `INSERT INTO fields (id, notebook_id, page_id, type, x, y, w, h, label, options, prompt,
                             content, media_key, answer_key, points, archived, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .bind(
        uid(), nb.id, newId, f.type, f.x, f.y, f.w, f.h, f.label ?? "", f.options ?? "",
        f.prompt ?? "", f.content ?? "", f.media_key ?? null, f.answer_key ?? "", f.points ?? 1, now(),
      )
      .run();
  }

  // The teacher's own ink on the master page travels with it: it is part of
  // what the page looks like, not part of anyone's answer.
  const ann = await db
    .prepare(`SELECT draft_data, published_data FROM page_annotations WHERE notebook_id = ? AND page_id = ?`)
    .bind(nb.id, source.id)
    .first<any>();
  if (ann && (ann.draft_data || ann.published_data)) {
    await db
      .prepare(
        `INSERT INTO page_annotations (page_id, notebook_id, draft_data, published_data, rev, updated_at)
         VALUES (?, ?, ?, ?, 1, ?)`,
      )
      .bind(newId, nb.id, ann.draft_data ?? "", ann.published_data ?? "", now())
      .run();
  }

  await db
    .prepare(`UPDATE notebooks SET page_count = (SELECT COUNT(*) FROM pages WHERE notebook_id = ? AND archived = 0), updated_at = ? WHERE id = ?`)
    .bind(nb.id, now(), nb.id)
    .run();
  return c.json({ page: { id: newId } });
}));

/** "Lab sheet" becomes "Lab sheet (copy)", and a second copy counts up. */
function copyLabel(label: string | null | undefined): string {
  const base = (label ?? "").trim();
  if (!base) return "";
  const m = base.match(/^(.*) \(copy(?: (\d+))?\)$/);
  if (!m) return `${base} (copy)`;
  return `${m[1]} (copy ${Number(m[2] ?? 1) + 1})`;
}

/**
 * Archive / restore / relabel / reorder a page.
 * Archiving is a soft delete: student ink for the page stays in the database and
 * reappears intact if the page is restored.
 */
app.patch("/api/notebooks/:id/pages/:pageId", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const page = await db
    .prepare(`SELECT * FROM pages WHERE id = ? AND notebook_id = ?`)
    .bind(param(c, "pageId"), nb.id)
    .first<any>();
  if (!page) throw new HttpError(404, "Page not found");
  const body = await c.req.json<{
    archived?: boolean; label?: string; seq?: number; groupName?: string;
    /** Student-owned notebooks only: let a teacher of the class write on this page. */
    teacherAnnotate?: boolean;
  }>();
  // Only the owner of a student notebook reaches this route at all (a teacher
  // of the class is `isTeacher: false` here), so the caller is already the
  // right person. Refusing it elsewhere keeps the flag from acquiring a second
  // meaning on notebooks where nothing reads it.
  if (body.teacherAnnotate !== undefined && nb.kind !== "student") {
    throw new HttpError(400, "Only a student's own notebook can be opened up page by page");
  }
  await db
    .prepare(`UPDATE pages SET archived = ?, label = ?, seq = ?, group_name = ?, teacher_annotate = ? WHERE id = ?`)
    .bind(
      body.archived === undefined ? page.archived : body.archived ? 1 : 0,
      body.label ?? page.label,
      body.seq ?? page.seq,
      body.groupName === undefined ? page.group_name : body.groupName,
      body.teacherAnnotate === undefined ? page.teacher_annotate ?? 0 : body.teacherAnnotate ? 1 : 0,
      page.id,
    )
    .run();
  const count = await db
    .prepare(`SELECT COUNT(*) AS n FROM pages WHERE notebook_id = ? AND archived = 0`)
    .bind(nb.id)
    .first<{ n: number }>();
  await db
    .prepare(`UPDATE notebooks SET page_count = ?, updated_at = ? WHERE id = ?`)
    .bind(count?.n ?? 0, now(), nb.id)
    .run();
  return c.json({ ok: true });
}));

/**
 * Apply one action to a multi-selection of pages — grouping, archiving, or
 * restoring. Backs the selection toolbar in the notebook's page list.
 */
app.post("/api/notebooks/:id/pages/bulk", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const { pageIds, action, groupName } = await c.req.json<{
    pageIds: string[];
    action: "group" | "ungroup" | "archive" | "restore" | "delete" | "open-to-teacher" | "close-to-teacher";
    groupName?: string;
  }>();
  if (!Array.isArray(pageIds) || pageIds.length === 0) throw new HttpError(400, "No pages selected");
  if ((action === "open-to-teacher" || action === "close-to-teacher") && nb.kind !== "student") {
    throw new HttpError(400, "Only a student's own notebook can be opened up page by page");
  }

  if (action === "delete") {
    const result = await deletePages(nb.id, pageIds);
    return c.json({ ok: true, updated: pageIds.length, ...result });
  }

  // One UPDATE per chunk of pages, scoped to this notebook in its WHERE clause
  // — a page id from anywhere else matches nothing — then the count, all in
  // one batch. It was a check and an update per page.
  const [column, value] =
    action === "group" ? ["group_name", groupName ?? ""]
    : action === "ungroup" ? ["group_name", ""]
    : action === "archive" || action === "restore" ? ["archived", action === "archive" ? 1 : 0]
    : action === "open-to-teacher" || action === "close-to-teacher" ? ["teacher_annotate", action === "open-to-teacher" ? 1 : 0]
    : [null, null];
  if (!column) throw new HttpError(400, "Unknown action");
  await db.batch([
    ...chunked(pageIds).map((ids) =>
      db.prepare(`UPDATE pages SET ${column} = ? WHERE notebook_id = ? AND id IN (${holes(ids)})`)
        .bind(value, nb.id, ...ids)),
    db.prepare(
      `UPDATE notebooks SET updated_at = ?,
              page_count = (SELECT COUNT(*) FROM pages WHERE notebook_id = ? AND archived = 0)
        WHERE id = ?`,
    ).bind(now(), nb.id, nb.id),
  ]);
  return c.json({ ok: true, updated: pageIds.length });
}));

/**
 * Permanently delete pages.
 *
 * This is the destructive counterpart to archiving. Archiving hides a page but
 * keeps every stroke a student ever put on it, so it can come back intact;
 * deleting removes the page, its fields, and all student work on it, and drops
 * the page from any assignment that referenced it. There is no undo, so the
 * response reports what it touched for an honest confirmation message.
 */
async function deletePages(notebookId: string, pageIds: string[]) {
  const chunks = chunked(pageIds);
  // Which of these pages are really this notebook's, and the ink on them —
  // one round trip however many pages were picked.
  const reads = await db.batch([
    ...chunks.map((ids) =>
      db.prepare(`SELECT id FROM pages WHERE notebook_id = ? AND id IN (${holes(ids)})`).bind(notebookId, ...ids)),
    ...chunks.map((ids) =>
      db.prepare(
        `SELECT i.notebook_id, l.instance_id, l.page_id, l.kind FROM layers l
           JOIN instances i ON i.id = l.instance_id
           JOIN pages p ON p.id = l.page_id AND p.notebook_id = ?
          WHERE l.page_id IN (${holes(ids)})`,
      ).bind(notebookId, ...ids)),
    db.prepare(`SELECT id, page_ids FROM assignments WHERE notebook_id = ?`).bind(notebookId),
  ]);
  const owned = reads.slice(0, chunks.length).flatMap((r) => ((r.results ?? []) as { id: string }[]).map((p) => p.id));
  const doomed = reads.slice(chunks.length, chunks.length * 2)
    .flatMap((r) => (r.results ?? []) as { notebook_id: string; instance_id: string; page_id: string; kind: string }[]);
  const assignments = (reads[reads.length - 1].results ?? []) as { id: string; page_ids: string }[];
  if (owned.length === 0) return { removedFromAssignments: 0 };

  /*
   * Ink lives in R2 and the row is the only record of its key, so the objects
   * go first. If that fails the rows survive and the delete can be retried;
   * the other order would strand the objects with no way left to name them.
   */
  await deleteInk(doomed.map((r) => inkKey(r.notebook_id, r.instance_id, r.page_id, r.kind)));

  // Every row that hangs off these pages, then the pages, in one batch.
  // Student answers hang off fields, so they go before the fields themselves.
  const statements: D1PreparedStatement[] = [];
  for (const ids of chunked(owned)) {
    const list = holes(ids);
    statements.push(
      db.prepare(`DELETE FROM field_values WHERE field_id IN (SELECT id FROM fields WHERE page_id IN (${list}))`).bind(...ids),
      db.prepare(`DELETE FROM fields WHERE page_id IN (${list})`).bind(...ids),
      db.prepare(`DELETE FROM layer_chunks WHERE layer_id IN (SELECT id FROM layers WHERE page_id IN (${list}))`).bind(...ids),
      db.prepare(`DELETE FROM layers WHERE page_id IN (${list})`).bind(...ids),
      db.prepare(`DELETE FROM pages WHERE id IN (${list})`).bind(...ids),
    );
  }

  // Drop the pages from any assignment scope that referenced them.
  const gone = new Set(owned);
  let removedFromAssignments = 0;
  for (const a of assignments) {
    const before = JSON.parse(a.page_ids || "[]") as string[];
    const remaining = before.filter((x) => !gone.has(x));
    if (remaining.length === before.length) continue;
    statements.push(
      db.prepare(`UPDATE assignments SET page_ids = ?, updated_at = ? WHERE id = ?`)
        .bind(JSON.stringify(remaining), now(), a.id),
    );
    removedFromAssignments++;
  }

  statements.push(
    db.prepare(
      `UPDATE notebooks SET updated_at = ?,
              page_count = (SELECT COUNT(*) FROM pages WHERE notebook_id = ? AND archived = 0)
        WHERE id = ?`,
    ).bind(now(), notebookId, notebookId),
  );
  for (let k = 0; k < statements.length; k += 80) await db.batch(statements.slice(k, k + 80));
  return { removedFromAssignments };
}

/** D1 binds at most 100 values per statement; page lists are sent in pieces well under that. */
function chunked<T>(items: T[], size = 90): T[][] {
  const out: T[][] = [];
  for (let k = 0; k < items.length; k += size) out.push(items.slice(k, k + size));
  return out;
}
const holes = (ids: unknown[]) => ids.map(() => "?").join(",");

app.delete("/api/notebooks/:id/pages/:pageId", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const result = await deletePages(nb.id, [param(c, "pageId")]);
  return c.json({ ok: true, ...result });
}));

/**
 * Set explicit order and group for a run of pages in one call — the commit for
 * drag-and-drop. Sequence numbers are rewritten from the given order, so a page
 * dragged into a section lands exactly where it was dropped.
 */
app.post("/api/notebooks/:id/pages/arrange", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const { pages } = await c.req.json<{ pages: { id: string; groupName?: string }[] }>();
  if (!Array.isArray(pages) || pages.length === 0) throw new HttpError(400, "No pages to arrange");

  /*
   * One batch, not a round-trip per page.
   *
   * Dragging one page sends the whole order — that is what makes `seq` a
   * simple 1..n — so a fifty-page notebook was fifty selects and fifty updates,
   * each paying the database's latency in turn. A drop took long enough that
   * the list looked stuck. The ownership check moves into the UPDATE's WHERE
   * clause, which is where it was really being asked anyway: a page id from
   * another notebook now matches nothing instead of being skipped.
   */
  const statements = pages.map((p, i) =>
    p.groupName === undefined
      ? db.prepare(`UPDATE pages SET seq = ? WHERE id = ? AND notebook_id = ?`).bind(i + 1, p.id, nb.id)
      : db
          .prepare(`UPDATE pages SET seq = ?, group_name = ? WHERE id = ? AND notebook_id = ?`)
          .bind(i + 1, p.groupName, p.id, nb.id),
  );
  statements.push(db.prepare(`UPDATE notebooks SET updated_at = ? WHERE id = ?`).bind(now(), nb.id));
  await db.batch(statements);
  return c.json({ ok: true, arranged: pages.length });
}));

/** Assignments that draw on this notebook, shown alongside its pages. */
app.get("/api/notebooks/:id/assignments", handler(async (c) => {
  const { nb, isTeacher, user } = await notebookAccess(c, param(c, "id"));
  const rows = await db
    .prepare(
      `SELECT a.id, a.title, a.page_ids, ${isTeacher ? "a.due_at" : "COALESCE((SELECT s.due_override FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?), a.due_at) AS due_at"},
              a.release_at, a.grading, a.points_max, a.status, a.created_at
              ${isTeacher ? `,
              (SELECT SUM(CASE WHEN submitted_at IS NOT NULL THEN 1 ELSE 0 END) FROM submissions WHERE assignment_id = a.id) AS s_submitted,
              (SELECT SUM(CASE WHEN status = 'returned' THEN 1 ELSE 0 END) FROM submissions WHERE assignment_id = a.id) AS s_returned,
              (SELECT COUNT(*) FROM submissions WHERE assignment_id = a.id AND excused = 0) AS s_total` : ""}
         FROM assignments a
        WHERE a.notebook_id = ? ${isTeacher ? "" : "AND a.status = 'active' AND NOT EXISTS (SELECT 1 FROM submissions sx WHERE sx.assignment_id = a.id AND sx.student_id = ? AND sx.excused = 1)"}
        ORDER BY COALESCE(a.due_at, a.created_at) DESC`,
    )
    .bind(...(isTeacher ? [nb.id] : [user.id, nb.id, user.id]))
    .all<any>();

  const assignments = [];
  for (const a of rows.results ?? []) {
    const pageIds: string[] = JSON.parse(a.page_ids || "[]");
    const counts = isTeacher ? { submitted: a.s_submitted, returned: a.s_returned, total: a.s_total } : null;
    assignments.push({
      id: a.id, title: a.title, pageIds, pageCount: pageIds.length,
      dueAt: a.due_at, releaseAt: a.release_at, grading: a.grading,
      pointsMax: a.points_max, status: a.status,
      submitted: counts?.submitted ?? 0, returned: counts?.returned ?? 0, total: counts?.total ?? 0,
    });
  }
  return c.json({ assignments, isTeacher });
}));

/** Reorder the whole notebook in one call (drag-and-drop commit). */
app.post("/api/notebooks/:id/reorder", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const { pageIds } = await c.req.json<{ pageIds: string[] }>();
  if (!Array.isArray(pageIds) || pageIds.length > 2000) throw new HttpError(400, "Send the notebook's pages in order");
  let seq = 1;
  for (const pid of pageIds) {
    await db.prepare(`UPDATE pages SET seq = ? WHERE id = ? AND notebook_id = ?`).bind(seq++, pid, nb.id).run();
  }
  await db.prepare(`UPDATE notebooks SET updated_at = ? WHERE id = ?`).bind(now(), nb.id).run();
  return c.json({ ok: true });
}));

app.post("/api/notebooks/:id/fields", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const body = await c.req.json<{
    pageId: string; type: string; x: number; y: number; w: number; h: number;
    label?: string; options?: string[]; prompt?: string; content?: string;
  }>();
  const page = await db
    .prepare(`SELECT id FROM pages WHERE id = ? AND notebook_id = ?`)
    .bind(body.pageId, nb.id)
    .first();
  if (!page) throw new HttpError(404, "Page not found");
  if (!FIELD_TYPES.includes(body.type)) throw new HttpError(400, "Unsupported field type");
  const id = uid();
  await db
    .prepare(
      `INSERT INTO fields (id, notebook_id, page_id, type, x, y, w, h, label, options, prompt, content, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id, nb.id, body.pageId, body.type, body.x, body.y, body.w, body.h,
      body.type === "link" ? linkLabel(body.label) : body.label ?? "",
      JSON.stringify(body.options ?? []), body.prompt ?? "",
      fieldContent(body.type, body.content), now(), now(),
    )
    .run();
  await db.prepare(`UPDATE notebooks SET updated_at = ? WHERE id = ?`).bind(now(), nb.id).run();
  return c.json({ field: { id } });
}));

/**
 * Place several fields at once.
 *
 * "Find form fields" turns one press into a dozen, and one request each would
 * be a dozen round trips, each re-checking the page and touching the notebook,
 * with the client refetching the whole notebook after every one. Same argument
 * as `pages/arrange` above, and the same answer: build the statements and send
 * them together.
 *
 * Validation is stricter than the single-field route because nothing here was
 * typed by a person: coordinates come from a detector, so a NaN or a box off
 * the page would be a bug rather than a typo, and should not be stored.
 */
app.post("/api/notebooks/:id/fields/bulk", handler(async (c) => {
  const { nb } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const body = await c.req.json<{
    pageId: string;
    /** `content` is read only for links — "Add the file's links" places them through here. */
    fields: { type: string; x: number; y: number; w: number; h: number; label?: string; content?: string; answerKey?: unknown }[];
  }>();
  const wanted = Array.isArray(body.fields) ? body.fields : [];
  if (!wanted.length) throw new HttpError(400, "No fields to add");
  if (wanted.length > 200) throw new HttpError(400, "That's more fields than one page can hold");

  const page = await db
    .prepare(`SELECT id, width, height FROM pages WHERE id = ? AND notebook_id = ?`)
    .bind(body.pageId, nb.id)
    .first<{ id: string; width: number; height: number }>();
  if (!page) throw new HttpError(404, "Page not found");

  const fits = (n: unknown) => typeof n === "number" && Number.isFinite(n);
  for (const f of wanted) {
    if (!FIELD_TYPES.includes(f.type)) throw new HttpError(400, "Unsupported field type");
    if (![f.x, f.y, f.w, f.h].every(fits)) throw new HttpError(400, "A field has no position");
    if (f.w <= 0 || f.h <= 0) throw new HttpError(400, "A field has no size");
    if (f.x < 0 || f.y < 0 || f.x + f.w > page.width + 1 || f.y + f.h > page.height + 1) {
      throw new HttpError(400, "A field falls outside the page");
    }
  }

  const ids = wanted.map(() => uid());
  const statements = wanted.map((f, i) =>
    db
      .prepare(
        `INSERT INTO fields (id, notebook_id, page_id, type, x, y, w, h, label, options, prompt, content, answer_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        ids[i], nb.id, page.id, f.type, f.x, f.y, f.w, f.h,
        f.type === "link" ? linkLabel(f.label) : f.label ?? "", "[]", "",
        f.type === "link" ? fieldContent("link", f.content) : "",
        // A drafted key (Design with AI) comes with its box; anything unreadable is no key.
        serializeKey(f.type, f.answerKey), now(), now(),
      ),
  );
  statements.push(db.prepare(`UPDATE notebooks SET updated_at = ? WHERE id = ?`).bind(now(), nb.id));
  await db.batch(statements);
  return c.json({ ids });
}));

/** Move/resize/relabel a field. Student values stay attached via the field UUID. */
app.patch("/api/notebooks/:id/fields/:fieldId", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const field = await db
    .prepare(`SELECT * FROM fields WHERE id = ? AND notebook_id = ?`)
    .bind(param(c, "fieldId"), nb.id)
    .first<any>();
  if (!field) throw new HttpError(404, "Field not found");
  const b = await c.req.json<any>();
  const points = b.points === undefined ? field.points ?? 1 : Number(b.points);
  if (!Number.isFinite(points) || points < 0 || points > 1000) throw new HttpError(400, "Points must be between 0 and 1,000");
  await db
    .prepare(
      `UPDATE fields SET x = ?, y = ?, w = ?, h = ?, label = ?, options = ?, prompt = ?, content = ?, archived = ?, updated_at = ?,
              answer_key = ?, points = ?
        WHERE id = ?`,
    )
    .bind(
      b.x ?? field.x, b.y ?? field.y, b.w ?? field.w, b.h ?? field.h,
      b.label == null ? field.label : field.type === "link" ? linkLabel(b.label) : b.label,
      b.options ? JSON.stringify(b.options) : field.options,
      b.prompt ?? field.prompt ?? "",
      // Cleaned on the way in — markup sanitised, a link's address checked —
      // so what is stored is already safe to render.
      b.content === undefined ? field.content ?? "" : fieldContent(field.type, b.content),
      b.archived === undefined ? field.archived : b.archived ? 1 : 0, now(),
      b.answerKey === undefined ? field.answer_key ?? "" : serializeKey(field.type, b.answerKey),
      points, field.id,
    )
    .run();
  await db.prepare(`UPDATE notebooks SET updated_at = ? WHERE id = ?`).bind(now(), nb.id).run();
  return c.json({ ok: true });
}));

/**
 * Copy one field, nudged down and right, and hand back its id.
 *
 * Server-side because a picture or a prompt's illustration is a file under
 * this notebook's prefix: the copy needs its own, or deleting one box's
 * picture would take the other's with it. Everything the teacher set — the
 * words, the options, a link's address — comes across; nobody's answers do,
 * because answers belong to a field id and the copy has a new one.
 */
app.post("/api/notebooks/:id/fields/:fieldId/duplicate", handler(async (c) => {
  const { nb } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const f = await db
    .prepare(
      `SELECT f.*, p.width AS page_w, p.height AS page_h FROM fields f JOIN pages p ON p.id = f.page_id
        WHERE f.id = ? AND f.notebook_id = ? AND f.archived = 0`,
    )
    .bind(param(c, "fieldId"), nb.id)
    .first<any>();
  if (!f) throw new HttpError(404, "Field not found");

  const id = uid();
  let mediaKey: string | null = null;
  if (f.media_key) {
    mediaKey = `notebooks/${nb.id}/fields/${uid()}`;
    await storage.copy(f.media_key, mediaKey);
  }
  // Offset, but never off the page: a box against the bottom edge is copied upward.
  const nudge = 12;
  const x = f.x + nudge + f.w <= f.page_w ? f.x + nudge : Math.max(0, f.x - nudge);
  const y = f.y + nudge + f.h <= f.page_h ? f.y + nudge : Math.max(0, f.y - nudge);
  await db.batch([
    db.prepare(
      `INSERT INTO fields (id, notebook_id, page_id, type, x, y, w, h, label, options, prompt, content, media_key, answer_key, points, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).bind(id, nb.id, f.page_id, f.type, x, y, f.w, f.h, f.label ?? "", f.options ?? "[]", f.prompt ?? "", f.content ?? "", mediaKey, f.answer_key ?? "", f.points ?? 1, now(), now()),
    db.prepare(`UPDATE notebooks SET updated_at = ? WHERE id = ?`).bind(now(), nb.id),
  ]);
  return c.json({ field: { id } });
}));

const MAX_FIELD_MEDIA_BYTES = 6 * 1024 * 1024;

/** Attach a teacher-supplied image — a prompt illustration or a `figure` block. */
/**
 * A spoken comment on a page.
 *
 * Saying it is faster than typing it and lands warmer, which is the whole
 * reason to have this. The recording lives under the notebook's own prefix so
 * deleting the notebook sweeps it with everything else, and the key is handed
 * back for the annotation layer to carry — no row of its own to keep in step.
 */
app.post("/api/notebooks/:id/comment-audio", handler(async (c) => {
  const { nb } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const form = await c.req.parseBody();
  const file = form["file"] as File | undefined;
  if (!file) throw new HttpError(400, "No recording uploaded");
  if (!/^audio\//.test(file.type)) throw new HttpError(400, "That needs to be an audio recording");
  if (file.size > MAX_COMMENT_AUDIO_BYTES) throw new HttpError(413, "Recordings are limited to 8MB");
  const key = `notebooks/${nb.id}/comments/${uid()}`;
  await storage.put(key, await file.arrayBuffer(), { contentType: file.type });
  return c.json({ key });
}));

/** Any member may listen: a spoken comment is no use if the student can't hear it. */
app.get("/api/notebooks/:id/comment-audio", handler(async (c) => {
  const { nb } = await notebookAccess(c, param(c, "id"));
  const key = c.req.query("key") || "";
  if (!key.startsWith(`notebooks/${nb.id}/comments/`)) throw new HttpError(400, "Invalid recording key");
  const obj = await storage.get(key);
  if (!obj) throw new HttpError(404, "Recording not found");
  return new Response(await obj.arrayBuffer(), {
    headers: fileHeaders(obj.contentType || "audio/webm", "private, max-age=31536000, immutable"),
  });
}));

app.post("/api/notebooks/:id/fields/:fieldId/media", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const fieldId = param(c, "fieldId");
  const field = await db
    .prepare(`SELECT id FROM fields WHERE id = ? AND notebook_id = ?`)
    .bind(fieldId, nb.id)
    .first();
  if (!field) throw new HttpError(404, "Field not found");

  const form = await c.req.parseBody();
  const file = form["file"] as File | undefined;
  if (!file) throw new HttpError(400, "No image uploaded");
  // No SVG: it's a document that can carry script, not a picture.
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new HttpError(400, "That needs to be a PNG, JPEG, WebP or GIF image");
  if (file.size > MAX_FIELD_MEDIA_BYTES) throw new HttpError(413, "Images are limited to 6MB");

  const key = `notebooks/${nb.id}/fields/${fieldId}-${uid()}`;
  await storage.put(key, withoutPhotoDetails(await file.arrayBuffer()), { contentType: file.type });
  await db
    .prepare(`UPDATE fields SET media_key = ?, updated_at = ? WHERE id = ?`)
    .bind(key, now(), fieldId)
    .run();
  return c.json({ ok: true });
}));

app.get("/api/notebooks/:id/fields/:fieldId/media", handler(async (c) => {
  const { nb } = await notebookAccess(c, param(c, "id"));
  const field = await db
    .prepare(`SELECT media_key FROM fields WHERE id = ? AND notebook_id = ?`)
    .bind(param(c, "fieldId"), nb.id)
    .first<any>();
  if (!field?.media_key) throw new HttpError(404, "No image on this field");
  const obj = await storage.get(field.media_key);
  if (!obj) throw new HttpError(404, "Image not found");
  return new Response(await obj.arrayBuffer(), {
    headers: fileHeaders(obj.contentType ?? "image/png", "private, max-age=3600"),
  });
}));

app.delete("/api/notebooks/:id/fields/:fieldId/media", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  await db
    .prepare(`UPDATE fields SET media_key = NULL, updated_at = ? WHERE id = ? AND notebook_id = ?`)
    .bind(now(), param(c, "fieldId"), nb.id)
    .run();
  return c.json({ ok: true });
}));

app.delete("/api/notebooks/:id/fields/:fieldId", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  await db
    .prepare(`UPDATE fields SET archived = 1, updated_at = ? WHERE id = ? AND notebook_id = ?`)
    .bind(now(), param(c, "fieldId"), nb.id)
    .run();
  return c.json({ ok: true });
}));

app.patch("/api/notebooks/:id", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const b = await c.req.json<{
    title?: string; accentColor?: string; clearCover?: boolean;
    /** Put the notebook away (or bring it back) for the whole class at once. */
    archived?: boolean;
    /** Whether students may print and download its pages. */
    allowExport?: boolean;
  }>();
  if (b.accentColor && !/^#[0-9A-Fa-f]{6}$/.test(b.accentColor)) throw new HttpError(400, "Invalid color");
  await db
    .prepare(
      `UPDATE notebooks SET title = ?, accent_color = ?, cover_key = ?, archived = ?, allow_export = ?, updated_at = ?
        WHERE id = ?`,
    )
    .bind(
      b.title?.trim() || nb.title,
      b.accentColor ?? nb.accent_color ?? "#2E7D6B",
      b.clearCover ? null : nb.cover_key,
      b.archived === undefined ? (nb.archived ?? 0) : b.archived ? 1 : 0,
      b.allowExport === undefined ? (nb.allow_export ?? 1) : b.allowExport ? 1 : 0,
      now(),
      nb.id,
    )
    .run();
  return c.json({ ok: true });
}));

/**
 * Retract a published class notebook: take it back from students.
 *
 * Status goes back to draft, which is the one switch every student and family
 * route already reads — the notebook, its assignments and their grades leave
 * students' lists and stop opening, all at once. Nothing is deleted: each
 * student's copy, their answers and every grade stay exactly where they are,
 * and publishing again hands all of it back. It's also the step before a
 * delete, so a teacher can't delete work students are in the middle of with
 * a single press.
 */
app.post("/api/notebooks/:id/retract", handler(async (c) => {
  const { nb } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  if (nb.kind !== "class") throw new HttpError(400, "Only a class notebook is published to students");
  if (nb.status !== "published") throw new HttpError(400, "This notebook isn't with students right now, so there's nothing to retract.");
  const stamp = now();
  await db
    .prepare(`UPDATE notebooks SET status = 'draft', retracted_at = ?, updated_at = ? WHERE id = ?`)
    .bind(stamp, stamp, nb.id)
    .run();
  return c.json({ ok: true });
}));

/**
 * What deleting this notebook would take with it, in numbers a teacher can
 * weigh: students who have written anything, assignments and grades, and the
 * assignments that were posted to Google Classroom (those posts live in
 * Classroom, so the teacher is shown where they are to remove them there).
 */
async function notebookImpact(notebookId: string) {
  const [work, assignments, graded, classroom] = await db.batch([
    db.prepare(
      `SELECT COUNT(*) AS n FROM instances i
        WHERE i.notebook_id = ?
          AND (EXISTS (SELECT 1 FROM layers l WHERE l.instance_id = i.id AND l.kind = 'student' AND COALESCE(l.byte_length, 0) > 0)
               OR EXISTS (SELECT 1 FROM field_values v WHERE v.instance_id = i.id))`,
    ).bind(notebookId),
    db.prepare(`SELECT COUNT(*) AS n FROM assignments WHERE notebook_id = ?`).bind(notebookId),
    db.prepare(
      `SELECT COUNT(*) AS n FROM submissions s JOIN assignments a ON a.id = s.assignment_id
        WHERE a.notebook_id = ? AND (s.graded_at IS NOT NULL OR s.returned_at IS NOT NULL)`,
    ).bind(notebookId),
    db.prepare(
      `SELECT id, title, google_coursework_link AS link FROM assignments
        WHERE notebook_id = ? AND google_coursework_id IS NOT NULL AND google_coursework_id <> ''
        ORDER BY created_at`,
    ).bind(notebookId),
  ]);
  const count = (r: any) => Number(r.results?.[0]?.n ?? 0);
  return {
    studentsWithWork: count(work),
    assignments: count(assignments),
    grades: count(graded),
    classroomPosts: ((classroom.results ?? []) as any[]).map((r) => ({ id: r.id, title: r.title, link: r.link ?? null })),
  };
}

app.get("/api/notebooks/:id/impact", handler(async (c) => {
  const { nb } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  if (nb.kind !== "class") throw new HttpError(400, "That isn't a class notebook");
  return c.json({
    title: nb.title,
    status: nb.status,
    everPublished: !!nb.last_published_at,
    ...(await notebookImpact(nb.id)),
  });
}));

/**
 * Delete a class notebook — into the trash, for 30 days.
 *
 * Never while students have it: a published notebook has to be retracted
 * first, so the delete can't land on work someone is doing right now. One
 * that has ever been published takes the notebook's title typed back as the
 * confirmation, because what goes with it is everyone's work, every
 * assignment built from it and every grade. All of it is captured whole and
 * can be restored from the class's "Recently deleted" list until the 30 days
 * are up; then the cron job erases it.
 */
app.delete("/api/notebooks/:id", handler(async (c) => {
  const { nb, user } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  if (nb.kind !== "class") throw new HttpError(400, "That isn't a class notebook");
  if (nb.status === "published") {
    throw new HttpError(
      409,
      "Students still have this notebook. Retract it first — that takes it back from them and keeps their work — then you can delete it.",
    );
  }
  if (nb.last_published_at) {
    const confirm = (c.req.query("confirm") ?? "").trim();
    if (confirm.toLowerCase() !== String(nb.title).trim().toLowerCase()) {
      throw new HttpError(400, `Type the notebook's name exactly — "${nb.title}" — to delete it.`);
    }
  }
  const impact = await notebookImpact(nb.id);
  const bits = [
    impact.studentsWithWork ? `${impact.studentsWithWork} ${impact.studentsWithWork === 1 ? "student's" : "students'"} work` : "",
    impact.assignments ? `${impact.assignments} assignment${impact.assignments === 1 ? "" : "s"}` : "",
    impact.grades ? `${impact.grades} grade${impact.grades === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  const trashId = await trashNotebook(nb.id, user.id, bits.join(" · "));
  return c.json({ ok: true, trashId, restorableDays: TRASH_DAYS });
}));

/** Notebooks deleted from this class in the last 30 days, newest first. */
app.get("/api/classes/:id/trash", handler(async (c) => {
  const classId = param(c, "id");
  await requireClassTeacher(c, classId);
  const rows = await db
    .prepare(
      `SELECT t.id, t.label, t.detail, t.deleted_at, t.purge_after, u.name AS deleted_by_name
         FROM trash t LEFT JOIN users u ON u.id = t.deleted_by
        WHERE t.class_id = ? AND t.kind = 'notebook' AND t.restored_at IS NULL AND t.purged_at IS NULL
        ORDER BY t.deleted_at DESC`,
    )
    .bind(classId)
    .all<any>();
  return c.json({
    items: (rows.results ?? []).map((r) => ({
      id: r.id, title: r.label, detail: r.detail ?? "", deletedAt: r.deleted_at,
      purgeAfter: r.purge_after, deletedBy: r.deleted_by_name ?? null,
    })),
  });
}));

/** Notebooks deleted in the last 30 days from every class the caller teaches. */
app.get("/api/my/trash", handler(async (c) => {
  const user = await requireUser(c);
  const rows = await db
    .prepare(
      `SELECT t.id, t.label, t.detail, t.deleted_at, t.purge_after, t.class_id, cl.name AS class_name, u.name AS deleted_by_name
         FROM trash t
         JOIN classes cl ON cl.id = t.class_id
         LEFT JOIN users u ON u.id = t.deleted_by
        WHERE t.kind = 'notebook' AND t.restored_at IS NULL AND t.purged_at IS NULL
          AND (cl.owner_id = ? OR EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = cl.id AND e.user_id = ? AND e.role = 'teacher' AND e.status = 'active'))
        ORDER BY t.deleted_at DESC`,
    )
    .bind(user.id, user.id)
    .all<any>();
  return c.json({
    items: (rows.results ?? []).map((r) => ({
      id: r.id, title: r.label, detail: r.detail ?? "", deletedAt: r.deleted_at,
      purgeAfter: r.purge_after, deletedBy: r.deleted_by_name ?? null,
      classId: r.class_id, className: r.class_name,
    })),
  });
}));

/** Bring a deleted notebook back to its class, retracted, with everything it had. */
app.post("/api/classes/:id/trash/:trashId/restore", handler(async (c) => {
  const classId = param(c, "id");
  await requireClassTeacher(c, classId);
  const t = await db
    .prepare(`SELECT id FROM trash WHERE id = ? AND class_id = ? AND kind = 'notebook'`)
    .bind(param(c, "trashId"), classId)
    .first<{ id: string }>();
  if (!t) throw new HttpError(404, "Not found");
  await restoreFromTrash(t.id);
  return c.json({ ok: true });
}));

const MAX_COVER_BYTES = 4 * 1024 * 1024;

/** Upload a cover image for the notebook tile. */
app.post("/api/notebooks/:id/cover", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const form = await c.req.parseBody();
  const file = form["file"] as File | undefined;
  if (!file) throw new HttpError(400, "No image uploaded");
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
    throw new HttpError(400, "Cover must be a PNG, JPEG, WebP or GIF image");
  }
  if (file.size > MAX_COVER_BYTES) throw new HttpError(413, "Cover images are limited to 4MB");

  const key = `notebooks/${nb.id}/cover-${uid()}`;
  await storage.put(key, withoutPhotoDetails(await file.arrayBuffer()), { contentType: file.type });
  await db
    .prepare(`UPDATE notebooks SET cover_key = ?, updated_at = ? WHERE id = ?`)
    .bind(key, now(), nb.id)
    .run();
  return c.json({ ok: true, coverKey: key });
}));

app.get("/api/notebooks/:id/cover", handler(async (c) => {
  const { nb } = await notebookAccess(c, param(c, "id"));
  if (!nb.cover_key) throw new HttpError(404, "No cover set");
  const obj = await storage.get(nb.cover_key);
  if (!obj) throw new HttpError(404, "Cover not found");
  return new Response(await obj.arrayBuffer(), {
    headers: fileHeaders(obj.contentType ?? "image/png", "private, max-age=3600"),
  });
}));

/**
 * Teacher annotations on the master page — worked examples, callouts, model
 * answers. Distinct from marking one student's copy: this is part of the
 * template, so it reaches everyone, and it follows the same draft/publish rule
 * as pages and fields.
 */
app.get("/api/notebooks/:id/annotations", handler(async (c) => {
  const { nb, isTeacher } = await notebookAccess(c, param(c, "id"));
  const rows = await db
    .prepare(`SELECT page_id, draft_data, published_data, rev FROM page_annotations WHERE notebook_id = ?`)
    .bind(nb.id)
    .all<any>();
  // Students only ever see what has been published.
  return c.json({
    annotations: (rows.results ?? []).map((r) => ({
      pageId: r.page_id,
      data: isTeacher ? r.draft_data : r.published_data,
      publishedData: r.published_data,
      rev: r.rev,
      unpublished: isTeacher ? r.draft_data !== r.published_data : false,
    })),
  });
}));

app.put("/api/notebooks/:id/annotations/:pageId", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const pageId = param(c, "pageId");
  const page = await db
    .prepare(`SELECT id FROM pages WHERE id = ? AND notebook_id = ?`)
    .bind(pageId, nb.id)
    .first();
  if (!page) throw new HttpError(404, "Page not found");

  const { data } = await c.req.json<{ data: string }>();
  if (typeof data !== "string") throw new HttpError(400, "data must be a string");
  if (data.length > MAX_LAYER_BYTES) throw new HttpError(413, "That page has too much ink to save");

  const existing = await db
    .prepare(`SELECT page_id, rev FROM page_annotations WHERE page_id = ?`)
    .bind(pageId)
    .first<any>();
  if (existing) {
    await db
      .prepare(`UPDATE page_annotations SET draft_data = ?, rev = ?, updated_at = ? WHERE page_id = ?`)
      .bind(data, existing.rev + 1, now(), pageId)
      .run();
    return c.json({ ok: true, rev: existing.rev + 1 });
  }
  await db
    .prepare(
      `INSERT INTO page_annotations (page_id, notebook_id, draft_data, published_data, rev, updated_at)
       VALUES (?, ?, ?, '', 1, ?)`,
    )
    .bind(pageId, nb.id, data, now())
    .run();
  return c.json({ ok: true, rev: 1 });
}));

/**
 * Throw away every unpublished annotation, back to what students already have.
 *
 * The only draft state a notebook carries once it's published is the
 * teacher's own ink on the master pages — pages and fields are already live
 * the moment they're made, so there is nothing else here to discard. Refused
 * once nothing is actually pending, so the button that triggers this can't be
 * pressed into doing nothing and calling it a success.
 */
app.post("/api/notebooks/:id/discard-drafts", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  const pending = await db
    .prepare(`SELECT COUNT(*) AS n FROM page_annotations WHERE notebook_id = ? AND draft_data <> published_data`)
    .bind(nb.id)
    .first<{ n: number }>();
  if (!pending?.n) throw new HttpError(400, "Nothing to discard — there's no unsent writing on this notebook.");
  await db
    .prepare(`UPDATE page_annotations SET draft_data = published_data, updated_at = ? WHERE notebook_id = ?`)
    .bind(now(), nb.id)
    .run();
  return c.json({ ok: true, discarded: pending.n });
}));

/**
 * Publish / "Update Student Notebooks".
 *
 * Because student work is anchored to page and field UUIDs, propagation is
 * additive: we provision an instance row for any student who lacks one and
 * report what changed. Nothing student-authored is ever rewritten here.
 */
app.post("/api/notebooks/:id/publish", handler(async (c) => {
  const { nb, isTeacher } = requireNotebookTeacher(await notebookAccess(c, param(c, "id")));
  // Publishing hands a copy to every student in the class — a class notebook's
  // business only. A student's own notebook is already theirs.
  if ((nb.kind ?? "class") !== "class") throw new HttpError(400, "Only a class notebook is published to students");

  const since = nb.last_published_at ?? "";
  const stamp = now();
  /*
   * One batch. The counts are read before anything changes; drafts are
   * promoted; every active student without a copy gets one in a single
   * INSERT … SELECT (OR IGNORE settles a student who opened it a moment ago);
   * and the notebook is marked published. It was a query and an insert per
   * student — sixty round trips for a class of thirty.
   */
  const [counts, , provisionedRes] = await db.batch([
    db.prepare(
      `SELECT (SELECT COUNT(*) FROM pages WHERE notebook_id = ?1 AND created_at > ?2) AS pages_added,
              (SELECT COUNT(*) FROM pages WHERE notebook_id = ?1 AND archived = 1) AS pages_archived,
              (SELECT COUNT(*) FROM fields WHERE notebook_id = ?1 AND updated_at > ?2) AS fields_changed,
              (SELECT COUNT(*) FROM page_annotations WHERE notebook_id = ?1 AND draft_data <> published_data) AS annotations`,
    ).bind(nb.id, since),
    // Promote annotation drafts so they reach students with this update.
    db.prepare(`UPDATE page_annotations SET published_data = draft_data, published_at = ? WHERE notebook_id = ?`)
      .bind(stamp, nb.id),
    db.prepare(
      `INSERT OR IGNORE INTO instances (id, notebook_id, class_id, student_id, created_at)
       SELECT ${SQL_UUID}, ?, ?, e.user_id, ?
         FROM enrollments e
        WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'active'`,
    ).bind(nb.id, nb.class_id, stamp, nb.class_id),
    db.prepare(`UPDATE notebooks SET status = 'published', last_published_at = ?, retracted_at = NULL, updated_at = ? WHERE id = ?`)
      .bind(stamp, stamp, nb.id),
  ]);
  const n = (counts.results?.[0] ?? {}) as { pages_added: number; pages_archived: number; fields_changed: number; annotations: number };
  const summary = nb.last_published_at
    ? { pagesAdded: n.pages_added ?? 0, pagesArchived: n.pages_archived ?? 0, fieldsChanged: n.fields_changed ?? 0 }
    : null;
  const provisioned = provisionedRes.meta?.changes ?? 0;
  const pendingAnnotations = { n: n.annotations ?? 0 };

  return c.json({ ok: true, provisioned, summary, annotationsPublished: pendingAnnotations?.n ?? 0 });
}));

/** Notebooks visible to the signed-in student, across all their classes. */
app.get("/api/my/notebooks", handler(async (c) => {
  const user = await requireUser(c);
  const rows = await db
    .prepare(
      `SELECT n.id, n.title, n.page_count, n.updated_at, n.accent_color AS notebook_color,
              n.cover_key IS NOT NULL AS has_cover, c.id AS class_id, c.name AS class_name, c.accent_color
         FROM notebooks n
         JOIN classes c ON c.id = n.class_id
         JOIN enrollments e ON e.class_id = c.id AND e.user_id = ? AND e.status = 'active'
        WHERE n.status = 'published' AND n.archived = 0 AND c.archived = 0
          -- The class's notebooks, and the caller's own book — never a classmate's.
          AND (COALESCE(n.kind, 'class') = 'class' OR (n.kind = 'student' AND n.owner_id = ?))
        ORDER BY n.updated_at DESC`,
    )
    .bind(user.id, user.id)
    .all();
  return c.json({ notebooks: rows.results ?? [] });
}));

// ---------- starting a notebook without a source document ----------

/** Create the pages a template describes, in one go. */
export async function fillFromTemplate(notebookId: string, pages: number, pattern: string, color: string) {
  // One statement for every page, numbered by a counting CTE, then the count —
  // a single batch where a two-hundred-page template was two hundred inserts.
  await db.batch([
    db.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO pages (id, notebook_id, seq, asset_key, source_index, width, height, pattern, pattern_color, created_at)
       SELECT ${SQL_UUID}, ?, i, '', -1, 612, 792, ?, ?, ? FROM n`,
    ).bind(pages, notebookId, pattern, color, now()),
    db.prepare(
      `UPDATE notebooks SET updated_at = ?,
              page_count = (SELECT COUNT(*) FROM pages WHERE notebook_id = ? AND archived = 0)
        WHERE id = ?`,
    ).bind(now(), notebookId, notebookId),
  ]);
}

/** The catalog, so the client never hard-codes a second copy of it. */
app.get("/api/notebook-templates", handler(async (c) => {
  const user = await requireUser(c);
  const audience = user.role === "teacher" ? "teacher" : "student";
  return c.json({ templates: TEMPLATES.filter((t) => t.audience === "both" || t.audience === audience) });
}));

/** A class notebook that starts as blank pages rather than an upload. */
app.post("/api/classes/:id/notebooks/blank", handler(async (c) => {
  const classId = param(c, "id");
  const teacher = await requireClassTeacher(c, classId);
  await requireNotebookRoom(teacher);
  const body = await c.req.json<{ title?: string; template?: string; pages?: number; pattern?: string; color?: string }>();

  const preset = body.template ? templateFor(body.template) : null;
  if (body.template && !preset) throw new HttpError(400, "Unknown template");
  const pages = Math.floor(body.pages ?? preset?.pages ?? 0);
  const pattern = body.pattern ?? preset?.pattern ?? "";
  const color = body.color ?? preset?.color ?? "";
  if (!PAGE_PATTERNS.includes(pattern)) throw new HttpError(400, "Unknown page pattern");
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new HttpError(400, "Rule color must be a hex value");
  if (!Number.isFinite(pages) || pages < 1) throw new HttpError(400, "A notebook needs at least one page");
  if (pages > MAX_TEMPLATE_PAGES) throw new HttpError(400, `A notebook can start with at most ${MAX_TEMPLATE_PAGES} pages`);

  const notebookId = uid();
  await db
    .prepare(
      `INSERT INTO notebooks (id, class_id, owner_id, title, source_name, asset_key, page_count, status, kind, created_at, updated_at)
       VALUES (?, ?, ?, ?, '', '', 0, 'draft', 'class', ?, ?)`,
    )
    .bind(notebookId, classId, teacher.id, body.title?.trim() || preset?.label || "Untitled notebook", now(), now())
    .run();
  await fillFromTemplate(notebookId, pages, pattern, color);
  return c.json({ notebook: { id: notebookId } });
}));

/**
 * A personal notebook: the user's own, outside any class.
 *
 * Deliberately not shareable and not assignable. It exists so a student can
 * keep their own notes in the same tool they do their coursework in, without
 * that turning into another thing a teacher can see.
 */
app.post("/api/my/personal-notebooks", handler(async (c) => {
  const user = await requireUser(c);
  const body = await c.req.json<{ title?: string; template?: string; pages?: number; pattern?: string; color?: string }>();

  const preset = body.template ? templateFor(body.template) : null;
  if (body.template && !preset) throw new HttpError(400, "Unknown template");
  const pages = Math.floor(body.pages ?? preset?.pages ?? 0);
  const pattern = body.pattern ?? preset?.pattern ?? "";
  const color = body.color ?? preset?.color ?? "";
  if (!PAGE_PATTERNS.includes(pattern)) throw new HttpError(400, "Unknown page pattern");
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new HttpError(400, "Rule color must be a hex value");
  if (!Number.isFinite(pages) || pages < 1) throw new HttpError(400, "A notebook needs at least one page");
  if (pages > MAX_TEMPLATE_PAGES) throw new HttpError(400, `A notebook can start with at most ${MAX_TEMPLATE_PAGES} pages`);

  const notebookId = uid();
  await db
    .prepare(
      `INSERT INTO notebooks (id, class_id, owner_id, title, source_name, asset_key, page_count, status, kind, created_at, updated_at)
       VALUES (?, '', ?, ?, '', '', 0, 'published', 'personal', ?, ?)`,
    )
    .bind(notebookId, user.id, body.title?.trim() || preset?.label || "My notebook", now(), now())
    .run();
  await fillFromTemplate(notebookId, pages, pattern, color);
  return c.json({ notebook: { id: notebookId } });
}));

/** A personal notebook that starts from the user's own PDF. */
app.post("/api/my/personal-notebooks/upload", handler(async (c) => {
  const user = await requireUser(c);
  const form = await c.req.parseBody();
  const file = form["file"] as File | undefined;
  const title = String(form["title"] ?? "").trim();
  if (!file) throw new HttpError(400, "No file uploaded");
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new HttpError(413, `That file is ${(file.size / 1048576).toFixed(1)}MB — the limit is 25MB.`);
  }

  const notebookId = uid();
  const assetKey = `notebooks/${notebookId}/${uid()}.pdf`;
  await storage.put(assetKey, await file.arrayBuffer(), { contentType: "application/pdf" });
  await db
    .prepare(
      `INSERT INTO notebooks (id, class_id, owner_id, title, source_name, asset_key, page_count, status, kind, created_at, updated_at)
       VALUES (?, '', ?, ?, ?, ?, 0, 'published', 'personal', ?, ?)`,
    )
    .bind(notebookId, user.id, title || file.name.replace(/\.[^.]+$/, ""), file.name, assetKey, now(), now())
    .run();
  return c.json({ notebook: { id: notebookId, assetKey } });
}));

/** The user's own notebooks, newest first. */
app.get("/api/my/personal-notebooks", handler(async (c) => {
  const user = await requireUser(c);
  const rows = await db
    .prepare(
      `SELECT n.id, n.title, n.page_count, n.updated_at, n.accent_color,
              n.cover_key IS NOT NULL AS has_cover,
              p.asset_key AS first_asset_key, p.source_index AS first_source_index,
              p.width AS first_width, p.height AS first_height,
              p.pattern AS first_pattern, p.pattern_color AS first_pattern_color
         FROM notebooks n
         LEFT JOIN pages p ON p.id = (
           SELECT id FROM pages WHERE notebook_id = n.id AND archived = 0 ORDER BY seq LIMIT 1
         )
        WHERE n.kind = 'personal' AND n.owner_id = ?
        ORDER BY n.updated_at DESC`,
    )
    .bind(user.id)
    .all<any>();
  return c.json({ notebooks: rows.results ?? [] });
}));

/** Delete a personal notebook and everything in it. Only the owner, only their own. */
app.delete("/api/my/personal-notebooks/:id", handler(async (c) => {
  const user = await requireUser(c);
  const nb = await db
    .prepare(`SELECT * FROM notebooks WHERE id = ? AND kind = 'personal' AND owner_id = ?`)
    .bind(param(c, "id"), user.id)
    .first<any>();
  if (!nb) throw new HttpError(404, "Notebook not found");
  await deleteNotebookCascade(nb.id);
  return c.json({ ok: true });
}));

/** Remove a notebook and everything anchored to it, in both databases. */
export async function deleteNotebookCascade(notebookId: string) {
  const instances = await db.prepare(`SELECT id FROM instances WHERE notebook_id = ?`).bind(notebookId).all<any>();
  for (const inst of instances.results ?? []) {
    await db
      .prepare(`DELETE FROM layer_chunks WHERE layer_id IN (SELECT id FROM layers WHERE instance_id = ?)`)
      .bind(inst.id)
      .run();
    await db.prepare(`DELETE FROM layers WHERE instance_id = ?`).bind(inst.id).run();
    await db.prepare(`DELETE FROM field_values WHERE instance_id = ?`).bind(inst.id).run();
  }
  await db.prepare(`DELETE FROM instances WHERE notebook_id = ?`).bind(notebookId).run();
  await db.prepare(`DELETE FROM fields WHERE notebook_id = ?`).bind(notebookId).run();
  // The teacher's own ink on the master pages, which was being left behind as
  // orphan rows keyed to a notebook that no longer existed.
  await db.prepare(`DELETE FROM page_annotations WHERE notebook_id = ?`).bind(notebookId).run();
  await db.prepare(`DELETE FROM pages WHERE notebook_id = ?`).bind(notebookId).run();
  // A link to a notebook that's gone opens nothing.
  await db.prepare(`DELETE FROM notebook_shares WHERE notebook_id = ?`).bind(notebookId).run();
  await db.prepare(`DELETE FROM notebooks WHERE id = ?`).bind(notebookId).run();

  /*
   * Everything this notebook owns in R2, in one sweep — the ink, but also the
   * source PDF, the cover, field media and student uploads, every one of which
   * was previously left in the bucket forever. They all share the notebook's
   * key prefix, which is precisely why the prefix is shaped that way.
   */
  const objects = await storage.listAll(`notebooks/${notebookId}/`);
  await storage.deleteMany(objects.keys.map((o) => o.key));
}

/**
 * A student's own notebook inside a class.
 *
 * It sits in the class so it's alongside the coursework it relates to, and the
 * teacher can look in — but it is deliberately outside the sync: no instances
 * are provisioned for anyone else, it can't be assigned, and the teacher can't
 * push pages into it. The student is the author, and the notebook is theirs.
 */
async function requireClassStudent(c: any, classId: string) {
  const { user, isTeacher } = await requireClassMember(c, classId);
  if (isTeacher) {
    throw new HttpError(400, "Teachers make class notebooks — this is for a student's own notebook");
  }
  return user;
}

app.post("/api/classes/:id/my-notebooks", handler(async (c) => {
  const classId = param(c, "id");
  const user = await requireClassStudent(c, classId);
  const body = await c.req.json<{ title?: string; template?: string; pages?: number; pattern?: string; color?: string }>();

  const preset = body.template ? templateFor(body.template) : null;
  if (body.template && !preset) throw new HttpError(400, "Unknown template");
  const pages = Math.floor(body.pages ?? preset?.pages ?? 0);
  const pattern = body.pattern ?? preset?.pattern ?? "";
  const color = body.color ?? preset?.color ?? "";
  if (!PAGE_PATTERNS.includes(pattern)) throw new HttpError(400, "Unknown page pattern");
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new HttpError(400, "Rule color must be a hex value");
  if (!Number.isFinite(pages) || pages < 1) throw new HttpError(400, "A notebook needs at least one page");
  if (pages > MAX_TEMPLATE_PAGES) throw new HttpError(400, `A notebook can start with at most ${MAX_TEMPLATE_PAGES} pages`);

  const notebookId = uid();
  await db
    .prepare(
      `INSERT INTO notebooks (id, class_id, owner_id, title, source_name, asset_key, page_count, status, kind, created_at, updated_at)
       VALUES (?, ?, ?, ?, '', '', 0, 'published', 'student', ?, ?)`,
    )
    .bind(notebookId, classId, user.id, body.title?.trim() || preset?.label || "My notebook", now(), now())
    .run();
  await fillFromTemplate(notebookId, pages, pattern, color);
  return c.json({ notebook: { id: notebookId } });
}));

/** The same, starting from the student's own PDF. */
app.post("/api/classes/:id/my-notebooks/upload", handler(async (c) => {
  const classId = param(c, "id");
  const user = await requireClassStudent(c, classId);
  const form = await c.req.parseBody();
  const file = form["file"] as File | undefined;
  const title = String(form["title"] ?? "").trim();
  if (!file) throw new HttpError(400, "No file uploaded");
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new HttpError(413, `That file is ${(file.size / 1048576).toFixed(1)}MB — the limit is 25MB.`);
  }

  const notebookId = uid();
  const assetKey = `notebooks/${notebookId}/${uid()}.pdf`;
  await storage.put(assetKey, await file.arrayBuffer(), { contentType: "application/pdf" });
  await db
    .prepare(
      `INSERT INTO notebooks (id, class_id, owner_id, title, source_name, asset_key, page_count, status, kind, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 'published', 'student', ?, ?)`,
    )
    .bind(notebookId, classId, user.id, title || file.name.replace(/\.[^.]+$/, ""), file.name, assetKey, now(), now())
    .run();
  return c.json({ notebook: { id: notebookId, assetKey } });
}));

/** Delete a student's own class notebook. Only the owner, only their own. */
app.delete("/api/classes/:classId/my-notebooks/:id", handler(async (c) => {
  const user = await requireUser(c);
  const nb = await db
    .prepare(`SELECT * FROM notebooks WHERE id = ? AND kind = 'student' AND owner_id = ?`)
    .bind(param(c, "id"), user.id)
    .first<any>();
  if (!nb) throw new HttpError(404, "Notebook not found");
  await deleteNotebookCascade(nb.id);
  return c.json({ ok: true });
}));
