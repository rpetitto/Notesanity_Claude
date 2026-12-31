import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  Archive, BookOpen, Check, HeartHandshake, ChevronDown, ClipboardList, Copy, Eye, GraduationCap, Palette, Plus,
  RefreshCw, RotateCcw, Settings2, Trash2, Undo2, Upload, UserPlus, UserX, Users,
} from "lucide-react";
import { DeleteNotebookDialog, RecentlyDeleted, RetractNotebookModal } from "../components/NotebookLifecycle";
import { toast } from "sonner";
import Gradebook from "./Gradebook";
import PageThumb from "../components/PageThumb";
import NewNotebookModal from "../components/NewNotebookModal";
import StudentAssignmentNav, {
  WORK_EMPTY, bucketAssignments, type WorkTab,
} from "../components/StudentAssignmentNav";
import Shell, { Avatar, EmptyState, ErrorNote, Spinner } from "../components/Shell";
import Tour from "../components/Tour";
import { AssignmentCard, type AssignmentCardData } from "./TeacherAssignments";
import { Button, ButtonLink, buttonClass, Card, CardLink, Chip, ConfirmModal, IconButton, Input, Label, Menu, Modal, Select, Textarea, type MenuItem } from "../components/ui";
import { api, assetUrl, pageSource, type AssignmentSummary, type PageRec } from "../lib/api";
import { useSession } from "../lib/session";
import { cn, formatDue, isOverdue, relativeTime, DEFAULT_ACCENT, dueLabel } from "../lib/utils";
import { driveFileAsPdf, hasDrivePicker, pickDriveFile } from "../lib/google";
import GoogleIcon from "../components/GoogleIcon";
import FamilyAccessModal from "../components/FamilyAccessModal";
import { confirmDialog } from "../components/ConfirmDialog";

const QUICK_EMOJI = ["📚", "🔬", "🧮", "🎨", "🎵", "🌍", "⚗️", "📐", "🏛️", "💻", "✍️", "🧪", "📊", "🎭", "⚽", "🌱"];
const SWATCHES = [
  "#2E7D6B", "#20302C", "#3F6C9E", "#7A5C8E", "#C4703F",
  "#D9A441", "#A3341F", "#4F7A3A",
];

/** Local view of an assignment row that also carries the notebook's color, since
 * `AssignmentSummary` (shared with other owners' code) doesn't declare it. */
type ClassAssignmentRow = AssignmentSummary & Partial<AssignmentCardData>;

interface ClassDetail {
  /** Teachers only: how many couldn't join because no parent agreed, since they last pressed OK. */
  tooYoung?: number;
  id: string;
  name: string;
  section: string;
  accent_color: string;
  emoji?: string;
  hasCover?: boolean;
  source: "manual" | "classroom";
  join_code: string;
  joinCode?: string;
  archived: number;
  /** Optional details a teacher keeps about the class; blank until filled in. */
  description?: string;
  room?: string;
  level?: string;
  year?: string;
  subject?: string;
  created_at: string;
  updated_at: string;
}

interface RosterRow {
  id: string;
  email: string;
  name: string;
  picture: string | null;
  role: "teacher" | "student";
  status: string;
  backfill_pending: number;
  /** Under 13, with a parent's yes. One who is still waiting for it isn't marked. */
  under_13?: number;
  joined_at: string;
}

export interface ClassNotebook {
  id: string;
  title: string;
  status: "draft" | "published";
  page_count: number;
  updated_at: string;
  accent_color?: string;
  has_cover?: number;
  first_asset_key?: string | null;
  first_source_index?: number | null;
  first_width?: number | null;
  first_height?: number | null;
  first_pattern?: string | null;
  first_pattern_color?: string | null;
  /** "class" is the teacher's; "student" is one a student made for themselves. */
  kind?: string;
  owner_id?: string;
  owner_name?: string | null;
  /** Put away by the teacher: hidden from students, still here for them. */
  archived?: number;
  /** Set when a teacher took a published notebook back from students. */
  retracted_at?: string | null;
  last_published_at?: string | null;
}

interface TeacherRow {
  id: string;
  name: string;
  email: string;
  picture: string | null;
  is_owner: number;
}

interface ClassResponse {
  class: ClassDetail;
  myRole: "teacher" | "student";
  roster: RosterRow[];
  teachers: TeacherRow[];
  notebooks: ClassNotebook[];
  me: { id: string };
}

interface BackfillStudent {
  id: string;
  name: string;
  email: string;
  picture: string | null;
  joined_at: string;
}

interface BackfillAssignment {
  id: string;
  title: string;
  due_at: string | null;
  release_at: string | null;
  grading: "none" | "complete" | "points" | "letter";
  points_max: number;
}

interface BackfillResponse {
  students: BackfillStudent[];
  assignments: BackfillAssignment[];
}

type Tab = "notebooks" | "assignments" | "roster" | "gradebook";

const TABS: { key: Tab; label: string; studentLabel?: string; icon: typeof BookOpen }[] = [
  { key: "notebooks", label: "Notebooks", icon: BookOpen },
  { key: "assignments", label: "Assignments", icon: ClipboardList },
  { key: "roster", label: "Roster", icon: Users },
  { key: "gradebook", label: "Gradebook", studentLabel: "Grades", icon: GraduationCap },
];

function useEscapeClose(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
}

