/**
 * Teacher grading view: a roster on the left, the assigned pages next to it,
 * a grade panel on the right. Picking a student and a page is direct — click
 * either panel — and the page you're looking at carries over when you move to
 * another student, so grading one question across the whole class is just
 * "next student" repeated, with nothing to toggle.
 *
 * Only the assignment's own pages are ever in view, so pages outside its scope
 * are never in the way. Teacher markup is written to a separate layer, which
 * is why annotating never touches what the student drew.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, Check, CheckCheck, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, ClipboardCheck,
  History, ListChecks, Lock, Radio, Mail, MoreVertical, PanelLeft, PanelLeftClose, PanelLeftOpen, Pencil, Send, Trash2, Type as TypeIcon,
  Undo2, Unlock, Upload, Users, X,
} from "lucide-react";
import { toast } from "sonner";
import { DeleteAssignmentDialog } from "../components/DeleteAssignment";
import { api, pageSource, type PageRec, type WorkResponse } from "../lib/api";
import { useNotebookWork } from "../lib/useNotebookWork";
import { parseLayer } from "../lib/ink";
import { useBackTo } from "../lib/useBackTo";
import NotebookSurface, { type LayerMap, type ZoomMode } from "../components/NotebookSurface";
import PageThumb from "../components/PageThumb";
import InkToolbar from "../components/InkToolbar";
import type { ToolState } from "../components/PageCanvas";
import { Avatar, ErrorNote, Spinner } from "../components/Shell";
import { Button, Chip, IconButton, Modal, Textarea, buttonClass } from "../components/ui";
import { cn, relativeTime, dueLabel } from "../lib/utils";
import { hasGoogleClientId, pushGrades, type ClassroomGrade, type GradePushResult } from "../lib/google";
import { letterPercent } from "../../shared/grades.mjs";
import { letterFor } from "../../shared/answers.mjs";
import type { CheckResponse } from "./CheckByQuestion";
import GoogleIcon from "../components/GoogleIcon";

/** Header controls share one height so a row of them lines up. */
const BUTTON_ROW =
  "inline-flex h-12 items-center gap-2 rounded-full border-[3px] border-pine bg-white px-5 " +
  "font-display text-[17px] font-bold text-pine shadow-[4px_4px_0_0_var(--color-pine)] " +
  "transition-[transform,box-shadow] hover:bg-oat active:translate-x-[3px] active:translate-y-[3px] active:shadow-none";

const RAIL_KEY = "notesanity:gradeRail";
const ROSTER_KEY = "notesanity:gradeRoster";