/** A week from now at 11:59 pm, local — the default fresh due date for past-due work. */
function weekFromNowLocal(): string {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  d.setHours(23, 59, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const parseWhen = (iso?: string | null) => (iso ? new Date(iso.includes("T") ? iso : iso.replace(" ", "T") + "Z") : null);

/**
 * The prompt a teacher gets once students arrive after work was already set:
 * which of the class's assignments the newcomers get, and what happens to
 * due dates that have already gone by. Everything is ticked to start with;
 * anything left unticked is excused for them.
 */
function BackfillModal({
  classId,
  students,
  assignments,
  onClose,
}: {
  classId: string;
  students: BackfillStudent[];
  assignments: BackfillAssignment[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [who, setWho] = useState<Set<string>>(() => new Set(students.map((s) => s.id)));
  const [checked, setChecked] = useState<Set<string>>(() => new Set(assignments.map((a) => a.id)));
  const [moveDates, setMoveDates] = useState(true);
  const [newDue, setNewDue] = useState(weekFromNowLocal);
  useEscapeClose(onClose);

  const newDueTime = newDue ? new Date(newDue).getTime() : NaN;
  // Ticked work whose class date comes before the new one: the work a fresh date would move.
  const early = assignments.filter((a) => {
    if (!checked.has(a.id)) return false;
    const due = parseWhen(a.due_at);
    return !!due && !Number.isNaN(newDueTime) && due.getTime() < newDueTime;
  });
  const pastDue = assignments.filter((a) => checked.has(a.id) && isOverdue(a.due_at));
  const excusedCount = assignments.length - checked.size;

  const mutation = useMutation({
    mutationFn: () =>
      api.post<{ assigned: number; excused: number; students: number }>("/api/classes/" + classId + "/backfill", {
        studentIds: Array.from(who),
        assignmentIds: Array.from(checked),
        dueAt: moveDates && early.length && newDue ? new Date(newDue).toISOString() : null,
      }),
    onSuccess: async (res) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["backfill", classId] }),
        qc.invalidateQueries({ queryKey: ["gradebook", classId] }),
        qc.invalidateQueries({ queryKey: ["assignments", classId] }),
      ]);
      const people = `${res.students} student${res.students === 1 ? "" : "s"}`;
      toast.success(
        res.assigned
          ? `Assigned ${res.assigned} piece${res.assigned === 1 ? "" : "s"} of work to ${people}`
          : `Excused ${people} from the class's earlier work`,
      );
      onClose();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const flip = (set: Set<string>, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };
  const allTicked = checked.size === assignments.length;

  return (
    <Modal onClose={onClose} title="Give new students the work so far?" className="sm:max-w-xl">
      {students.length === 1 ? (
        <p className="mb-4 text-[16px] text-pine/70">
          <span className="font-display text-pine">{students[0].name}</span> joined after you'd already set work in
          this class. Choose what they should do.
        </p>
      ) : (
        <>
          <p className="mb-2 text-[16px] text-pine/70">
            These students joined after you'd already set work in this class. Choose what they should do.
          </p>
          <ul className="mb-4 flex flex-wrap gap-2" data-testid="backfill-students">
            {students.map((s) => (
              <li key={s.id}>
                <label
                  className={cn(
                    "flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border-[3px] px-3 text-[16px]",
                    who.has(s.id) ? "border-pine bg-mint/40 text-pine" : "border-pine/30 text-pine/60",
                  )}
                >
                  <input type="checkbox" checked={who.has(s.id)} onChange={() => setWho((w) => flip(w, s.id))} className="h-4 w-4 accent-pine" />
                  {s.name}
                </label>
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="mb-2 flex items-center justify-between">
        <span className="label-caps text-pine/70">Assignments</span>
        {assignments.length > 1 && (
          <button
            type="button"
            className="min-h-[44px] text-[16px] text-pine underline decoration-2 underline-offset-4"
            onClick={() => setChecked(allTicked ? new Set() : new Set(assignments.map((a) => a.id)))}
          >
            {allTicked ? "Untick all" : "Tick all"}
          </button>
        )}
      </div>
      {assignments.length === 0 && <p className="py-4 text-[16px] text-pine/70">No active assignments in this class.</p>}
      {assignments.length > 0 && (
        <ul className="space-y-2" data-testid="backfill-assignments">
          {assignments.map((a) => {
            const opens = parseWhen(a.release_at);
            const scheduled = !!opens && opens.getTime() > Date.now();
            return (
              <li key={a.id}>
                <label className="flex cursor-pointer items-center gap-3 rounded-[12px] border-[3px] border-pine px-3 py-2.5 text-[16px] hover:bg-oat">
                  <input
                    type="checkbox"
                    checked={checked.has(a.id)}
                    onChange={() => setChecked((c) => flip(c, a.id))}
                    className="h-5 w-5 shrink-0 accent-pine"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-display text-pine">{a.title}</span>
                    <span className="block text-[16px] text-pine/70">
                      {dueLabel(a.due_at)}
                      {scheduled && ` · opens ${formatDue(a.release_at)}`}
                    </span>
                  </span>
                  {isOverdue(a.due_at) && <Chip tone="warn">Past due</Chip>}
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {excusedCount > 0 && (
        <p className="mt-2 text-[16px] text-pine/70">
          {excusedCount === assignments.length ? "All of it" : `${excusedCount} unticked`} will be excused for them: it
          won't show up on their list or count as missing.
        </p>
      )}

      {early.length > 0 && (
        <fieldset className="mt-5 rounded-[12px] border-[3px] border-pine/20 p-3" data-testid="backfill-dates">
          <legend className="label-caps px-1 text-pine/70">Due dates</legend>
          <label className="flex min-h-[44px] cursor-pointer items-start gap-3 text-[16px] text-pine">
            <input type="radio" name="backfill-due" checked={moveDates} onChange={() => setMoveDates(true)} className="mt-1 h-4 w-4 accent-pine" />
            <span className="flex-1">
              Give them until a new date for anything due before it
              <input
                type="datetime-local"
                aria-label="New due date for late joiners"
                value={newDue}
                onChange={(e) => { setNewDue(e.target.value); setMoveDates(true); }}
                className="mt-2 block h-11 w-full rounded-[12px] border-[3px] border-pine px-2 text-[16px] outline-none focus:ring-[3px] focus:ring-mint"
              />
              {moveDates && (
                <span className="mt-1 block text-pine/60">
                  Moves {early.length} due date{early.length === 1 ? "" : "s"}, for these students only.
                </span>
              )}
            </span>
          </label>
          <label className="mt-2 flex min-h-[44px] cursor-pointer items-start gap-3 text-[16px] text-pine">
            <input type="radio" name="backfill-due" checked={!moveDates} onChange={() => setMoveDates(false)} className="mt-1 h-4 w-4 accent-pine" />
            <span className="flex-1">
              Keep the class's due dates
              {pastDue.length > 0 && (
                <span className="block text-pine/60">
                  {pastDue.length} {pastDue.length === 1 ? "is" : "are"} already past due and will show as missing.
                </span>
              )}
            </span>
          </label>
        </fieldset>
      )}

      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onClose}>Not now</Button>
        <Button
          type="button"
          variant="primary"
          disabled={mutation.isPending || who.size === 0 || (moveDates && early.length > 0 && !newDue)}
          onClick={() => mutation.mutate()}
        >
          {mutation.isPending
            ? "Saving…"
            : checked.size === 0
              ? "Excuse them from all of it"
              : `Assign ${checked.size} to ${who.size === 1 ? "them" : `${who.size} students`}`}
        </Button>
      </div>
    </Modal>
  );
}

function InviteModal({ classId, onClose }: { classId: string; onClose: () => void }) {
  const { org } = useSession();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  useEscapeClose(onClose);

  const mutation = useMutation({
    mutationFn: () => {
      const emails = text.split(/[,\n]/).map((e) => e.trim()).filter(Boolean);
      return api.post<{ added: number; skipped: { email: string; reason: string }[] }>(
        "/api/classes/" + classId + "/invite",
        { emails },
      );
    },
    onSuccess: async (res) => {
      await qc.invalidateQueries({ queryKey: ["class", classId] });
      // Anyone added after work was set brings up the backfill prompt.
      if (res.added > 0) qc.invalidateQueries({ queryKey: ["backfill", classId] });
      // Say "on the way", not "sent": invites are queued and go out over the
      // next few minutes, because the platform caps sends per minute.
      if (res.added > 0) {
        toast.success(`Invited ${res.added} student${res.added === 1 ? "" : "s"} — their emails are on the way`);
      } else if (!res.skipped?.length) {
        toast.success("Everyone on that list was already in this class");
      }
      for (const s of res.skipped ?? []) toast.error(`${s.email}: ${s.reason}`);
      if (res.added > 0 || !res.skipped?.length) onClose();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  return (
    <Modal onClose={onClose} title="Invite by email">
      <p className="mb-3 text-[16px] text-pine/70">
        They'll get an email inviting them in. Invites go out over a few minutes, so a large class won't all
        arrive at once.
      </p>
      {org?.solo && (
        <p className="mb-3 text-[16px] text-pine/70">
          Only add students who are 13 or older. Give younger ones the class code instead, so a parent is asked first.
        </p>
      )}
      <Label>Emails (comma or newline separated)</Label>
      <Textarea
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={5}
        placeholder="ada@school.edu, grace@school.edu"
        className="mt-1.5"
      />
      <Button
        type="button"
        variant="primary"
        disabled={!text.trim() || mutation.isPending}
        onClick={() => mutation.mutate()}
        className="mt-4 w-full"
      >
        {mutation.isPending ? "Inviting…" : "Send invites"}
      </Button>
    </Modal>
  );
}

/** Co-teachers get full control of the class, so the copy says so plainly. */
function CoTeacherModal({ classId, onClose }: { classId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  useEscapeClose(onClose);

  const add = useMutation({
    mutationFn: () =>
      api.post<{ added: number; skipped: { email: string; reason: string }[] }>(
        `/api/classes/${classId}/teachers`,
        { emails: text.split(/[\s,;]+/).map((e) => e.trim()).filter(Boolean) },
      ),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["class", classId] });
      if (res.added > 0) toast.success(`Added ${res.added} co-teacher${res.added === 1 ? "" : "s"}`);
      for (const s of res.skipped ?? []) toast.error(`${s.email}: ${s.reason}`);
      if (res.added > 0) onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Modal onClose={onClose} title="Add co-teachers">
      <p className="text-[16px] text-pine/70">
        Co-teachers can build notebooks, assign work and grade — the same as you. They can't remove the class owner.
      </p>
      <Textarea
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        placeholder="teacher@school.edu, another@school.edu"
        className="mt-4"
      />
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={() => add.mutate()} disabled={!text.trim() || add.isPending}>
          {add.isPending ? "Adding…" : "Add"}
        </Button>
      </div>
    </Modal>
  );
}

/** Emoji, accent color and a featured banner image for the class header and tiles everywhere. */
function CustomizeModal({
  classId,
  cls,
  coverVersion,
  bumpCover,
  onClose,
}: {
  classId: string;
  cls: ClassDetail;
  coverVersion: number;
  bumpCover: () => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [emoji, setEmoji] = useState(cls.emoji ?? "");
  const [color, setColor] = useState(cls.accent_color || DEFAULT_ACCENT);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const navigate = useNavigate();
  /** A confirmation shown in place of the settings while open. */
  const [step, setStep] = useState<null | "archive" | "delete">(null);
  // Escape on a confirmation steps back to the settings rather than closing both.
  useEscapeClose(step ? () => setStep(null) : onClose);
  const setArchived = useMutation({
    mutationFn: (archived: boolean) => api.patch(`/api/classes/${classId}`, { archived }),
    onSuccess: async (_r, archived) => {
      await invalidate();
      toast.success(archived ? "Class archived" : "Class is back");
      if (archived) {
        onClose();
        navigate("/classes");
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const deleteClass = useMutation({
    mutationFn: () => api.del(`/api/classes/${classId}?confirm=${encodeURIComponent(cls.name)}`),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["classes"] });
      toast.success("Class deleted");
      onClose();
      navigate("/classes");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  /**
   * The written details, saved together on one button rather than per field.
   *
   * Emoji and color save the moment they're picked because picking one *is*
   * the decision. Typing isn't: saving each keystroke's worth of a description
   * would put a write behind every pause for thought.
   */
  const [tab, setTab] = useState<"details" | "style">("details");
  const [details, setDetails] = useState({
    description: cls.description ?? "",
    section: cls.section ?? "",
    level: cls.level ?? "",
    subject: cls.subject ?? "",
    year: cls.year ?? "",
    room: cls.room ?? "",
  });
  const detailsDirty =
    details.description !== (cls.description ?? "") ||
    details.section !== (cls.section ?? "") ||
    details.level !== (cls.level ?? "") ||
    details.subject !== (cls.subject ?? "") ||
    details.year !== (cls.year ?? "") ||
    details.room !== (cls.room ?? "");

  const saveDetails = useMutation({
    mutationFn: () => api.patch(`/api/classes/${classId}`, details),
    onSuccess: async () => { await invalidate(); toast.success("Class details saved"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const invalidate = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["class", classId] }),
      qc.invalidateQueries({ queryKey: ["classes"] }),
    ]);

  const saveEmoji = useMutation({
    mutationFn: (value: string) => api.patch(`/api/classes/${classId}`, { emoji: value }),
    onSuccess: () => invalidate(),
    onError: (e: Error) => toast.error(e.message),
  });
  const saveColor = useMutation({
    mutationFn: (value: string) => api.patch(`/api/classes/${classId}`, { accentColor: value }),
    onSuccess: () => invalidate(),
    onError: (e: Error) => toast.error(e.message),
  });
  const uploadCover = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return api.upload(`/api/classes/${classId}/cover`, form);
    },
    onSuccess: async () => {
      await invalidate();
      bumpCover();
      toast.success("Featured image updated");
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const clearCover = useMutation({
    mutationFn: () => api.patch(`/api/classes/${classId}`, { clearCover: true }),
    onSuccess: async () => {
      await invalidate();
      bumpCover();
      toast.success("Featured image removed");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const pickEmoji = (value: string) => {
    setEmoji(value);
    saveEmoji.mutate(value);
  };
  const pickColor = (value: string) => {
    setColor(value);
    saveColor.mutate(value);
  };
  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) uploadCover.mutate(file);
    e.target.value = "";
  };

  const field = (
    key: keyof typeof details,
    label: string,
    placeholder: string,
    long = false,
  ) => (
    <div>
      <Label htmlFor={`cls-${key}`}>{label}</Label>
      {long ? (
        <Textarea
          id={`cls-${key}`}
          rows={2}
          value={details[key]}
          onChange={(e) => setDetails((d) => ({ ...d, [key]: e.target.value }))}
          placeholder={placeholder}
          className="mt-1.5"
        />
      ) : (
        <Input
          id={`cls-${key}`}
          value={details[key]}
          onChange={(e) => setDetails((d) => ({ ...d, [key]: e.target.value }))}
          placeholder={placeholder}
          className="mt-1.5"
        />
      )}
    </div>
  );

  if (step === "delete") {
    return (
      <DeleteClassModal
        name={cls.name}
        busy={deleteClass.isPending}
        onClose={() => setStep(null)}
        onConfirm={() => deleteClass.mutate()}
      />
    );
  }
  if (step === "archive") {
    return (
      <ConfirmModal
        title="Archive this class?"
        confirmLabel="Archive the class"
        busy={setArchived.isPending}
        onClose={() => setStep(null)}
        onConfirm={() => setArchived.mutate(true)}
        body={
          <>
            <span className="font-bold">{cls.name}</span> comes off your list, and its
            notebooks, assignments and grades go with it.
            <div className="mt-2">
              Your students keep read-only access from their own{" "}
              <span className="font-bold">Archived classes</span> section. Nothing is deleted, and
              you can bring the whole class back.
            </div>
          </>
        }
      />
    );
  }

  return (
    <Modal onClose={onClose} title="Class settings">
      {/* Two tabs rather than one long scroll. They are also two different
          kinds of decision — what the class *is* versus what it looks like —
          and the written half is the half people come back to edit. */}
      <div className="mb-5 flex gap-1 rounded-full border-[3px] border-pine p-1">
        {([
          { key: "details" as const, label: "Details", icon: Settings2 },
          { key: "style" as const, label: "Style", icon: Palette },
        ]).map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={cn(
              "flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-full font-display text-[16px] transition-colors",
              tab === key ? "bg-pine text-oat" : "text-pine hover:bg-pine/8",
            )}
          >
            <Icon className="h-4 w-4" strokeWidth={2.5} />
            {label}
          </button>
        ))}
      </div>

      <div className={cn(tab === "details" ? "" : "hidden")}>
        <p className="mb-3 text-[16px] text-pine/65">
          All optional — whatever you'd write on the board.
          {cls.source === "classroom" && " What Google Classroom knew is already filled in."}
        </p>
        <div className="space-y-3">
          {field("description", "Description", "What this class is, in a line", true)}
          <div className="grid gap-3 sm:grid-cols-2">
            {field("section", "Section", "Period 3")}
            {field("level", "Level(s)", "8th grade")}
            {field("subject", "Subject", "Technology")}
            {field("year", "Year", "2026–27")}
          </div>
          {field("room", "Room", "MS201")}
        </div>
        <Button
          variant="primary"
          className="mt-4 w-full"
          disabled={!detailsDirty || saveDetails.isPending}
          onClick={() => saveDetails.mutate()}
        >
          {saveDetails.isPending ? "Saving…" : "Save details"}
        </Button>
        {/* Last and set apart, so they are never the button a hurried tap
            finds. Archive asks first and Delete wants the name typed; bringing
            an archived class back costs nothing, so it just happens. */}
        <div className="mt-6 flex flex-wrap gap-2 border-t-2 border-pine/10 pt-4">
          <button
            type="button"
            disabled={setArchived.isPending}
            onClick={() => (cls.archived ? setArchived.mutate(false) : setStep("archive"))}
            className="flex min-h-[44px] items-center gap-2 rounded-full px-3 font-display text-[16px] text-pine hover:bg-pine/8 disabled:opacity-60"
          >
            {cls.archived
              ? <RotateCcw className="h-4 w-4" strokeWidth={2.5} />
              : <Archive className="h-4 w-4" strokeWidth={2.5} />}
            {cls.archived ? "Bring the class back" : "Archive this class"}
          </button>
          <button
            type="button"
            onClick={() => setStep("delete")}
            className="flex min-h-[44px] items-center gap-2 rounded-full px-3 font-display text-[16px] text-[#a3341f] hover:bg-[#a3341f]/8"
          >
            <Trash2 className="h-4 w-4" strokeWidth={2.5} />
            Delete this class
          </button>
        </div>
      </div>

      <div className={cn(tab === "style" ? "" : "hidden")}>
      <div className="mb-5">
        <Label>Emoji</Label>
        <Input
          value={emoji}
          onChange={(e) => setEmoji(Array.from(e.target.value).slice(0, 2).join(""))}
          onBlur={() => saveEmoji.mutate(emoji)}
          placeholder="📚"
          className="mt-1.5 w-20 text-center text-xl"
        />
        <div className="mt-2 flex flex-wrap gap-1.5">
          {QUICK_EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              onClick={() => pickEmoji(e)}
              className={cn(
                "flex h-11 w-11 items-center justify-center rounded-xl border-[3px] text-xl hover:bg-oat",
                emoji === e ? "border-pine bg-mint/30" : "border-pine/20",
              )}
            >
              {e}
            </button>
          ))}
        </div>
      </div>

      <div className="mb-5">
        <Label>Color</Label>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          {SWATCHES.map((c) => (
            <button
              key={c}
              type="button"
              title={c}
              onClick={() => pickColor(c)}
              className={cn(
                "h-9 w-9 shrink-0 rounded-full border-2 border-pine",
                color.toLowerCase() === c.toLowerCase() ? "ring-[3px] ring-pine ring-offset-2" : "",
              )}
              style={{ backgroundColor: c }}
            />
          ))}
          <label
            title="Custom color"
            className="relative flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full border-2 border-dashed border-pine/40 text-pine/60 hover:bg-oat"
          >
            <Palette className="h-4 w-4" strokeWidth={2.5} />
            <input
              type="color"
              value={color}
              onChange={(e) => pickColor(e.target.value)}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            />
          </label>
        </div>
      </div>

      <div>
        <Label>Featured image</Label>
        {cls.hasCover ? (
          <div className="mt-1.5 space-y-2">
            <img
              src={`/api/classes/${classId}/cover?v=${coverVersion}`}
              alt=""
              className="h-28 w-full rounded-xl border-[3px] border-pine object-cover"
            />
            <div className="flex gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => fileRef.current?.click()}
                disabled={uploadCover.isPending}
                className="flex-1"
              >
                <Upload className="h-4 w-4" strokeWidth={2.5} />
                {uploadCover.isPending ? "Uploading…" : "Replace"}
              </Button>
              <Button
                type="button"
                variant="danger"
                onClick={() => clearCover.mutate()}
                disabled={clearCover.isPending}
                className="flex-1"
              >
                Remove image
              </Button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={uploadCover.isPending}
            className="mt-1.5 flex h-24 w-full items-center justify-center gap-2 rounded-xl border-[3px] border-dashed border-pine/40 text-[16px] text-pine/60 hover:bg-oat disabled:opacity-60"
          >
            <Upload className="h-4 w-4" strokeWidth={2.5} />
            {uploadCover.isPending ? "Uploading…" : "Upload an image"}
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          onChange={onFile}
        />
      </div>
      </div>
    </Modal>
  );
}

/**
 * Class settings opened from somewhere other than the class itself — the
 * "Open class settings" item on a class card's menu on the Classes page.
 *
 * Fetches the class on its own (the same query the class page uses, so the
 * cache is shared) and shows the same popup the class page's Customize button
 * does, so the teacher stays where they were instead of being taken into the
 * class. `onCoverChange` lets the caller refresh a cover it is showing.
 */
export function ClassSettingsModal({
  classId,
  onClose,
  onCoverChange,
}: {
  classId: string;
  onClose: () => void;
  onCoverChange?: () => void;
}) {
  const [coverVersion, setCoverVersion] = useState(0);
  const classQ = useQuery({
    queryKey: ["class", classId],
    queryFn: () => api.get<ClassResponse>(`/api/classes/${classId}`),
  });

  if (!classQ.data) {
    return (
      <Modal onClose={onClose} title="Class settings">
        {classQ.error ? (
          <p className="text-[16px] text-pine/70">
            Couldn't load this class's settings. {(classQ.error as Error).message}
          </p>
        ) : (
          <Spinner />
        )}
      </Modal>
    );
  }
  return (
    <CustomizeModal
      classId={classId}
      cls={classQ.data.class}
      coverVersion={coverVersion}
      bumpCover={() => {
        setCoverVersion((v) => v + 1);
        onCoverChange?.();
      }}
      onClose={onClose}
    />
  );
}

// ---------- student assignment card (also used by StudentHome's "My work" list) ----------

/** Minimal shape a student-facing assignment card needs — both `/api/my/assignments`
 * and the student view of `/api/classes/:id/assignments` satisfy this. */
export interface StudentAssignmentData {
  id: string;
  title: string;
  notebookId: string;
  notebookTitle: string;
  notebookColor?: string;
  pageCount: number;
  dueAt: string | null;
  grading: "none" | "complete" | "points" | "letter";
  pointsMax: number;
  status: "not_started" | "in_progress" | "submitted" | "returned";
  grade: { points: number | null; letter: string | null; complete: number | null } | null;
}

/** Compress a sorted-or-not list of page numbers into "4, 7–9" style ranges.
 * `TeacherAssignments` has an identical private helper — not exported there,
 * and that file is out of scope here, so this is a small deliberate duplicate. */
function formatPageNumbers(numbers: number[]): string {
  const sorted = Array.from(new Set(numbers)).sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  const parts: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i <= sorted.length; i++) {
    const n = sorted[i];
    if (n === prev + 1) {
      prev = n;
      continue;
    }
    parts.push(start === prev ? `${start}` : `${start}–${prev}`);
    if (i < sorted.length) {
      start = n;
      prev = n;
    }
  }
  return parts.join(", ");
}

function studentGradeLabel(
  grading: "none" | "complete" | "points" | "letter",
  pointsMax: number,
  grade: { points: number | null; letter: string | null; complete: number | null } | null,
): string | null {
  if (!grade) return null;
  if (grading === "points") return grade.points === null ? null : `${grade.points}/${pointsMax}`;
  if (grading === "letter") return grade.letter ?? null;
  if (grading === "complete") return grade.complete === null ? null : grade.complete ? "Complete" : "Incomplete";
  return null;
}

const STUDENT_STATUS_TONE: Record<StudentAssignmentData["status"], "quiet" | "default" | "mint"> = {
  not_started: "quiet",
  in_progress: "default",
  submitted: "mint",
  returned: "mint",
};
const STUDENT_STATUS_LABEL: Record<StudentAssignmentData["status"], string> = {
  not_started: "Not started",
  in_progress: "In progress",
  submitted: "Submitted",
  returned: "Returned",
};

/** A compact, student-facing sibling of `AssignmentCard` — thumbnail stack and
 * status, but none of the teacher-only scorecard or roster. The whole card is
 * the action: it opens straight into the student's workspace. */
export function StudentAssignmentCard({ a }: { a: StudentAssignmentData }) {
  const notebookQ = useQuery({
    queryKey: ["notebook", a.notebookId],
    queryFn: () => api.get<{ pages: PageRec[] }>(`/api/notebooks/${a.notebookId}`),
  });
  const detailQ = useQuery({
    queryKey: ["assignment", a.id],
    queryFn: () => api.get<{ assignment: { pageIds: string[]; pageNumbers: number[] } }>(`/api/assignments/${a.id}`),
  });

  const assignedPages = useMemo(() => {
    const pageIds = detailQ.data?.assignment.pageIds;
    const pages = notebookQ.data?.pages;
    if (!pageIds || !pages) return [];
    const set = new Set(pageIds);
    return pages.filter((p) => set.has(p.id));
  }, [detailQ.data, notebookQ.data]);

  const pageNumbersLabel = useMemo(() => {
    const nums = detailQ.data?.assignment.pageNumbers;
    if (!nums || nums.length === 0) return `${a.pageCount} page${a.pageCount === 1 ? "" : "s"}`;
    return `Page${nums.length === 1 ? "" : "s"} ${formatPageNumbers(nums)}`;
  }, [detailQ.data, a.pageCount]);

  const submitted = a.status === "submitted" || a.status === "returned";
  const overdue = isOverdue(a.dueAt) && !submitted;
  const accent = a.notebookColor || DEFAULT_ACCENT;
  const stackPages = assignedPages.slice(0, 4);
  const extra = Math.max(0, assignedPages.length - stackPages.length);
  const grade = a.status === "returned" ? studentGradeLabel(a.grading, a.pointsMax, a.grade) : null;

  return (
    <CardLink to={`/notebooks/${a.notebookId}?assignment=${a.id}`} accent={accent}>
      <div className="flex gap-4 p-4">
        <div
          className="relative hidden h-[92px] w-[76px] shrink-0 rounded-lg sm:block"
          style={{ backgroundColor: `${accent}14` }}
        >
          {stackPages.length === 0 && <div className="h-full w-full animate-pulse rounded-lg bg-oat" />}
          {stackPages.map((p, i) => (
            <div
              key={p.id}
              className="absolute rounded shadow"
              style={{
                top: i * 7,
                left: i * 9,
                transform: `rotate(${(i - (stackPages.length - 1) / 2) * 7}deg)`,
                zIndex: stackPages.length - i,
              }}
            >
              <PageThumb
                {...pageSource(a.notebookId, p)}
                width={56}
              />
            </div>
          ))}
          {extra > 0 && (
            <span className="absolute -bottom-1 -right-1 z-20 flex h-5 min-w-5 items-center justify-center rounded-full border-2 border-white bg-pine px-1 font-display text-[16px] text-oat">
              +{extra}
            </span>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="truncate font-display text-[17px] text-pine">{a.title}</div>
          <div className="mt-0.5 truncate text-[16px] text-pine/70">
            {a.notebookTitle} &middot; {pageNumbersLabel}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Chip
              tone={STUDENT_STATUS_TONE[a.status]}
              icon={submitted ? <Check className="h-3 w-3" strokeWidth={2.5} /> : undefined}
            >
              {STUDENT_STATUS_LABEL[a.status]}
            </Chip>
            <span className={cn("text-[16px]", overdue ? "font-display text-[#a3341f]" : "text-pine/70")}>
              {dueLabel(a.dueAt)}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-[16px] text-pine/70">
            {grade && (
              <Chip tone="mint" icon={<Check className="h-3 w-3" strokeWidth={2.5} />}>
                {grade}
              </Chip>
            )}
          </div>
        </div>
      </div>
    </CardLink>
  );
}


/**
 * One notebook on the class shelf. Shared by the teacher's notebooks and the
 * students' own, so the two read as the same kind of thing — a byline is the
 * only difference a teacher sees.
 */
/**
 * Deleting a class, with the name typed back.
 *
 * A confirm dialog is the right weight for deleting one notebook nobody has
 * opened. It is the wrong weight for this: a term's worth of writing by thirty
 * people, gone, with no undo and nothing to restore from. Typing the name is a
 * few seconds that can only be spent deliberately, which is the point.
 */
function DeleteClassModal({
  name, busy, onClose, onConfirm,
}: { name: string; busy: boolean; onClose: () => void; onConfirm: () => void }) {
  const [typed, setTyped] = useState("");
  const matches = typed.trim().toLowerCase() === name.trim().toLowerCase();
  return (
    <Modal onClose={onClose} title="Delete this class?">
      <div className="rounded-[14px] border-[3px] border-[#a3341f] bg-[#a3341f]/8 p-4 text-[16px] text-[#7d2716]">
        This deletes <span className="font-bold">{name}</span> and everything in it: every notebook,
        every page your students wrote on, every assignment and every grade. It cannot be undone.
        <div className="mt-2">
          If you only want it off your list, <span className="font-bold">archive it instead</span> —
          that keeps all of it and students can still read it.
        </div>
      </div>
      <label className="label-caps mb-1 mt-5 block text-pine/70" htmlFor="del-class">
        Type the class name to confirm
      </label>
      <Input
        id="del-class"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        placeholder={name}
        autoFocus
        autoComplete="off"
      />
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="danger" disabled={!matches || busy} onClick={onConfirm}>
          {busy ? "Deleting…" : "Delete for good"}
        </Button>
      </div>
    </Modal>
  );
}

/**
 * "Show archived (N)" — archived notebooks stay off a list until asked for.
 * Only rendered when there's something archived to show.
 */
export function ShowArchivedToggle({
  count, shown, onToggle, size = "md",
}: { count: number; shown: boolean; onToggle: () => void; size?: "sm" | "md" }) {
  return (
    <Button
      size={size}
      variant={shown ? "primary" : "secondary"}
      aria-pressed={shown}
      onClick={onToggle}
    >
      <Archive className="h-4 w-4" strokeWidth={2.5} />
      {shown ? "Hide archived" : "Show archived"} ({count})
    </Button>
  );
}

export function NotebookCard({
  nb, to, byline, menu, selected, onSelect,
}: {
  nb: ClassNotebook; to: string; byline?: string; menu?: MenuItem[];
  /** Picking several at once: a press toggles the card instead of opening it. */
  selected?: boolean; onSelect?: () => void;
}) {
  const accent = nb.accent_color || DEFAULT_ACCENT;
  const selecting = !!onSelect;
  const cardClass = cn(
    "group relative block w-full overflow-hidden rounded-[22px] border-[3px] border-pine bg-white text-left shadow-[4px_4px_0_0_var(--color-pine)] transition-[transform,box-shadow] hover:-translate-y-0.5 hover:shadow-[5px_5px_0_0_var(--color-pine)]",
    // A notebook that's been put away reads as put away.
    nb.archived && "opacity-70",
    selected && "bg-mint/25 ring-[3px] ring-mint ring-offset-2 ring-offset-oat",
  );
  const body = (
    <>
      <div className="h-2" style={{ background: accent }} />
      <div className="flex gap-3 p-4">
        {/* An uploaded cover wins; otherwise the first page stands in. */}
        <div className="shrink-0">
          {nb.has_cover ? (
            <img src={`/api/notebooks/${nb.id}/cover`} alt="" className="h-[74px] w-14 rounded border-2 border-pine object-cover" />
          ) : nb.first_asset_key || nb.first_pattern ? (
            <PageThumb
              pdfUrl={assetUrl(nb.id, nb.first_asset_key ?? undefined)}
              sourceIndex={nb.first_source_index ?? 0}
              pageWidth={nb.first_width ?? 612}
              pageHeight={nb.first_height ?? 792}
              pattern={nb.first_pattern ?? undefined}
              patternColor={nb.first_pattern_color ?? undefined}
              width={56}
            />
          ) : (
            <div className="h-[74px] w-14 rounded border-2 border-pine" style={{ background: `linear-gradient(135deg, ${accent}22, ${accent}55)` }} />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate font-display text-[17px] text-pine">{nb.title}</div>
          {byline && <div className="truncate text-[16px] text-pine/70">{byline}</div>}
          <div className="mt-0.5 text-[16px] text-pine/70">{nb.page_count} pages</div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {nb.kind !== "student" && (
              <Chip tone={nb.status === "published" ? "mint" : nb.retracted_at ? "warn" : "quiet"} className="capitalize">
                {nb.status !== "published" && nb.retracted_at ? "Retracted" : nb.status}
              </Chip>
            )}
            {!!nb.archived && <Chip tone="warn">Archived</Chip>}
            <span className="text-[16px] text-pine/50">{relativeTime(nb.updated_at)}</span>
          </div>
        </div>
        {/* Sits inside the card, which is a link — the menu stops its own
            presses from reaching it so opening the menu doesn't navigate. */}
        {selecting ? (
          <span
            aria-hidden
            className={cn(
              "flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-[3px] border-pine",
              selected ? "bg-mint" : "bg-white",
            )}
          >
            {selected && <Check className="h-4 w-4 text-pine" strokeWidth={3} />}
          </span>
        ) : menu && menu.length > 0 && <Menu items={menu} className="-mr-1 -mt-1" />}
      </div>
    </>
  );
  return selecting ? (
    <button type="button" role="checkbox" aria-checked={!!selected} onClick={onSelect} className={cardClass}>{body}</button>
  ) : (
    <Link to={to} className={cardClass}>{body}</Link>
  );
}

/**
 * A student notebook as one line, not a card.
 *
 * A class of thirty makes thirty cards, which is a wall — a teacher looking for
 * one student's work wants to scan names, not covers. The thumbnail stays
 * because it's the only thing that tells two "Engineering Notebook"s apart.
 */
function StudentNotebookRow({ nb, byline }: { nb: ClassNotebook; byline?: string }) {
  const accent = nb.accent_color || DEFAULT_ACCENT;
  return (
    <Link
      to={`/notebooks/${nb.id}`}
      className="flex items-center gap-3 border-b-2 border-pine/12 px-3 py-2.5 last:border-b-0 hover:bg-pine/6"
    >
      <div className="shrink-0">
        {nb.has_cover ? (
          <img src={`/api/notebooks/${nb.id}/cover`} alt="" className="h-10 w-8 rounded border-2 border-pine object-cover" />
        ) : nb.first_asset_key || nb.first_pattern ? (
          <PageThumb
            pdfUrl={assetUrl(nb.id, nb.first_asset_key ?? undefined)}
            sourceIndex={nb.first_source_index ?? 0}
            pageWidth={nb.first_width ?? 612}
            pageHeight={nb.first_height ?? 792}
            pattern={nb.first_pattern ?? undefined}
            patternColor={nb.first_pattern_color ?? undefined}
            width={32}
          />
        ) : (
          <div className="h-10 w-8 rounded border-2 border-pine" style={{ background: `linear-gradient(135deg, ${accent}22, ${accent}55)` }} />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate font-display text-[17px] text-pine">{nb.title}</div>
        {byline && <div className="truncate text-[16px] text-pine/70">{byline}</div>}
      </div>
      <span className="hidden shrink-0 text-[16px] text-pine/70 sm:block">{nb.page_count} pages</span>
      <span className="shrink-0 text-[16px] text-pine/50">{relativeTime(nb.updated_at)}</span>
    </Link>
  );
}

export default function ClassView() {
  const { classId } = useParams<{ classId: string }>();
  const id = classId ?? "";
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const [tab, setTabState] = useState<Tab>(
    tabParam === "assignments" || tabParam === "roster" || tabParam === "gradebook"
      ? (tabParam as Tab)
      : "notebooks",
  );
  const setTab = (t: Tab) => {
    setTabState(t);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("tab", t);
        return next;
      },
      { replace: true },
    );
  };
  const [inviteOpen, setInviteOpen] = useState(false);
  const [coTeacherOpen, setCoTeacherOpen] = useState(false);
  const [familiesOpen, setFamiliesOpen] = useState(false);
  const [workTab, setWorkTab] = useState<WorkTab>("todo");
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [newNotebookOpen, setNewNotebookOpen] = useState(false);
  const [myNotebookOpen, setMyNotebookOpen] = useState(false);
  const [driveBusy, setDriveBusy] = useState("");
  const [coverVersion, setCoverVersion] = useState(0);
  const [backfillOpen, setBackfillOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const removeTeacherMutation = useMutation({
    mutationFn: (userId: string) => api.del(`/api/classes/${id}/teachers/${userId}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["class", id] });
      toast.success("Co-teacher removed");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const { user } = useSession();
  const tooYoungSeen = useMutation({
    mutationFn: () => api.post(`/api/classes/${id}/too-young-seen`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["class", id] }),
    onError: (e: Error) => toast.error(e.message),
  });
  const classQ = useQuery({
    queryKey: ["class", id],
    queryFn: () => api.get<ClassResponse>(`/api/classes/${id}`),
    enabled: !!id,
  });

  const isTeacher = classQ.data?.myRole === "teacher";

  /**
   * One button, three ways to start a notebook — the same shape as "New
   * assignment", so the two things a teacher creates are created the same way.
   * Three pills side by side made the choice look like three separate features
   * and pushed the notebooks themselves below the fold.
   *
   * A student gets the identical menu for their own notebook: the same three
   * sources, aimed at the student routes. The one experience a student has of
   * making a notebook should not be a lesser copy of the teacher's.
   *
   * Built by a function rather than held once, because the teacher's copy is
   * rendered in two places (above the grid, or inside the empty card) and the
   * student's in a third.
   */
  const newNotebookMenu = (mine: boolean) => (
    <Menu
      label="New notebook"
      align="right"
      tour={mine ? "class-my-notebook" : undefined}
      triggerClassName={buttonClass("primary", "md")}
      trigger={
        <>
          <Plus className="h-4 w-4" strokeWidth={2.5} />
          New notebook
          <ChevronDown className="h-4 w-4" strokeWidth={2.5} />
        </>
      }
      items={[
        {
          label: "Start from blank",
          hint: "Lined, grid, dotted or plain paper",
          icon: <Plus className="h-5 w-5" strokeWidth={2.5} />,
          onClick: () => (mine ? setMyNotebookOpen(true) : setNewNotebookOpen(true)),
        },
        {
          label: "Choose a file",
          hint: "A PDF, Word or PowerPoint file on this device",
          icon: <Upload className="h-5 w-5" strokeWidth={2.5} />,
          onClick: () => { uploadMine.current = mine; fileInputRef.current?.click(); },
        },
        ...(hasDrivePicker
          ? [{
              label: "From Google Drive",
              hint: driveBusy || "Pick a file out of your Drive",
              icon: <GoogleIcon product="drive" />,
              disabled: !!driveBusy,
              onClick: () => void importFromDrive(mine),
            }]
          : []),
      ]}
    />
  );
  const notebookActions = newNotebookMenu(false);

  // The server already decides who may see which of these; splitting them here
  // is only about where they sit on the page.
  const allNotebooks = useMemo(() => classQ.data?.notebooks ?? [], [classQ.data]);
  const classNotebooks = useMemo(() => allNotebooks.filter((n) => n.kind !== "student"), [allNotebooks]);
  // Archived notebooks are put away: hidden from the grid until the teacher
  // asks for them with the "Show archived" toggle.
  const [showArchivedNotebooks, setShowArchivedNotebooks] = useState(false);
  const archivedNotebookCount = useMemo(() => classNotebooks.filter((n) => !!n.archived).length, [classNotebooks]);
  const visibleClassNotebooks = useMemo(
    () => (showArchivedNotebooks ? classNotebooks : classNotebooks.filter((n) => !n.archived)),
    [classNotebooks, showArchivedNotebooks],
  );
  const studentNotebooks = useMemo(
    () => allNotebooks
      .filter((n) => n.kind === "student")
      .sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? "")),
    [allNotebooks],
  );
  /** Who actually has a notebook — a roster-wide list would be mostly dead options. */
  const notebookOwners = useMemo(() => {
    const seen = new Map<string, string>();
    for (const n of studentNotebooks) if (n.owner_id) seen.set(n.owner_id, n.owner_name ?? "A student");
    return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [studentNotebooks]);
  const [ownerFilter, setOwnerFilter] = useState("");
  const visibleStudentNotebooks = useMemo(
    () => (ownerFilter ? studentNotebooks.filter((n) => n.owner_id === ownerFilter) : studentNotebooks),
    [studentNotebooks, ownerFilter],
  );

  // Fetched unconditionally (not gated on `tab === "assignments"`) — the nav's
  // to-do badge needs a count before the tab is ever opened.
  const assignmentsQ = useQuery({
    queryKey: ["assignments", id],
    queryFn: () => api.get<{ assignments: ClassAssignmentRow[]; isTeacher: boolean }>(`/api/classes/${id}/assignments`),
    enabled: !!id,
  });

  // Students see this class's assignments split into the same buckets as
  // "My work"; teachers see the full list unfiltered.
  const studentBuckets = useMemo(
    () => bucketAssignments(assignmentsQ.data?.assignments ?? []),
    [assignmentsQ.data],
  );

  const backfillQ = useQuery({
    queryKey: ["backfill", id],
    queryFn: () => api.get<BackfillResponse>(`/api/classes/${id}/backfill`),
    enabled: !!id && isTeacher,
  });

  /**
   * Students arriving after work was set — by join code, invite or a Classroom
   * sync — bring the backfill prompt up by themselves, once per newcomer per
   * visit; the banner stays until the teacher has answered it.
   */
  useEffect(() => {
    const pending = backfillQ.data?.students ?? [];
    if (!pending.length || !(backfillQ.data?.assignments ?? []).length) return;
    const key = `ns.backfillSeen.${id}`;
    let seen: string[] = [];
    try { seen = JSON.parse(sessionStorage.getItem(key) || "[]"); } catch { /* fresh */ }
    if (pending.every((s) => seen.includes(s.id))) return;
    try { sessionStorage.setItem(key, JSON.stringify([...new Set([...seen, ...pending.map((s) => s.id)])])); } catch { /* private mode */ }
    setBackfillOpen(true);
  }, [backfillQ.data, id]);

  const rotateCodeMutation = useMutation({
    mutationFn: () => api.post<{ joinCode: string }>(`/api/classes/${id}/rotate-code`),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["class", id] });
      toast.success("New join code generated");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const removeStudentMutation = useMutation({
    mutationFn: (userId: string) => api.del(`/api/classes/${id}/students/${userId}`),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["class", id] });
      toast.success("Student removed");
    },
    onError: (err: Error) => toast.error(err.message),
  });

  /* ---------------- putting notebooks and the class away ---------------- */

  const setNotebookArchived = useMutation({
    mutationFn: ({ notebookId, archived }: { notebookId: string; archived: boolean }) =>
      api.patch(`/api/notebooks/${notebookId}`, { archived }),
    onSuccess: async (_r, { archived }) => {
      await qc.invalidateQueries({ queryKey: ["class", id] });
      toast.success(archived ? "Archived — students no longer see it" : "Back with the class");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const [deleteClassOpen, setDeleteClassOpen] = useState(false);
  const deleteClass = useMutation({
    mutationFn: (name: string) => api.del(`/api/classes/${id}?confirm=${encodeURIComponent(name)}`),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["classes"] });
      toast.success("Class deleted");
      navigate("/classes");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const setClassArchived = useMutation({
    mutationFn: (archived: boolean) => api.patch(`/api/classes/${id}`, { archived }),
    onSuccess: async (_r, archived) => {
      await qc.invalidateQueries({ queryKey: ["classes"] });
      await qc.invalidateQueries({ queryKey: ["class", id] });
      toast.success(archived ? "Class archived" : "Class is back");
      if (archived) navigate("/classes");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  /**
   * The confirmation on screen, if any.
   *
   * Held as the action plus the notebook it applies to, rather than a boolean
   * per action per notebook — there is only ever one of these open, and the
   * modal needs the title to say which notebook it is talking about.
   */
  const [confirming, setConfirming] = useState<
    null | { action: "archive" | "unarchive" | "delete" | "retract"; nb: ClassNotebook } | { action: "archive-class" }
  >(null);

  /** The menu hanging off one notebook card. */
  const notebookMenu = (nb: ClassNotebook): MenuItem[] => {
    if (!isTeacher || nb.kind === "student") return [];
    const archived = !!nb.archived;
    return [
      {
        label: archived ? "Bring back to the class" : "Archive",
        icon: archived ? <RotateCcw className="h-5 w-5" strokeWidth={2.5} /> : <Archive className="h-5 w-5" strokeWidth={2.5} />,
        hint: archived
          ? "Students see it again, with their work as they left it."
          : "Puts it away for the class. Nobody's work is lost, and you can bring it back.",
        onClick: () => setConfirming({ action: archived ? "unarchive" : "archive", nb }),
      },
      ...(nb.status === "published" ? [{
        label: "Retract from students",
        icon: <Undo2 className="h-5 w-5" strokeWidth={2.5} />,
        hint: "Takes it back from students. Their work and grades are kept, and publishing again gives it back.",
        onClick: () => setConfirming({ action: "retract", nb }),
      }] : []),
      {
        label: "Delete",
        icon: <Trash2 className="h-5 w-5" strokeWidth={2.5} />,
        danger: true,
        hint: nb.status === "published"
          ? "Retract it from students first."
          : "Kept in Recently deleted for 30 days, then gone for good.",
        disabled: nb.status === "published",
        onClick: () => setConfirming({ action: "delete", nb }),
      },
    ];
  };

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      toast.success("Join code copied");
    } catch {
      toast.error("Couldn't copy — copy it manually");
    }
  };

  /**
   * Build a notebook from a file already in the teacher's Drive.
   *
   * The picker hands back a Doc, a Slides deck or a PDF; each arrives here as a
   * PDF and then joins the same import the upload button uses, so there is one
   * path that turns a document into pages rather than two.
   */
  /**
   * Whose notebook the next chosen file becomes. One hidden input serves both
   * menus, so the menu that opened it says which routes the upload page uses.
   */
  const uploadMine = useRef(false);

  const importFromDrive = async (mine: boolean) => {
    try {
      setDriveBusy("Opening Drive…");
      const picked = await pickDriveFile();
      if (!picked) return;
      setDriveBusy("Fetching…");
      const blob = await driveFileAsPdf(picked);
      const base = picked.name.replace(/\.[^.]+$/, "");
      const file = new File([blob], `${base}.pdf`, { type: "application/pdf" });
      navigate(`/classes/${id}/upload`, { state: { file, mine } });
    } catch (e) {
      const m = (e as Error).message;
      // The likeliest cause by far is the Picker API not being enabled for the
      // school's Google project, so say so rather than showing a bare code.
      toast.error(
        /picker|api key|developer key|403/i.test(m)
          ? "Couldn't open Google Drive. Notesanity's Google project needs the Picker API enabled (and an API key set)."
          : m,
      );
    } finally {
      setDriveBusy("");
    }
  };

  const onFileChosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) navigate(`/classes/${id}/upload`, { state: { file, mine: uploadMine.current } });
    e.target.value = "";
  };

  if (classQ.isLoading) {
    return (
      <Shell>
        <Spinner />
      </Shell>
    );
  }
  if (classQ.error || !classQ.data) {
    return (
      <Shell>
        <ErrorNote error={(classQ.error as Error) ?? new Error("Class not found")} />
      </Shell>
    );
  }

  const cls = classQ.data.class;
  const joinCode = cls.joinCode ?? cls.join_code;
  const pendingStudents = backfillQ.data?.assignments?.length ? backfillQ.data.students : [];

  // The teacher gradebook takes the whole window width, like its own page,
  // so a term's worth of assignments has room.
  const gradebookWide = tab === "gradebook" && isTeacher;

  return (
    <Shell wide={gradebookWide}>
      {isTeacher && pendingStudents.length > 0 && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-[22px] border-[3px] border-[#8a6a1f] bg-[#f7e6bf] px-4 py-3">
          <div className="text-[16px] text-[#5c4611]">
            <span className="font-display">
              {pendingStudents.length === 1
                ? `${pendingStudents[0].name} joined after you'd set work.`
                : `${pendingStudents.length} students joined after you'd set work.`}
            </span>{" "}
            Choose which earlier assignments they get.
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={() => setBackfillOpen(true)} className="shrink-0">
            Choose work
          </Button>
        </div>
      )}

      <Card className="mb-6">
        <div className="relative h-28 sm:h-36">
          {cls.hasCover ? (
            <img
              src={`/api/classes/${id}/cover?v=${coverVersion}`}
              alt=""
              className="absolute inset-0 h-full w-full object-cover"
            />
          ) : (
            <div
              className="absolute inset-0"
              style={{ background: `linear-gradient(135deg, ${cls.accent_color || DEFAULT_ACCENT}, ${cls.accent_color || DEFAULT_ACCENT}99)` }}
            />
          )}
          <div
            className="absolute inset-0"
            style={{ background: "linear-gradient(to top, rgba(32,48,44,.6), rgba(32,48,44,0) 65%)" }}
          />
          <div className="absolute inset-x-0 bottom-0 flex items-center gap-3 p-4">
            {cls.emoji && (
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-2 border-pine bg-white/90 text-2xl">
                {cls.emoji}
              </span>
            )}
            <h1 className="truncate font-display text-[24px] text-oat">{cls.name}</h1>
            {/* Only a teacher's account needs telling: a student already knows.
                For a teacher, everything they usually see here is missing, and
                this is the one line that explains why. */}
            {!isTeacher && user?.role === "teacher" && (
              <Chip tone="quiet" className="ml-auto shrink-0 border-oat/70 bg-oat/90 text-pine">
                <GraduationCap className="h-3.5 w-3.5" strokeWidth={2.5} />
                You're a student in this class
              </Chip>
            )}
          </div>
        </div>
        {/* Everything in this row is conditional — the section label, and the
            teacher-only controls. A student in a class with no section left an
            empty row still painting its padding, which read as a white band
            below the banner. */}
        {(cls.section || isTeacher) && (
        <div className="flex flex-wrap items-center justify-between gap-3 p-5">
          <div className="min-w-0">
            {cls.section && <p className="truncate text-[16px] text-pine/70">{cls.section}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isTeacher && (
              <Button type="button" variant="secondary" data-tour="class-customize" onClick={() => setCustomizeOpen(true)}>
                <Palette className="h-4 w-4" strokeWidth={2.5} />
                Customize
              </Button>
            )}
            {isTeacher && (
              <Menu
                label="Class actions"
                items={[
                  {
                    label: "Class details",
                    icon: <Settings2 className="h-5 w-5" strokeWidth={2.5} />,
                    hint: "Description, room, level, year and subject.",
                    onClick: () => setCustomizeOpen(true),
                  },
                  {
                    label: cls.archived ? "Bring the class back" : "Archive class",
                    icon: cls.archived
                      ? <RotateCcw className="h-5 w-5" strokeWidth={2.5} />
                      : <Archive className="h-5 w-5" strokeWidth={2.5} />,
                    hint: cls.archived
                      ? "Back on everyone's list, and writable again."
                      : "Notebooks, assignments and grades go with it. Students keep read-only access from their archive.",
                    onClick: () => {
                      // Bringing a class back costs nothing and undoes itself,
                      // so it just happens; archiving is the one that changes
                      // what thirty other people can see.
                      if (cls.archived) setClassArchived.mutate(false);
                      else setConfirming({ action: "archive-class" });
                    },
                  },
                  {
                    label: "Delete class",
                    icon: <Trash2 className="h-5 w-5" strokeWidth={2.5} />,
                    danger: true,
                    hint: "Every notebook, every page of student work, every grade. No undo.",
                    onClick: () => setDeleteClassOpen(true),
                  },
                ]}
              />
            )}
            {isTeacher && joinCode && (
              <div data-tour="join-code" className="flex items-center gap-2">
                <span className="flex items-center gap-2 rounded-full border-[3px] border-pine bg-oat px-4 py-2 font-display text-[17px] tracking-[0.3em] text-pine">
                  {joinCode}
                </span>
                <IconButton label="Copy code" variant="secondary" onClick={() => copyCode(joinCode)}>
                  <Copy className="h-4 w-4" strokeWidth={2.5} />
                </IconButton>
                <IconButton
                  label="Generate new code"
                  variant="secondary"
                  onClick={() => rotateCodeMutation.mutate()}
                  disabled={rotateCodeMutation.isPending}
                >
                  <RefreshCw className={cn("h-4 w-4", rotateCodeMutation.isPending && "animate-spin")} strokeWidth={2.5} />
                </IconButton>
              </div>
            )}
          </div>
        </div>
        )}
      </Card>

      <div className="mb-5 flex items-center gap-3 overflow-x-auto">
        <div data-tour="class-tabs" className="flex gap-1 rounded-full border-[3px] border-pine bg-white p-1">
          {TABS.filter((t) => t.key !== "roster" || isTeacher).map(({ key, label, studentLabel, icon: Icon }) => {
            const todoCount = key === "assignments" && !isTeacher ? studentBuckets.todo.length : 0;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={cn(
                  "inline-flex h-11 items-center gap-2 whitespace-nowrap rounded-full px-4 font-display text-[17px] transition-colors sm:px-5",
                  tab === key ? "bg-pine text-oat" : "text-pine hover:bg-pine/8",
                )}
              >
                <Icon className="h-4 w-4" strokeWidth={2.5} />
                {!isTeacher && studentLabel ? studentLabel : label}
                {todoCount > 0 && (
                  <span
                    className={cn(
                      "inline-flex h-6 min-w-6 items-center justify-center rounded-full border-2 px-1.5 text-[15px]",
                      tab === key ? "border-oat/40 text-oat" : "border-pine/25 text-pine/75",
                    )}
                  >
                    {todoCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {tab === "notebooks" && (
        <div className="space-y-8">
          <section data-tour="class-notebooks">
            {/* One input for both places the buttons appear, so it can't fall
                out of the tree when the toolbar above the grid is hidden. */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.docx,.pptx,application/pdf"
              className="hidden"
              onChange={onFileChosen}
            />
            {/* With no notebooks the same actions sit inside the empty card,
                where a teacher is already looking — repeating them above it
                would just be the same row twice. */}
            {isTeacher && classNotebooks.length > 0 && (
              <div data-tour="notebook-actions" className="mb-4 flex flex-wrap justify-end gap-2">
                {archivedNotebookCount > 0 && (
                  <ShowArchivedToggle
                    count={archivedNotebookCount}
                    shown={showArchivedNotebooks}
                    onToggle={() => setShowArchivedNotebooks((v) => !v)}
                  />
                )}
                {notebookActions}
              </div>
            )}
            {classNotebooks.length === 0 ? (
              <EmptyState
                title="No notebooks yet"
                body={isTeacher
                  ? "Start from blank paper, or build one from a PDF, Word or PowerPoint file — yours or one in your Drive."
                  : "Your teacher hasn't shared a notebook with this class yet."}
                action={isTeacher ? <div data-tour="notebook-actions" className="flex flex-wrap justify-center gap-2">{notebookActions}</div> : undefined}
              />
            ) : visibleClassNotebooks.length === 0 ? (
              <p className="rounded-[22px] border-[3px] border-dashed border-pine/25 p-6 text-center text-[16px] text-pine/70">
                Every notebook in this class is archived. Use <span className="font-bold">Show archived</span> to see them.
              </p>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {visibleClassNotebooks.map((nb) => (
                  <NotebookCard
                    key={nb.id}
                    nb={nb}
                    to={isTeacher ? `/notebooks/${nb.id}/edit` : `/notebooks/${nb.id}`}
                    menu={notebookMenu(nb)}
                  />
                ))}
              </div>
            )}
            {isTeacher && <RecentlyDeleted classId={id} />}
          </section>

          {/* A student's own notebook lives here alongside the coursework, but
              outside it: the teacher can read it and nothing more. */}
          <section>
            <div data-tour="class-student-notebooks" className="mb-3 flex flex-wrap items-center justify-between gap-3 border-t-2 border-pine/12 pt-6">
              <div className="min-w-0">
                <h2 className="font-display text-[20px] text-pine">
                  {isTeacher ? "Student notebooks" : "My notebooks"}
                </h2>
                <p className="measure text-[16px] text-pine/70">
                  {isTeacher
                    ? "Notebooks students keep for themselves in this class. You can read them — they aren't yours to edit or assign."
                    : "Your own notebook for this class. Your teacher can look in, but can't write in it or assign it."}
                </p>
              </div>
              {!isTeacher && newNotebookMenu(true)}
            </div>
            {isTeacher && notebookOwners.length > 1 && (
              <div className="mb-3 flex items-center gap-2">
                <Label htmlFor="student-notebook-filter">Student</Label>
                <Select
                  id="student-notebook-filter"
                  className="h-11 w-auto min-w-[200px] text-[16px]"
                  value={ownerFilter}
                  onChange={(e) => setOwnerFilter(e.target.value)}
                >
                  <option value="">Everyone ({studentNotebooks.length})</option>
                  {notebookOwners.map((o) => (
                    <option key={o.id} value={o.id}>{o.name}</option>
                  ))}
                </Select>
              </div>
            )}
            {visibleStudentNotebooks.length === 0 ? (
              <p className="rounded-[12px] border-2 border-dashed border-pine/25 bg-white/60 px-4 py-5 text-[16px] text-pine/65">
                {!isTeacher
                  ? "You haven't made one for this class yet."
                  : ownerFilter
                    ? "That student hasn't made one yet."
                    : "No student has made one yet."}
              </p>
            ) : (
              <div className="overflow-hidden rounded-[22px] border-[3px] border-pine bg-white shadow-[4px_4px_0_0_var(--color-pine)]">
                {visibleStudentNotebooks.map((nb) => (
                  <StudentNotebookRow
                    key={nb.id}
                    nb={nb}
                    byline={isTeacher ? nb.owner_name ?? "A student" : undefined}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {tab === "assignments" && (
        <div>
          {isTeacher && (
            <div className="mb-4 flex justify-end">
              <ButtonLink to={`/classes/${id}/assignments/new`} variant="primary">
                <Plus className="h-4 w-4" strokeWidth={2.5} />
                New assignment
              </ButtonLink>
            </div>
          )}
          {assignmentsQ.isLoading && <Spinner />}
          {assignmentsQ.error && <ErrorNote error={assignmentsQ.error as Error} />}
          {!assignmentsQ.isLoading && !assignmentsQ.error && assignmentsQ.data && assignmentsQ.data.assignments.length === 0 && (
            <EmptyState title="No assignments yet" body="Create an assignment from a published notebook." />
          )}
          {!assignmentsQ.isLoading && !assignmentsQ.error && assignmentsQ.data && assignmentsQ.data.assignments.length > 0 && isTeacher && (
            <div className="space-y-3">
              {assignmentsQ.data.assignments.map((a) => (
                <AssignmentCard key={a.id} a={a} />
              ))}
            </div>
          )}
          {!assignmentsQ.isLoading && !assignmentsQ.error && assignmentsQ.data && assignmentsQ.data.assignments.length > 0 && !isTeacher && (
            <div>
              {/* The same three buckets a student sees on "My work", so the idea
                  looks identical whether they're in one class or across all. */}
              <StudentAssignmentNav
                className="mb-5"
                value={workTab}
                onChange={setWorkTab}
                counts={{
                  todo: studentBuckets.todo.length,
                  "handed-in": studentBuckets["handed-in"].length,
                  graded: studentBuckets.graded.length,
                }}
              />
              {studentBuckets[workTab].length === 0 ? (
                <EmptyState title={WORK_EMPTY[workTab]} />
              ) : (
                <div className="space-y-3">
                  {studentBuckets[workTab].map((a) => (
                    <StudentAssignmentCard
                      key={a.id}
                      a={{
                        id: a.id,
                        title: a.title,
                        notebookId: a.notebookId,
                        notebookTitle: a.notebookTitle,
                        notebookColor: a.notebookColor,
                        pageCount: a.pageCount,
                        dueAt: a.dueAt,
                        grading: a.grading,
                        pointsMax: a.pointsMax,
                        status: (a.myStatus as StudentAssignmentData["status"]) ?? "not_started",
                        grade: a.grade ?? null,
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === "gradebook" && <Gradebook embedded classId={id} classRole={isTeacher ? "teacher" : "student"} />}

      {tab === "roster" && isTeacher && (
        <div>
          <div className="mb-4 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setFamiliesOpen(true)}>
              <HeartHandshake className="h-4 w-4" strokeWidth={2.5} />
              Families
            </Button>
            <Button type="button" variant="secondary" onClick={() => setCoTeacherOpen(true)}>
              <UserPlus className="h-4 w-4" strokeWidth={2.5} />
              Add co-teacher
            </Button>
            <Button type="button" variant="primary" onClick={() => setInviteOpen(true)}>
              <Plus className="h-4 w-4" strokeWidth={2.5} />
              Invite students
            </Button>
          </div>

          {/* Teaching team */}
          <Card className="mb-5 p-4">
            <h3 className="label-caps text-pine/60">Teaching team</h3>
            <ul className="mt-2 divide-y divide-pine/10">
              {(classQ.data.teachers ?? []).map((t) => (
                <li key={t.id} className="flex items-center gap-3 py-2">
                  <Avatar name={t.name} picture={t.picture} size={30} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-display text-pine">{t.name}</span>
                    <span className="block truncate text-[16px] text-pine/70">{t.email}</span>
                  </span>
                  {t.is_owner ? (
                    <Chip tone="quiet" className="shrink-0">Owner</Chip>
                  ) : (
                    <IconButton
                      label="Remove co-teacher"
                      variant="ghost"
                      className="h-8 w-8 hover:bg-[#a3341f]/10 hover:text-[#a3341f]"
                      onClick={async () => {
                        if (await confirmDialog({ title: `Remove ${t.name} as a co-teacher?`, body: "They keep their account but lose access to this class.", confirmLabel: "Remove", tone: "danger" })) {
                          removeTeacherMutation.mutate(t.id);
                        }
                      }}
                    >
                      <UserX className="h-4 w-4" strokeWidth={2.5} />
                    </IconButton>
                  )}
                </li>
              ))}
            </ul>
          </Card>
          {!!classQ.data.class.tooYoung && (
            <div className="mb-5 flex flex-wrap items-center gap-3 rounded-[18px] border-[3px] border-[#8a6a1f] bg-[#f7e6bf] px-4 py-3 text-[16px] text-[#5c4611]" data-testid="too-young">
              <span className="min-w-[200px] flex-1">
                {classQ.data.class.tooYoung === 1 ? "A student" : `${classQ.data.class.tooYoung} students`} under 13 couldn't join, because no parent gave permission. We don't keep who it was.
              </span>
              <Button type="button" onClick={() => tooYoungSeen.mutate()} disabled={tooYoungSeen.isPending}>OK</Button>
            </div>
          )}
          {classQ.data.roster.length === 0 && <EmptyState title="No students yet" body="Share the join code or invite students by email." />}
          {/* The list clips to its own radius: rows paint a hover background edge
              to edge, and without clipping the first and last rows fill the card's
              rounded corners in square. */}
          {classQ.data.roster.length > 0 && (
            <ul className="divide-y divide-pine/15 overflow-hidden rounded-[22px] border-[3px] border-pine bg-white">
              {classQ.data.roster
                .filter((r) => r.role === "student")
                .map((r) => (
                  <li key={r.id} className="flex items-center gap-3 px-5 py-3 hover:bg-oat">
                    <Link
                      to={`/classes/${id}/students/${r.id}`}
                      className="flex min-w-0 flex-1 items-center gap-3"
                      title={`Browse ${r.name}'s notebooks`}
                    >
                      <Avatar name={r.name} picture={r.picture} size={32} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-display text-pine">{r.name}</span>
                        <span className="block truncate text-[16px] text-pine/70">{r.email}</span>
                      </span>
                    </Link>
                    {!!r.under_13 && <Chip tone="quiet" className="shrink-0">Under 13</Chip>}
                    <span className="hidden shrink-0 text-[16px] text-pine/50 sm:block">Joined {relativeTime(r.joined_at)}</span>
                    <Link
                      to={`/classes/${id}/students/${r.id}`}
                      title="Browse notebooks"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-pine/50 hover:bg-mint/30 hover:text-pine"
                    >
                      <Eye className="h-4 w-4" strokeWidth={2.5} />
                    </Link>
                    <button
                      type="button"
                      onClick={() => removeStudentMutation.mutate(r.id)}
                      disabled={removeStudentMutation.isPending}
                      title="Remove student"
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-pine/50 hover:bg-[#a3341f]/10 hover:text-[#a3341f] disabled:opacity-60"
                    >
                      <UserX className="h-4 w-4" strokeWidth={2.5} />
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}

      {inviteOpen && <InviteModal classId={id} onClose={() => setInviteOpen(false)} />}
      {coTeacherOpen && <CoTeacherModal classId={id} onClose={() => setCoTeacherOpen(false)} />}
      {familiesOpen && <FamilyAccessModal classId={id!} className={cls.name} onClose={() => setFamiliesOpen(false)} />}
      {newNotebookOpen && (
        <NewNotebookModal
          destination={{ kind: "class", classId: id! }}
          onClose={() => setNewNotebookOpen(false)}
          onCreated={(notebookId) => { setNewNotebookOpen(false); navigate(`/notebooks/${notebookId}/edit`); }}
        />
      )}

      {myNotebookOpen && (
        <NewNotebookModal
          destination={{ kind: "student", classId: id! }}
          onClose={() => setMyNotebookOpen(false)}
          onCreated={(notebookId) => { setMyNotebookOpen(false); navigate(`/notebooks/${notebookId}`); }}
        />
      )}


      {customizeOpen && (
        <CustomizeModal
          classId={id}
          cls={cls}
          coverVersion={coverVersion}
          bumpCover={() => setCoverVersion((v) => v + 1)}
          onClose={() => setCustomizeOpen(false)}
        />
      )}
      {backfillOpen && pendingStudents.length > 0 && (
        <BackfillModal
          classId={id}
          students={pendingStudents}
          assignments={backfillQ.data?.assignments ?? []}
          onClose={() => setBackfillOpen(false)}
        />
      )}

      {confirming && "nb" in confirming && confirming.action === "archive" && (
        <ConfirmModal
          title="Archive this notebook?"
          confirmLabel="Archive it"
          busy={setNotebookArchived.isPending}
          onClose={() => setConfirming(null)}
          onConfirm={() =>
            setNotebookArchived.mutate(
              { notebookId: confirming.nb.id, archived: true },
              { onSettled: () => setConfirming(null) },
            )
          }
          body={
            <>
              <span className="font-bold">{confirming.nb.title}</span> leaves the class. Students
              stop seeing it and can't open it, and everything written in it is kept exactly as it
              is.
              <div className="mt-2">You can bring it back whenever you like.</div>
            </>
          }
        />
      )}

      {confirming && "nb" in confirming && confirming.action === "unarchive" && (
        <ConfirmModal
          title="Bring this back to the class?"
          confirmLabel="Bring it back"
          busy={setNotebookArchived.isPending}
          onClose={() => setConfirming(null)}
          onConfirm={() =>
            setNotebookArchived.mutate(
              { notebookId: confirming.nb.id, archived: false },
              { onSettled: () => setConfirming(null) },
            )
          }
          body={
            <>
              <span className="font-bold">{confirming.nb.title}</span> goes back on the class's
              list, and everyone who had a copy gets it back with their work as they left it.
            </>
          }
        />
      )}

      {confirming && "nb" in confirming && confirming.action === "delete" && (
        <DeleteNotebookDialog
          notebookId={confirming.nb.id}
          onClose={() => setConfirming(null)}
          onDeleted={() => {
            setConfirming(null);
            void qc.invalidateQueries({ queryKey: ["class", id] });
          }}
        />
      )}

      {confirming && "nb" in confirming && confirming.action === "retract" && (
        <RetractNotebookModal
          notebookId={confirming.nb.id}
          title={confirming.nb.title}
          onClose={() => setConfirming(null)}
          onDone={() => void qc.invalidateQueries({ queryKey: ["class", id] })}
        />
      )}

      {confirming && confirming.action === "archive-class" && (
        <ConfirmModal
          title="Archive this class?"
          confirmLabel="Archive the class"
          busy={setClassArchived.isPending}
          onClose={() => setConfirming(null)}
          onConfirm={() => setClassArchived.mutate(true)}
          body={
            <>
              <span className="font-bold">{cls.name}</span> comes off your list, and its notebooks,
              assignments and grades go with it.
              <div className="mt-2">
                Your students keep read-only access from their own <span className="font-bold">Archived
                classes</span> section — they can still read everything they wrote, they just can't
                add to it. Nothing is deleted, and you can bring the whole class back.
              </div>
            </>
          }
        />
      )}

      {deleteClassOpen && (
        <DeleteClassModal
          name={cls.name}
          busy={deleteClass.isPending}
          onClose={() => setDeleteClassOpen(false)}
          onConfirm={() => deleteClass.mutate(cls.name)}
        />
      )}

      {/* The tour talks about what's on the notebooks tab, so it waits for
          that tab and for a clear screen rather than ringing a modal. */}
      {tab === "notebooks" &&
        !inviteOpen && !coTeacherOpen && !newNotebookOpen && !myNotebookOpen &&
        !customizeOpen && !backfillOpen && <Tour place="class" />}
    </Shell>
  );
}