function PageRail({
  pages, pageNumbers, notebookId, activePageId, onSelect, ink,
}: {
  pages: PageRec[];
  pageNumbers?: number[];
  notebookId: string;
  activePageId: string;
  onSelect: (index: number, pageId: string) => void;
  /**
   * The three layers stacked on each page, so the rail shows which ones this
   * student actually wrote on — the question a teacher is asking when they
   * scan it — and which have already been marked.
   */
  ink?: { master?: LayerMap; student?: LayerMap; teacher?: LayerMap };
}) {
  return (
    <div className="flex flex-col gap-3">
      {pages.map((page, i) => {
        const active = page.id === activePageId;
        return (
          <button
            key={page.id}
            type="button"
            onClick={() => onSelect(i, page.id)}
            className={cn(
              "flex flex-col items-center gap-1 rounded-[12px] border-2 p-1.5 text-left transition-colors",
              active ? "border-pine bg-mint/40" : "border-transparent hover:bg-oat",
            )}
          >
            <PageThumb
              {...pageSource(notebookId, page)}
              width={64}
              overlays={ink && [ink.master?.[page.id], ink.student?.[page.id], ink.teacher?.[page.id]]}
            />
            <span className="w-full truncate text-center text-[16px] text-pine/70">
              Page {pageNumbers?.[i] ?? i + 1}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Roster list, shared by the persistent left panel and its mobile drawer. */
/**
 * A side panel's header: its hide button on the left, where a notebook's page
 * list keeps its own, and the panel's name. Same 48px band as the notebook's
 * Pages/Assignments tabs, so the two screens line up.
 */
function PanelHeader({ label, onHide, hideLabel }: { label: string; onHide: () => void; hideLabel: string }) {
  return (
    <div className="flex h-12 shrink-0 items-center border-b-2 border-pine/12">
      <button
        type="button"
        onClick={onHide}
        title={hideLabel}
        aria-label={hideLabel}
        className="flex h-12 w-10 shrink-0 items-center justify-center text-pine/60 hover:bg-oat hover:text-pine"
      >
        <PanelLeftClose className="h-4 w-4" strokeWidth={2.5} />
      </button>
      <span className="min-w-0 truncate font-display text-[17px] font-bold text-pine">{label}</span>
    </div>
  );
}

function RosterList({
  rows, studentIdx, onSelect,
}: {
  rows: GradeRow[];
  studentIdx: number;
  onSelect: (index: number) => void;
}) {
  return (
    <>
      {rows.map((r, i) => (
        <button
          key={r.student.id}
          onClick={() => onSelect(i)}
          className={cn(
            "flex w-full items-center gap-2.5 border-l-[3px] px-3 py-2.5 text-left hover:bg-oat",
            i === studentIdx ? "border-pine bg-mint/30" : "border-transparent",
          )}
        >
          <Avatar name={r.student.name} picture={r.student.picture} size={32} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[16px] font-bold text-pine">{r.student.name}</div>
            <div className="text-[16px] text-pine/70">
              {r.status.replace("_", " ")}
              {r.lastWorkedAt && ` · ${relativeTime(r.lastWorkedAt)}`}
            </div>
          </div>
          {r.graded && (
            <span title="Graded">
              <Check className="h-4 w-4 text-pine" strokeWidth={2.5} />
            </span>
          )}
        </button>
      ))}
    </>
  );
}

interface GradeRow {
  student: { id: string; name: string; email: string; picture?: string | null; under13?: number };
  status: string;
  submittedAt: string | null;
  returnedAt: string | null;
  /** When this student last put ink or an answer on the assigned pages. */
  lastWorkedAt: string | null;
  grade: { points: number | null; letter: string | null; complete: number | null };
  feedback: string;
  graded: boolean;
  /** This student's own due date, when they have an extension. */
  dueOverride?: string | null;
  /** Let off this assignment: they joined late, or the teacher excused them. */
  excused?: boolean;
}

const LETTERS = ["A", "B", "C", "D", "F"];

/** An ISO time as a <input type="datetime-local"> value, in the viewer's own time zone. */
const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/**
 * One student's own due date: an extension, or an accommodation an IEP
 * requires. It replaces the class's date for this student everywhere they
 * see it, and in the gradebook's "Missing".
 */
function ExtensionControl({ classDue, override, onChange, busy }: {
  classDue: string | null; override: string | null | undefined; onChange: (dueAt: string | null) => void; busy: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(toLocalInput(override ?? classDue));
  useEffect(() => { setValue(toLocalInput(override ?? classDue)); setEditing(false); }, [override, classDue]);
  return (
    <div className="mt-5 border-t-2 border-pine/10 pt-4" data-testid="extension">
      <div className="label-caps text-pine/70">Due date for this student</div>
      <p className="mt-1 text-[16px] text-pine">
        {override ? <><b>{dueLabel(override)}</b> <span className="text-pine/60">· extended from {classDue ? dueLabel(classDue).replace(/^Due /, "") : "no date"}</span></> : dueLabel(classDue)}
      </p>
      {editing ? (
        <div className="mt-2 grid gap-2">
          <input type="datetime-local" aria-label="New due date for this student" value={value} onChange={(e) => setValue(e.target.value)}
            className="h-11 rounded-[12px] border-[3px] border-pine px-2 text-[16px] outline-none focus:ring-[3px] focus:ring-mint" />
          <div className="flex gap-2">
            <Button size="sm" variant="primary" disabled={busy || !value} onClick={() => onChange(new Date(value).toISOString())}>Save date</Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>{override ? "Change" : "Give an extension"}</Button>
          {override && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onChange(null)}>Use the class date</Button>}
        </div>
      )}
    </div>
  );
}

/**
 * Excusing one student from this assignment: it leaves their lists and isn't
 * counted as missing. Work already handed in can't be excused.
 */
function ExcuseControl({ excused, handedIn, onChange, busy }: {
  excused: boolean; handedIn: boolean; onChange: (excused: boolean) => void; busy: boolean;
}) {
  if (handedIn && !excused) return null;
  return (
    <div className="mt-4 border-t-2 border-pine/10 pt-4" data-testid="excuse">
      <div className="label-caps text-pine/70">Excused</div>
      <p className="mt-1 text-[16px] text-pine">
        {excused
          ? "This student is excused. It doesn't show up for them or count as missing."
          : "Let this student off this assignment."}
      </p>
      <div className="mt-2">
        <Button size="sm" variant={excused ? "secondary" : "ghost"} disabled={busy} onClick={() => onChange(!excused)}>
          {excused ? "Give it to them after all" : "Excuse this student"}
        </Button>
      </div>
    </div>
  );
}

/** "Pages 4, 7-9" reads far better than "3 pages" when you're about to grade them. */
export function formatPageNumbers(numbers?: number[]): string {
  if (!numbers?.length) return "No pages";
  const sorted = [...numbers].sort((a, b) => a - b);
  const runs: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i <= sorted.length; i++) {
    const n = sorted[i];
    if (n !== prev + 1) {
      runs.push(start === prev ? `${start}` : `${start}\u2013${prev}`);
      start = n;
    }
    prev = n;
  }
  return `Page${sorted.length === 1 ? "" : "s"} ${runs.join(", ")}`;
}

export default function Grading() {
  const { assignmentId = "" } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const goBack = useBackTo("/assignments");
  const [searchParams, setSearchParams] = useSearchParams();

  const detail = useQuery({
    queryKey: ["assignment", assignmentId],
    queryFn: () => api.get<{ assignment: any; isTeacher: boolean; rows?: GradeRow[] }>(`/api/assignments/${assignmentId}`),
    enabled: !!assignmentId,
  });

  const assignment = detail.data?.assignment;
  const rows = detail.data?.rows ?? [];
  const isTeacher = detail.data?.isTeacher ?? false;

  // Whether there's anything left for "Return all graded" to actually do.
  const anyGraded = rows.some((r) => r.graded);
  const outstanding = rows.some((r) => r.graded && !r.returnedAt);
  const allMarkedAndReturned = anyGraded && rows.every((r) => !r.graded || !!r.returnedAt);

  const [studentIdx, setStudentIdx] = useState(0);
  /**
   * The roster is the first thing grading actually starts with — pick a
   * student, then a page, then look at it — so it defaults open the same way
   * the page rail does, and remembers whichever way a teacher leaves it.
   */
  const [rosterOpen, setRosterOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(ROSTER_KEY);
      if (saved !== null) return saved === "1";
    } catch { /* ignore */ }
    return typeof window === "undefined" || window.innerWidth >= 640;
  });
  useEffect(() => {
    try { localStorage.setItem(ROSTER_KEY, rosterOpen ? "1" : "0"); } catch { /* ignore */ }
  }, [rosterOpen]);
  const [rosterMobileOpen, setRosterMobileOpen] = useState(false);
  const [zoom, setZoom] = useState<ZoomMode>("page");
  const [tool, setTool] = useState<ToolState>({
    kind: "select", color: "#D93025", width: 2.5, stamp: "✅", fontSize: 14, erase: "quick",
  });
  const [fingerDraw, setFingerDraw] = useState(false);

  const [railOpen, setRailOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(RAIL_KEY);
      if (saved !== null) return saved === "1";
    } catch { /* ignore */ }
    return typeof window === "undefined" || window.innerWidth >= 640;
  });
  useEffect(() => {
    try { localStorage.setItem(RAIL_KEY, railOpen ? "1" : "0"); } catch { /* ignore */ }
  }, [railOpen]);

  const [railMobileOpen, setRailMobileOpen] = useState(false);
  const [gradeSheetOpen, setGradeSheetOpen] = useState(false);
  useEffect(() => {
    if (!railMobileOpen && !gradeSheetOpen && !rosterMobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setRailMobileOpen(false); setGradeSheetOpen(false); setRosterMobileOpen(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [railMobileOpen, gradeSheetOpen, rosterMobileOpen]);

  const [visiblePage, setVisiblePage] = useState<string>("");
  const scrollRef = useRef<HTMLDivElement>(null);

  const [menuOpen, setMenuOpen] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [reopenModalOpen, setReopenModalOpen] = useState(false);
  useEffect(() => {
    if (!historyOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setHistoryOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [historyOpen]);

  // Deep-link support: `?student=<id>` opens straight to that row, once.
  const appliedStudentParam = useRef(false);
  useEffect(() => {
    if (appliedStudentParam.current || rows.length === 0) return;
    appliedStudentParam.current = true;
    const sid = searchParams.get("student");
    if (!sid) return;
    const idx = rows.findIndex((r) => r.student.id === sid);
    if (idx >= 0) setStudentIdx(idx);
  }, [rows, searchParams]);

  const current = rows[studentIdx];
  const studentId = current?.student.id;

  // Keep the URL in sync with whichever student is on screen so it's shareable —
  // but only write when it actually differs, to avoid a set/read loop.
  useEffect(() => {
    if (!studentId) return;
    if (searchParams.get("student") === studentId) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("student", studentId);
        return next;
      },
      { replace: true },
    );
  }, [studentId, searchParams, setSearchParams]);

  const openDeleteModal = () => {
    setMenuOpen(false);
    setShowDeleteModal(true);
  };

  /*
   * Ask only for the pages this assignment covers.
   *
   * Grading always threw the rest away anyway (see `assignedPages` below), but
   * now that a page's ink is an object fetch rather than a column, loading a
   * whole notebook per student — and prefetching the next one — is the
   * difference between a handful of reads and a hundred.
   */
  const scope = assignment?.pageIds?.length ? `&pages=${assignment.pageIds.join(",")}` : "";
  const workUrl = (id: string) =>
    `/api/notebooks/${assignment.notebookId}/work?student=${encodeURIComponent(id)}${scope}`;

  // Scores against the answer key, for the whole class at once — the grade
  // panel offers the current student's as a suggestion.
  const check = useQuery({
    queryKey: ["check", assignmentId],
    queryFn: () => api.get<CheckResponse>(`/api/assignments/${assignmentId}/check`),
    enabled: isTeacher && !!assignmentId,
  });
  const keyed = !!check.data?.fields.some((f) => f.counted);
  const keyScore = keyed ? check.data?.students.find((s) => s.student.id === studentId)?.score : undefined;

  const work = useQuery({
    queryKey: ["work", assignment?.notebookId, studentId, scope],
    queryFn: () => api.get<WorkResponse>(workUrl(studentId!)),
    enabled: !!assignment?.notebookId && !!studentId,
  });

  // Warm the next student's pages so horizontal navigation feels instant.
  useEffect(() => {
    const next = rows[studentIdx + 1];
    if (!next || !assignment?.notebookId) return;
    qc.prefetchQuery({
      queryKey: ["work", assignment.notebookId, next.student.id, scope],
      queryFn: () => api.get<WorkResponse>(workUrl(next.student.id)),
    });
  }, [rows, studentIdx, assignment?.notebookId, qc, scope]);

  const notebookWork = useNotebookWork({
    notebookId: assignment?.notebookId ?? "",
    studentId,
    writeTarget: studentId ? "teacher" : null,
    data: work.data,
  });

  const masterLayers = useMemo<LayerMap>(() => {
    const map: LayerMap = {};
    for (const a of (work.data as any)?.masterAnnotations ?? []) map[a.pageId] = parseLayer(a.data);
    return map;
  }, [work.data]);

  const assignedPages = useMemo(() => {
    const all = work.data?.pages ?? [];
    if (!assignment?.pageIds?.length) return all;
    const allowed = new Set<string>(assignment.pageIds);
    return all.filter((p) => allowed.has(p.id));
  }, [work.data?.pages, assignment]);

  /** Which assigned page is currently on screen, for the stepper's label and bounds. */
  const visiblePageIdx = Math.max(0, assignedPages.findIndex((p) => p.id === visiblePage));

  const goStudent = (delta: number) => {
    setStudentIdx((i) => Math.max(0, Math.min(rows.length - 1, i + delta)));
  };

  const scrollToPage = (pageId: string, smooth = true) => {
    scrollRef.current
      ?.querySelector(`[data-page-id="${pageId}"]`)
      ?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
  };

  /** Step to the next/previous assigned page from wherever is currently in view. */
  const goPage = (delta: number) => {
    const i = assignedPages.findIndex((p) => p.id === visiblePage);
    const next = assignedPages[Math.max(0, Math.min(assignedPages.length - 1, (i < 0 ? 0 : i) + delta))];
    if (next) { setVisiblePage(next.id); scrollToPage(next.id); }
  };

  const goToRailPage = (_index: number, pageId: string) => {
    setVisiblePage(pageId);
    scrollToPage(pageId);
    setRailMobileOpen(false);
  };

  /**
   * Moving to another student keeps you looking at the same page you were on
   * — grading question 4 for the whole class means it should still be
   * question 4 after "next student", with no toggle to remember to set.
   * Instant rather than smooth: this is a continuation of where you already
   * were, not a new destination to travel to.
   */
  useEffect(() => {
    if (!visiblePage || work.isLoading) return;
    scrollToPage(visiblePage, false);
  }, [studentId, work.isLoading]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "ArrowLeft") { e.preventDefault(); goStudent(-1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); goStudent(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); goPage(-1); }
      else if (e.key === "ArrowDown") { e.preventDefault(); goPage(1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const grade = useMutation({
    mutationFn: (body: any) => api.post(`/api/assignments/${assignmentId}/grade`, { studentId, ...body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["assignment", assignmentId] }),
    onError: (e: Error) => toast.error(e.message),
  });
  const extend = useMutation({
    mutationFn: (dueAt: string | null) => api.post(`/api/assignments/${assignmentId}/extension`, { studentId, dueAt }),
    onSuccess: (_r, dueAt) => {
      qc.invalidateQueries({ queryKey: ["assignment", assignmentId] });
      toast.success(dueAt ? "Extension saved" : "Back to the class due date");
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const excuse = useMutation({
    mutationFn: (excused: boolean) => api.post(`/api/assignments/${assignmentId}/excuse`, { studentId, excused }),
    onSuccess: (_r, excused) => {
      qc.invalidateQueries({ queryKey: ["assignment", assignmentId] });
      qc.invalidateQueries({ queryKey: ["gradebook"] });
      toast.success(excused ? "Excused" : "Assigned to them again");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  /**
   * The same grades, in the only shape Classroom understands.
   *
   * Points go across as they are, complete/incomplete as the one-point
   * assignment it was posted as, and a letter as its value out of 100 (A 95,
   * B 85 … shared/grades.mjs) — the number Notesanity's own averages use.
   */
  const classroomGradesFor = (all: GradeRow[]): ClassroomGrade[] => {
    // A child's grades stay here: a parent's yes by email doesn't cover passing them on.
    const target = all.filter((r) => !r.student.under13);
    if (assignment?.grading === "points") {
      return target
        .filter((r) => r.grade.points !== null)
        .map((r) => ({ email: r.student.email, points: Number(r.grade.points) }));
    }
    if (assignment?.grading === "complete") {
      return target
        .filter((r) => r.grade.complete !== null)
        .map((r) => ({ email: r.student.email, points: r.grade.complete ? 1 : 0 }));
    }
    if (assignment?.grading === "letter") {
      return target
        .filter((r) => letterPercent(r.grade.letter) !== null)
        .map((r) => ({ email: r.student.email, points: letterPercent(r.grade.letter)! }));
    }
    return [];
  };
  /** Letters need the coursework graded out of 100, which older posts weren't. */
  const classroomOpts = () => (assignment?.grading === "letter" ? { maxPoints: 100 } : {});

  const returnWork = useMutation({
    mutationFn: async (body: { studentId?: string; all?: boolean }) => {
      await api.post(`/api/assignments/${assignmentId}/return`, body);

      const courseId: string | undefined = assignment?.googleCourseId;
      const courseworkId: string | undefined = assignment?.googleCourseworkId;
      const none = { classroom: null as GradePushResult | null, classroomError: null as string | null };
      if (!courseId || !courseworkId) return none;

      const target = rows.filter((r) => r.graded && (body.all || r.student.id === body.studentId));
      const grades = classroomGradesFor(target);
      if (grades.length === 0) return none;

      // Returning here is the act that matters and it already succeeded;
      // Classroom is the mirror. A failure to mirror is reported, not thrown,
      // or the teacher would think the grades hadn't gone out at all.
      try {
        return { classroom: await pushGrades(courseId, courseworkId, grades, classroomOpts()), classroomError: null };
      } catch (e) {
        return { classroom: null, classroomError: (e as Error).message };
      }
    },
    onSuccess: (res, vars) => {
      qc.invalidateQueries({ queryKey: ["assignment", assignmentId] });
      toast.success(vars.all ? "Grades returned to the class" : "Returned to student");
      reportClassroom(res);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  /**
   * Send every returned grade to Classroom again — after a student turns their
   * work in there, or when the first attempt was refused. Classroom only lets a
   * grade reach the student once the work is turned in there, so a grade held
   * the first time goes through on a second send once it has been.
   */
  const resendClassroom = useMutation({
    mutationFn: async () => {
      const courseId: string | undefined = assignment?.googleCourseId;
      const courseworkId: string | undefined = assignment?.googleCourseworkId;
      if (!courseId || !courseworkId) return { classroom: null as GradePushResult | null, classroomError: null as string | null };
      const grades = classroomGradesFor(rows.filter((r) => r.graded && r.returnedAt));
      if (grades.length === 0) return { classroom: null, classroomError: "No returned grades to send yet." };
      try {
        return { classroom: await pushGrades(courseId, courseworkId, grades, classroomOpts()), classroomError: null };
      } catch (e) {
        return { classroom: null, classroomError: (e as Error).message };
      }
    },
    onSuccess: (res) => reportClassroom(res),
    onError: (e: Error) => toast.error(e.message),
  });

  /**
   * Whether Classroom held something back last time — the only time a second
   * send helps. Remembered per assignment on this device, so the button is
   * there when it's needed and gone once everything has gone through.
   */
  const heldKey = `notesanity:classroom-held:${assignmentId}`;
  const [classroomHeld, setClassroomHeld] = useState<boolean>(() => {
    try { return localStorage.getItem(heldKey) === "1"; } catch { return false; }
  });
  const markHeld = (held: boolean) => {
    setClassroomHeld(held);
    try { if (held) localStorage.setItem(heldKey, "1"); else localStorage.removeItem(heldKey); } catch { /* private mode */ }
  };

  function reportClassroom(res: { classroom: GradePushResult | null; classroomError: string | null }) {
      if (res.classroomError || res.classroom) markHeld(!!res.classroomError || (res.classroom?.held ?? 0) > 0);
      if (res.classroomError) {
        toast.error("Google Classroom didn't take the grades", {
          description: res.classroomError,
          action: { label: "Send again", onClick: () => resendClassroom.mutate() },
        });
      } else if (res.classroom) {
        const { returned, held, missing } = res.classroom;
        if (returned > 0) {
          toast.success(`${returned} grade${returned === 1 ? "" : "s"} sent to Google Classroom`);
        }
        if (held > 0) {
          toast.message(`${held} grade${held === 1 ? " is" : "s are"} waiting in Classroom`, {
            description:
              "Classroom won't return a grade on work that wasn't turned in there, so it's a draft grade in your Classroom " +
              "gradebook. Once the student turns it in on Classroom, send it again — or return it from Classroom.",
            action: { label: "Send again", onClick: () => resendClassroom.mutate() },
          });
        }
        if (missing.length > 0) {
          toast.message(`${missing.length} student${missing.length === 1 ? " isn't" : "s aren't"} in the Classroom course`, {
            description: missing.slice(0, 5).join(", ") + (missing.length > 5 ? "…" : ""),
          });
        }
      }
  }

  const reopen = useMutation({
    mutationFn: () => api.post(`/api/assignments/${assignmentId}/reopen`, { studentId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["assignment", assignmentId] });
      toast.success("Reopened for the student");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (detail.isLoading) return <Spinner label="Loading assignment…" />;
  if (detail.error) return <div className="p-6"><ErrorNote error={detail.error as Error} /></div>;
  if (!assignment) return null;

  if (rows.length === 0) {
    return (
      <div className="p-6">
        <Link to={`/classes/${assignment.classId}`} className="text-[16px] font-bold text-pine underline">← Back to class</Link>
        <div className="mt-6 rounded-[22px] border-[3px] border-dashed border-pine/40 bg-white p-10 text-center">
          <div className="font-display font-bold text-pine">No students yet</div>
          <p className="mt-1 text-[16px] text-pine/70">Add students to this class and they'll show up here.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-dvh flex-col bg-oat">
      <header className="flex flex-wrap items-center gap-3 border-b-2 border-pine/12 bg-white px-3 py-2">
        <IconButton label="Back" onClick={goBack}>
          <ArrowLeft className="h-4 w-4" strokeWidth={2.5} />
        </IconButton>
        {/* On a computer the panels hide and show from their own headers, the
            way a notebook's page list does; on a phone they are drawers,
            opened from here. */}
        <button
          type="button"
          onClick={() => setRosterMobileOpen(true)}
          className={cn(BUTTON_ROW, "sm:hidden")}
          aria-label="Show roster"
        >
          <Users className="h-4 w-4" strokeWidth={2.5} /> Roster
        </button>
        <button
          type="button"
          onClick={() => setRailMobileOpen(true)}
          className={cn(BUTTON_ROW, "sm:hidden")}
          aria-label="Show pages"
        >
          <PanelLeft className="h-4 w-4" strokeWidth={2.5} /> Pages
        </button>
        <div className="min-w-0 flex-1 sm:flex-initial">
          <div className="truncate font-display text-[16px] font-bold text-pine">{assignment.title}</div>
          <div className="truncate text-[16px] text-pine/70">
            {formatPageNumbers(assignment.pageNumbers)} · {dueLabel(assignment.dueAt)}
          </div>
        </div>

        {/* The actions outgrow a handset on their own, so they wrap among
            themselves rather than pushing the page sideways. */}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {outstanding ? (
            <Button variant="primary" onClick={() => returnWork.mutate({ all: true })}>
              <Send className="h-4 w-4" strokeWidth={2.5} /> Return all graded
            </Button>
          ) : allMarkedAndReturned ? (
            <Chip tone="mint" icon={<CheckCheck className="h-3.5 w-3.5" strokeWidth={2.5} />}>
              All graded and returned
            </Chip>
          ) : (
            <Button variant="secondary" disabled>
              <Send className="h-4 w-4" strokeWidth={2.5} /> Nothing to return yet
            </Button>
          )}
          {classroomHeld && assignment.googleCourseId && assignment.googleCourseworkId && hasGoogleClientId && rows.some((r) => r.graded && r.returnedAt) && (
            <Button variant="secondary" onClick={() => resendClassroom.mutate()} disabled={resendClassroom.isPending} title="Send the returned grades to Google Classroom again">
              <GoogleIcon product="classroom" /> {resendClassroom.isPending ? "Sending…" : "Send grades to Classroom"}
            </Button>
          )}

          <Link to={`/notebooks/${assignment.notebookId}/live${assignment.pageIds?.length === 1 ? `?page=${assignment.pageIds[0]}` : ""}`} className={buttonClass("secondary", "sm")}>
            <Radio className="h-4 w-4" strokeWidth={2.5} /> Live
          </Link>
          {(check.data?.fields.length ?? 0) > 0 && (
            <Link to={`/assignments/${assignmentId}/check`} className={buttonClass("secondary", "sm")}>
              <ListChecks className="h-4 w-4" strokeWidth={2.5} /> Check by question
            </Link>
          )}

          <Button variant="secondary" size="sm" onClick={() => setHistoryOpen(true)}>
            <History className="h-4 w-4" strokeWidth={2.5} /> History
          </Button>

          {isTeacher && (
            <div className="relative">
              <IconButton
                label="Assignment options"
                onClick={() => setMenuOpen((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
              >
                <MoreVertical className="h-4 w-4" strokeWidth={2.5} />
              </IconButton>
              {menuOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
                  <div className="absolute right-0 top-full z-50 mt-1 w-48 overflow-hidden rounded-[12px] border-[3px] border-pine bg-white py-1 shadow-[4px_4px_0_0_var(--color-pine)]">
                    <button
                      onClick={() => { setMenuOpen(false); navigate(`/assignments/${assignmentId}/edit`); }}
                      className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-[16px] text-pine hover:bg-oat"
                    >
                      <Pencil className="h-4 w-4" strokeWidth={2.5} /> Edit assignment
                    </button>
                    <button
                      onClick={openDeleteModal}
                      className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-[16px] text-[#a3341f] hover:bg-[#a3341f]/8"
                    >
                      <Trash2 className="h-4 w-4" strokeWidth={2.5} /> Delete assignment
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Navigation bar — the two axes, each its own bordered group so eight
          small controls read as two decisions instead of a loose handful of
          icons. Picking a student or a page directly happens in the panels on
          the left now; these are the fast, no-panel-needed way to step. */}
      <div className="flex items-center gap-3 overflow-x-auto border-b-2 border-pine/12 bg-oat px-3 py-2">
        <div className="flex shrink-0 items-center gap-0.5 rounded-full border-[3px] border-pine bg-white p-1">
          <button onClick={() => setStudentIdx(0)} disabled={studentIdx === 0}
            className="flex h-9 w-9 items-center justify-center rounded-full text-pine hover:bg-oat disabled:opacity-30" title="First student">
            <ChevronsLeft className="h-4 w-4" strokeWidth={2.5} />
          </button>
          <button onClick={() => goStudent(-1)} disabled={studentIdx === 0}
            className="flex h-9 w-9 items-center justify-center rounded-full text-pine hover:bg-oat disabled:opacity-30" title="Previous student (←)">
            <ChevronLeft className="h-4 w-4" strokeWidth={2.5} />
          </button>

          <div className="flex shrink-0 items-center gap-2 px-2">
            <Avatar name={current?.student.name ?? ""} picture={current?.student.picture} size={24} />
            <div className="min-w-0">
              <div className="max-w-[120px] truncate text-[16px] font-bold text-pine">{current?.student.name}</div>
            </div>
            <span className="text-[16px] tabular-nums text-pine/50">{studentIdx + 1}/{rows.length}</span>
          </div>

          <button onClick={() => goStudent(1)} disabled={studentIdx >= rows.length - 1}
            className="flex h-9 w-9 items-center justify-center rounded-full text-pine hover:bg-oat disabled:opacity-30" title="Next student (→)">
            <ChevronRight className="h-4 w-4" strokeWidth={2.5} />
          </button>
          <button onClick={() => setStudentIdx(rows.length - 1)} disabled={studentIdx >= rows.length - 1}
            className="flex h-9 w-9 items-center justify-center rounded-full text-pine hover:bg-oat disabled:opacity-30" title="Last student">
            <ChevronsRight className="h-4 w-4" strokeWidth={2.5} />
          </button>
        </div>

        {/* Just a stepper through the assigned pages — it moves the page in
            view, nothing more. The page you're on already carries over when
            you switch students, so there's nothing here to explain. */}
        <div className="flex shrink-0 items-center gap-0.5 rounded-full border-[3px] border-pine bg-white p-1">
          <button onClick={() => goPage(-1)} disabled={visiblePageIdx <= 0}
            className="flex h-9 w-9 items-center justify-center rounded-full text-pine hover:bg-oat disabled:opacity-30" title="Previous page (↑)">
            <ChevronLeft className="h-4 w-4" strokeWidth={2.5} />
          </button>
          <span className="whitespace-nowrap px-1 text-[16px] tabular-nums text-pine/70">
            Page {Math.min(visiblePageIdx + 1, assignedPages.length || 1)} of {assignedPages.length || 1}
          </span>
          <button onClick={() => goPage(1)} disabled={visiblePageIdx >= assignedPages.length - 1}
            className="flex h-9 w-9 items-center justify-center rounded-full text-pine hover:bg-oat disabled:opacity-30" title="Next page (↓)">
            <ChevronRight className="h-4 w-4" strokeWidth={2.5} />
          </button>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2 text-[16px]">
          <StatusPill row={current} />
        </div>
      </div>

      <div className="overflow-x-auto">
        <InkToolbar
          tool={tool}
          onToolChange={setTool}
          fingerDraw={fingerDraw}
          onFingerDrawChange={setFingerDraw}
          onUndo={() => visiblePage && notebookWork.undo(visiblePage)}
          onRedo={() => visiblePage && notebookWork.redo(visiblePage)}
          canUndo={!!visiblePage && notebookWork.canUndo(visiblePage)}
          canRedo={!!visiblePage && notebookWork.canRedo(visiblePage)}
          status={notebookWork.status}
          teacherPalette
          allowComments
          zoom={zoom}
          onZoomChange={setZoom}
        />
      </div>

      {/* Mobile roster drawer — opens over everything else, since picking a
          student is the first thing grading does. */}
      {rosterMobileOpen && (
        <div className="fixed inset-0 z-40 flex sm:hidden">
          <div className="absolute inset-0 bg-pine/40" onClick={() => setRosterMobileOpen(false)} aria-hidden />
          <aside className="relative flex h-full w-72 max-w-[85vw] flex-col overflow-y-auto border-r-2 border-pine/12 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b-2 border-pine/12 px-3 py-2">
              <span className="label-caps text-pine/70">Roster</span>
              <button
                type="button"
                onClick={() => setRosterMobileOpen(false)}
                className="rounded-full p-1.5 text-pine hover:bg-pine/8"
                aria-label="Close roster"
              >
                <ArrowLeft className="h-4 w-4" strokeWidth={2.5} />
              </button>
            </div>
            <RosterList
              rows={rows}
              studentIdx={studentIdx}
              onSelect={(i) => { setStudentIdx(i); setRosterMobileOpen(false); }}
            />
          </aside>
        </div>
      )}

      {/* Mobile page rail drawer */}
      {railMobileOpen && (
        <div className="fixed inset-0 z-40 flex sm:hidden">
          <div className="absolute inset-0 bg-pine/40" onClick={() => setRailMobileOpen(false)} aria-hidden />
          <aside className="relative flex h-full w-[200px] max-w-[85vw] flex-col overflow-y-auto border-r-2 border-pine/12 bg-white px-2 py-3 shadow-xl">
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="label-caps text-pine/70">Pages</span>
              <button
                type="button"
                onClick={() => setRailMobileOpen(false)}
                className="rounded-full p-1.5 text-pine hover:bg-pine/8"
                aria-label="Close pages"
              >
                <ArrowLeft className="h-4 w-4" strokeWidth={2.5} />
              </button>
            </div>
            <PageRail
              pages={assignedPages}
              pageNumbers={assignment.pageNumbers}
              notebookId={assignment.notebookId}
              activePageId={visiblePage}
              onSelect={goToRailPage}
              ink={{
                master: masterLayers,
                student: notebookWork.studentLayers,
                teacher: notebookWork.teacherLayers,
              }}
            />
          </aside>
        </div>
      )}

      {/* Roster sits to the left of the pages, matching the order you actually
          work in: pick a student, then a page, then look at it. */}
      <div className="flex min-h-0 flex-1">
        {/* Hidden panels leave a slim strip with a button to bring each back —
            the same strip, in the same place, as a notebook's page list. */}
        {(!rosterOpen || !railOpen) && (
          <aside className="hidden w-11 shrink-0 flex-col items-center gap-1 border-r-2 border-pine/12 bg-white pt-1 sm:flex">
            {!rosterOpen && (
              <button
                type="button"
                onClick={() => setRosterOpen(true)}
                title="Show students"
                aria-label="Show students"
                className="flex h-10 w-10 items-center justify-center rounded-full text-pine/70 hover:bg-oat hover:text-pine"
              >
                <Users className="h-4 w-4" strokeWidth={2.5} />
              </button>
            )}
            {!railOpen && (
              <button
                type="button"
                onClick={() => setRailOpen(true)}
                title="Show pages"
                aria-label="Show pages"
                className="flex h-10 w-10 items-center justify-center rounded-full text-pine/70 hover:bg-oat hover:text-pine"
              >
                <PanelLeftOpen className="h-4 w-4" strokeWidth={2.5} />
              </button>
            )}
          </aside>
        )}
        {rosterOpen && (
          <aside className="hidden w-64 shrink-0 flex-col border-r-2 border-pine/12 bg-white sm:flex">
            <PanelHeader label="Students" onHide={() => setRosterOpen(false)} hideLabel="Hide students" />
            <div className="min-h-0 flex-1 overflow-y-auto">
              <RosterList rows={rows} studentIdx={studentIdx} onSelect={setStudentIdx} />
            </div>
          </aside>
        )}
        {railOpen && (
          <aside className="hidden w-[112px] shrink-0 flex-col border-r-2 border-pine/12 bg-white sm:flex">
            <PanelHeader label="Pages" onHide={() => setRailOpen(false)} hideLabel="Hide pages" />
            <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
            <PageRail
              pages={assignedPages}
              pageNumbers={assignment.pageNumbers}
              notebookId={assignment.notebookId}
              activePageId={visiblePage}
              onSelect={goToRailPage}
              ink={{
                master: masterLayers,
                student: notebookWork.studentLayers,
                teacher: notebookWork.teacherLayers,
              }}
            />
            </div>
          </aside>
        )}

        <div className="min-h-0 min-w-0 flex-1">
          {work.isLoading ? (
            <Spinner label="Loading student work…" />
          ) : work.error ? (
            <div className="p-6"><ErrorNote error={work.error as Error} /></div>
          ) : (
            <NotebookSurface
              notebookId={assignment.notebookId}
              pages={assignedPages}
              fields={work.data?.fields ?? []}
              studentLayers={notebookWork.studentLayers}
              studentId={studentId}
              teacherLayers={notebookWork.teacherLayers}
              masterLayers={masterLayers}
              fieldValues={notebookWork.fieldValues}
              writeTarget="teacher"
              tool={tool}
              fingerDraw={fingerDraw}
              zoom={zoom}
              onZoomChange={setZoom}
              fieldsEditable={false}
              showMarkHistory
              onLayerChange={notebookWork.setLayer}
              onFieldChange={() => {}}
              onVisiblePageChange={setVisiblePage}
              scrollRef={scrollRef}
            />
          )}
        </div>

        <GradePanel
          assignment={assignment}
          row={current}
          onSave={(body) => grade.mutate(body)}
          onReturn={() => returnWork.mutate({ studentId })}
          onReopen={() => setReopenModalOpen(true)}
          onExtend={(d) => extend.mutate(d)}
          extending={extend.isPending}
          onExcuse={(x) => excuse.mutate(x)}
          excusing={excuse.isPending}
          keyScore={keyScore}
          saving={grade.isPending}
          mobileOpen={gradeSheetOpen}
          onMobileClose={() => setGradeSheetOpen(false)}
        />
      </div>

      {/* Sticky grade trigger for phones — the grade panel only lives in a
          bottom sheet below lg:, so grading needs an always-reachable entry point. */}
      <button
        type="button"
        onClick={() => setGradeSheetOpen(true)}
        className="fixed bottom-4 right-4 z-30 inline-flex min-h-[52px] items-center gap-2 rounded-full border-[3px] border-pine bg-pine px-5 font-display text-[16px] font-bold text-oat shadow-[4px_4px_0_0_var(--color-pine)] lg:hidden"
        style={{ marginBottom: "env(safe-area-inset-bottom)" }}
      >
        <ClipboardCheck className="h-4 w-4" strokeWidth={2.5} /> Grade
        {current?.graded && <Check className="h-4 w-4 text-mint" strokeWidth={2.5} />}
      </button>

      {showDeleteModal && (
        <DeleteAssignmentDialog
          assignmentId={assignmentId}
          onClose={() => setShowDeleteModal(false)}
          onDeleted={() => navigate(`/classes/${assignment.classId}?tab=assignments`)}
        />
      )}

      {reopenModalOpen && current && (
        <Modal onClose={() => setReopenModalOpen(false)}>
          <div className="flex items-start justify-between">
            <h3 className="text-[17px] text-pine">Reopen for {current.student.name}?</h3>
            <button
              onClick={() => setReopenModalOpen(false)}
              className="rounded-full p-1 text-pine/50 hover:bg-pine/8"
              aria-label="Close"
            >
              <X className="h-4 w-4" strokeWidth={2.5} />
            </button>
          </div>
          <p className="mt-3 text-[16px] leading-relaxed text-pine/80">
            This lets {current.student.name} change their work again. The change will be recorded in the history.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setReopenModalOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={reopen.isPending}
              onClick={() => { reopen.mutate(undefined, { onSuccess: () => setReopenModalOpen(false) }); }}
            >
              <Unlock className="h-4 w-4" strokeWidth={2.5} /> Reopen
            </Button>
          </div>
        </Modal>
      )}

      {historyOpen && (
        <HistoryDrawer
          assignmentId={assignmentId}
          studentId={studentId}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </div>
  );
}

const ACTIVITY_ICON: Record<string, typeof Pencil> = {
  edit: Pencil,
  annotate: Pencil,
  answer: TypeIcon,
  note: TypeIcon,
  upload: Upload,
  submit: Send,
  unsubmit: Undo2,
  grade: CheckCheck,
  return: Mail,
  reopen: Unlock,
};

interface ActivityEvent {
  id: string;
  action: string;
  detail: string;
  at: string;
  pageId: string | null;
  actor: string;
  actorRole: string;
}

/** Right-hand drawer showing one student's full activity history for this assignment. */
function HistoryDrawer({
  assignmentId, studentId, onClose,
}: {
  assignmentId: string;
  studentId?: string;
  onClose: () => void;
}) {
  const activity = useQuery({
    queryKey: ["activity", assignmentId, studentId],
    queryFn: () =>
      api.get<{ events: ActivityEvent[] }>(
        `/api/activity?assignment=${encodeURIComponent(assignmentId)}&student=${encodeURIComponent(studentId!)}`,
      ),
    enabled: !!assignmentId && !!studentId,
  });
  const events = activity.data?.events ?? [];

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="absolute inset-0 bg-pine/40" onClick={onClose} aria-hidden />
      <aside className="relative flex h-full w-full max-w-sm flex-col border-l-2 border-pine/12 bg-white shadow-xl">
        <div className="flex items-start justify-between border-b-2 border-pine/12 px-4 py-3">
          <div>
            <h3 className="font-display text-[16px] font-bold text-pine">History</h3>
            <p className="mt-0.5 text-[16px] leading-relaxed text-pine/70">
              Everything that's happened to this work. Students see the same list.
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-full p-1.5 text-pine/50 hover:bg-pine/8"
            aria-label="Close history"
          >
            <X className="h-4 w-4" strokeWidth={2.5} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {activity.isLoading ? (
            <Spinner label="Loading history…" />
          ) : events.length === 0 ? (
            <p className="py-8 text-center text-[16px] text-pine/60">Nothing recorded yet.</p>
          ) : (
            <ul className="space-y-3">
              {events.map((ev) => {
                const Icon = ACTIVITY_ICON[ev.action] ?? Pencil;
                return (
                  <li key={ev.id} className="flex items-start gap-2.5">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 border-pine/20 text-pine">
                      <Icon className="h-3.5 w-3.5" strokeWidth={2.5} />
                    </span>
                    <div className="min-w-0">
                      <p className="text-[16px] leading-snug text-pine">{ev.detail}</p>
                      <p className="mt-0.5 text-[16px] text-pine/60">
                        {ev.actor} · <span title={ev.at}>{relativeTime(ev.at)}</span>
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}

function StatusPill({ row }: { row?: GradeRow }) {
  if (!row) return null;
  if (row.excused) return <Chip tone="quiet">excused</Chip>;
  const tone: Record<string, "quiet" | "warn" | "default" | "mint"> = {
    not_started: "quiet",
    in_progress: "warn",
    submitted: "default",
    returned: "mint",
  };
  return (
    <Chip
      tone={tone[row.status] ?? "quiet"}
      icon={row.status === "returned" ? <Check className="h-3 w-3" strokeWidth={2.5} /> : undefined}
    >
      {row.status.replace("_", " ")}
      {row.submittedAt
        ? ` · handed in ${relativeTime(row.submittedAt)}`
        : row.lastWorkedAt
          ? ` · worked ${relativeTime(row.lastWorkedAt)}`
          : ""}
    </Chip>
  );
}

function GradePanel({
  assignment, row, onSave, onReturn, onReopen, onExtend, extending, onExcuse, excusing, saving, mobileOpen, onMobileClose, keyScore,
}: {
  assignment: any;
  row?: GradeRow;
  /** Their score against the answer key, when the assignment's boxes have one. */
  keyScore?: { earned: number; possible: number; pending: number; answered: number };
  onSave: (body: any) => void;
  onReturn: () => void;
  onReopen: () => void;
  onExtend: (dueAt: string | null) => void;
  extending: boolean;
  onExcuse: (excused: boolean) => void;
  excusing: boolean;
  saving: boolean;
  mobileOpen: boolean;
  onMobileClose: () => void;
}) {
  const [points, setPoints] = useState<string>("");
  const [letter, setLetter] = useState<string>("");
  const [complete, setComplete] = useState<boolean | null>(null);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    setPoints(row?.grade.points === null || row?.grade.points === undefined ? "" : String(row.grade.points));
    setLetter(row?.grade.letter ?? "");
    setComplete(row?.grade.complete === null || row?.grade.complete === undefined ? null : !!row.grade.complete);
    setFeedback(row?.feedback ?? "");
  }, [row?.student.id, row?.grade.points, row?.grade.letter, row?.grade.complete, row?.feedback]);

  if (!row) return null;

  const submit = () =>
    onSave({
      points: assignment.grading === "points" ? (points === "" ? null : Number(points)) : null,
      letter: assignment.grading === "letter" ? letter || null : null,
      complete: assignment.grading === "complete" ? complete : null,
      feedback,
    });

  /**
   * A returned grade is a record of what the student has already been told, so
   * the panel stops being a form until the teacher reopens it. Leaving the
   * inputs live with no way to save would be the worse half-measure: a teacher
   * would change a mark and find nowhere to commit it.
   */
  const returned = !!row.returnedAt;

  const fromKey = keyScore && keyScore.possible > 0 && (assignment.grading === "points" || assignment.grading === "letter")
    ? assignment.grading === "points"
      ? String(Math.round((keyScore.earned / keyScore.possible) * Number(assignment.pointsMax ?? 100) * 100) / 100)
      : letterFor((keyScore.earned / keyScore.possible) * 100)
    : null;
  const usingKey = fromKey !== null && (assignment.grading === "points" ? points === fromKey : letter === fromKey);

  const fields = (
    <>
      {keyScore && keyScore.possible > 0 && (
        <div className="mt-4 rounded-[14px] border-2 border-pine/15 bg-oat/60 p-3" data-testid="key-score">
          <div className="label-caps text-pine/70">Answer key</div>
          <div className="mt-0.5 font-display text-[18px] font-bold text-pine">
            {keyScore.earned} of {keyScore.possible} point{keyScore.possible === 1 ? "" : "s"}
          </div>
          {keyScore.pending > 0 && (
            <p className="text-[15px] text-[#5c4611]">
              {keyScore.pending} answer{keyScore.pending === 1 ? "" : "s"} still to check
            </p>
          )}
          {fromKey !== null && !returned && (
            <Button
              variant="secondary"
              size="sm"
              className="mt-2"
              disabled={usingKey}
              onClick={() => (assignment.grading === "points" ? setPoints(fromKey) : setLetter(fromKey))}
            >
              {usingKey ? "Using it" : `Use ${fromKey}${assignment.grading === "points" ? ` / ${assignment.pointsMax}` : ""} as the grade`}
            </Button>
          )}
        </div>
      )}

      {assignment.grading === "points" && (
        <div className="mt-4">
          <label className="label-caps block text-pine/70">Points</label>
          <div className="mt-1 flex items-center gap-2">
            <input
              type="number"
              value={points}
              onChange={(e) => setPoints(e.target.value)}
              disabled={returned}
              min={0}
              max={assignment.pointsMax}
              className="w-20 rounded-[12px] border-[3px] border-pine px-2 py-1.5 text-[16px] outline-none focus:ring-[3px] focus:ring-mint disabled:opacity-60"
            />
            <span className="text-[16px] text-pine/70">/ {assignment.pointsMax}</span>
          </div>
        </div>
      )}

      {assignment.grading === "letter" && (
        <div className="mt-4">
          <label className="label-caps block text-pine/70">Letter</label>
          <div className="mt-1 flex gap-1">
            {LETTERS.map((l) => (
              <button
                key={l}
                onClick={() => setLetter(l)}
                disabled={returned}
                className={cn(
                  "h-10 flex-1 rounded-[12px] border-[3px] text-[16px] font-bold disabled:opacity-60",
                  letter === l ? "border-pine bg-mint text-pine" : "border-pine/20 text-pine/70 hover:bg-oat",
                )}
              >
                {l}
              </button>
            ))}
          </div>
        </div>
      )}

      {assignment.grading === "complete" && (
        <div className="mt-4 flex gap-2">
          <button
            onClick={() => setComplete(true)}
            disabled={returned}
            className={cn("h-10 flex-1 rounded-[12px] border-[3px] text-[16px] font-bold disabled:opacity-60",
              complete === true ? "border-pine bg-mint text-pine" : "border-pine/20 text-pine/70 hover:bg-oat")}
          >
            Complete
          </button>
          <button
            onClick={() => setComplete(false)}
            disabled={returned}
            className={cn("h-10 flex-1 rounded-[12px] border-[3px] text-[16px] font-bold disabled:opacity-60",
              complete === false ? "border-[#a3341f] bg-[#a3341f]/10 text-[#a3341f]" : "border-pine/20 text-pine/70 hover:bg-oat")}
          >
            Incomplete
          </button>
        </div>
      )}

      <label className="label-caps mt-4 block text-pine/70">Comment</label>
      <Textarea
        value={feedback}
        onChange={(e) => setFeedback(e.target.value)}
        rows={4}
        disabled={returned}
        placeholder="Nice work on question 3…"
        className="mt-1 text-[16px] disabled:opacity-60"
      />

      {!returned && (() => {
        // A graded assignment needs its grade before either button means
        // anything; one graded on feedback alone can be saved as it is.
        const hasGrade =
          assignment.grading === "points" ? points.trim() !== "" && Number.isFinite(Number(points)) :
          assignment.grading === "letter" ? !!letter :
          assignment.grading === "complete" ? complete !== null :
          true;
        return (
          <>
            <Button variant="secondary" onClick={submit} disabled={saving || !hasGrade} className="mt-3 w-full">
              Save grade
            </Button>
            <Button variant="primary" onClick={() => { submit(); onReturn(); }} disabled={saving || !hasGrade} className="mt-2 w-full">
              <Send className="h-4 w-4" strokeWidth={2.5} /> Save &amp; return
            </Button>
            {!hasGrade && (
              <p className="mt-2 text-[16px] text-pine/60">
                {assignment.grading === "points" ? "Enter points to save." : assignment.grading === "letter" ? "Choose a grade to save." : "Choose Complete or Incomplete to save."}
              </p>
            )}
          </>
        );
      })()}

      {returned && (
        <p className="mt-3 flex items-start gap-1.5 text-[16px] text-pine/70">
          <Lock className="mt-1 h-3 w-3 shrink-0" strokeWidth={2.5} />
          <span>Returned {relativeTime(row.returnedAt)}. Reopen it to change the grade or comment.</span>
        </p>
      )}

      {row.submittedAt && (
        <Button variant="secondary" onClick={onReopen} className="mt-3 w-full">
          <Unlock className="h-4 w-4" strokeWidth={2.5} /> Reopen for student
        </Button>
      )}

      <ExtensionControl classDue={assignment.dueAt ?? null} override={row.dueOverride} onChange={onExtend} busy={extending} />
      <ExcuseControl excused={!!row.excused} handedIn={!!row.submittedAt || row.graded} onChange={onExcuse} busy={excusing} />
    </>
  );

  return (
    <>
      <aside className="hidden w-64 shrink-0 flex-col border-l-2 border-pine/12 bg-white p-4 lg:flex">
        <h3 className="font-display text-[16px] font-bold text-pine">Grade</h3>
        <p className="mt-0.5 text-[16px] text-pine/70">Saved privately until you return it.</p>
        {fields}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex items-end lg:hidden">
          <div className="absolute inset-0 bg-pine/40" onClick={onMobileClose} aria-hidden />
          <div
            className="relative flex max-h-[80vh] w-full flex-col overflow-y-auto rounded-t-[22px] border-[3px] border-pine bg-white p-4 shadow-xl"
            style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="font-display text-[16px] font-bold text-pine">Grade — {row.student.name}</h3>
                <p className="mt-0.5 text-[16px] text-pine/70">Saved privately until you return it.</p>
              </div>
              <button
                onClick={onMobileClose}
                className="rounded-full p-1.5 text-pine/50 hover:bg-pine/8"
                aria-label="Close grade panel"
              >
                <X className="h-4 w-4" strokeWidth={2.5} />
              </button>
            </div>
            {fields}
          </div>
        </div>
      )}
    </>
  );
}
