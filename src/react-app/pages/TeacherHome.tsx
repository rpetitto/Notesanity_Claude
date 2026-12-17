import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { Archive, ArrowLeft, Plus, RotateCcw, Settings2, Users, BookOpen } from "lucide-react";
import { toast } from "sonner";
import Shell, { EmptyState, ErrorNote, Spinner } from "../components/Shell";
import Tour from "../components/Tour";
import { Button, ConfirmModal, Input, Label, Menu, Modal, type MenuItem } from "../components/ui";
import { api, type ClassSummary } from "../lib/api";
import { hasGoogleClientId, listCourses, listStudents, type ClassroomCourse } from "../lib/google";
import { DEFAULT_ACCENT } from "../lib/utils";
import GoogleIcon from "../components/GoogleIcon";
import { ClassSettingsModal } from "./ClassView";

/** `GET /api/classes` rows also carry `emoji` — declared locally since `ClassSummary`
 * (shared with other owners' code) doesn't yet. */
interface ClassRow extends ClassSummary {
  emoji?: string;
  room?: string;
  archived?: number;
  has_cover?: number;
}

/** Close a modal on Escape while it's open. */
function useEscapeClose(active: boolean, onClose: () => void) {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, onClose]);
}

function ClassCard({ cls, menu, coverVersion = 0 }: { cls: ClassRow; menu?: MenuItem[]; coverVersion?: number }) {
  const accent = cls.accent_color || DEFAULT_ACCENT;
  return (
    <Link
      to={`/classes/${cls.id}`}
      className="block overflow-hidden rounded-[22px] border-[3px] border-pine bg-white shadow-[4px_4px_0_0_var(--color-pine)] transition-[transform,box-shadow] hover:-translate-y-0.5 hover:shadow-[5px_5px_0_0_var(--color-pine)]"
    >
      <div className="relative h-20 w-full overflow-hidden">
        <div className="absolute inset-0" style={{ background: `linear-gradient(135deg, ${accent}, ${accent}99)` }} />
        {/* Only requested when the class actually has one — a class without a
            cover has nothing at that URL, and asking anyway just logs a 404
            that looks like a failure and isn't one. */}
        {!!cls.has_cover && (
          <img
            src={`/api/classes/${cls.id}/cover${coverVersion ? `?v=${coverVersion}` : ""}`}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
          />
        )}
      </div>
      <div className="p-4">
        <div className="flex items-center gap-2.5">
          {cls.emoji && (
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 border-pine bg-oat text-[17px]">
              {cls.emoji}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate font-display text-[17px] text-pine">{cls.name}</div>
            <div className="truncate text-[16px] text-pine/70">
              {[cls.section, cls.room].filter(Boolean).join(" · ") || " "}
            </div>
          </div>
          {menu && menu.length > 0 && <Menu items={menu} className="-mr-1" />}
        </div>
        {/* The counts never break inside themselves; if the row is too narrow
            for all three, the tag drops to a second line whole. */}
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-[16px] text-pine/70">
          <span className="flex items-center gap-1 whitespace-nowrap">
            <Users className="h-3.5 w-3.5" strokeWidth={2.5} />
            {cls.student_count} student{cls.student_count === 1 ? "" : "s"}
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap">
            <BookOpen className="h-3.5 w-3.5" strokeWidth={2.5} />
            {cls.notebook_count} notebook{cls.notebook_count === 1 ? "" : "s"}
          </span>
          {/* A teacher can be enrolled in a colleague's class as a student — to
              try the student side, or because they're genuinely taking it.
              Every card says which, so the two read as a pair rather than a
              warning, and it sits down here with the counts rather than
              beside the name, which it was crowding. Sentence case at the
              body size — the header's uppercase label pill is a third wider
              and pushed the counts onto a second line at card width. */}
          <span className="ml-auto shrink-0 rounded-full bg-pine/8 px-2 py-0.5 font-display text-[16px] font-bold text-pine/70">
            {cls.my_role === "teacher" ? "Teaching" : "Enrolled"}
          </span>
        </div>
      </div>
    </Link>
  );
}

/**
 * One way in to a new class. Typing a name is the default; a class that
 * already exists in Google Classroom comes across from the same dialog, with
 * its roster, rather than from a second button beside it.
 */
function NewClassModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [importing, setImporting] = useState(false);
  const [name, setName] = useState("");
  const [section, setSection] = useState("");
  useEscapeClose(true, onClose);

  const mutation = useMutation({
    mutationFn: () => api.post("/api/classes", { name: name.trim(), section: section.trim() }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["classes"] });
      toast.success("Class created");
      onClose();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  if (importing) {
    return (
      <Modal onClose={onClose} title="Import from Google Classroom">
        <button
          type="button"
          onClick={() => setImporting(false)}
          className="-mt-1 mb-3 inline-flex h-11 items-center gap-1.5 rounded-full px-2 font-display text-[16px] text-pine hover:bg-oat"
        >
          <ArrowLeft className="h-4 w-4" strokeWidth={2.5} /> Back to a new class
        </button>
        <ClassroomCourses onDone={onClose} />
      </Modal>
    );
  }

  return (
    <Modal onClose={onClose} title="New class">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          mutation.mutate();
        }}
        className="space-y-4"
      >
        <div>
          <Label>Class name</Label>
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Period 3 Biology"
            className="mt-1.5"
          />
        </div>
        <div>
          <Label>Section (optional)</Label>
          <Input
            value={section}
            onChange={(e) => setSection(e.target.value)}
            placeholder="Room 204"
            className="mt-1.5"
          />
        </div>
        <Button type="submit" variant="primary" disabled={!name.trim() || mutation.isPending} className="w-full">
          {mutation.isPending ? "Creating…" : "Create class"}
        </Button>
      </form>
      {hasGoogleClientId && (
        <>
          <div className="my-4 flex items-center gap-3 text-[16px] text-pine/60" aria-hidden>
            <span className="h-[2px] flex-1 bg-pine/15" /> or <span className="h-[2px] flex-1 bg-pine/15" />
          </div>
          <Button type="button" variant="secondary" className="w-full" onClick={() => setImporting(true)}>
            <GoogleIcon product="classroom" /> Import from Google Classroom
          </Button>
          <p className="mt-2 text-center text-[16px] text-pine/70">Brings a course across with its roster.</p>
        </>
      )}
    </Modal>
  );
}

/** The teacher's Classroom courses; picking one imports it, roster and all. */
function ClassroomCourses({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [courses, setCourses] = useState<ClassroomCourse[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [importingId, setImportingId] = useState<string | null>(null);

  useEffect(() => {
    let canceled = false;
    listCourses()
      .then((list) => {
        if (!canceled) setCourses(list);
      })
      .catch((err: Error) => {
        if (!canceled) setError(err.message);
      })
      .finally(() => {
        if (!canceled) setLoading(false);
      });
    return () => {
      canceled = true;
    };
  }, []);

  const importCourse = async (course: ClassroomCourse) => {
    setImportingId(course.id);
    try {
      const students = await listStudents(course.id);
      const result = await api.post<{ class: { id: string }; added: number; skipped: { email: string; reason: string }[]; backfillPending?: number }>(
        "/api/classes/import-classroom",
        {
          courseId: course.id,
          name: course.name,
          section: course.section ?? "",
          description: course.description ?? course.descriptionHeading ?? "",
          room: course.room ?? "",
          students: students.map((s) => ({ email: s.email, name: s.name, photoUrl: s.photoUrl })),
        },
      );
      await qc.invalidateQueries({ queryKey: ["classes"] });
      if (result.added > 0) toast.success(`Imported ${result.added} student${result.added === 1 ? "" : "s"}`);
      for (const s of result.skipped ?? []) toast.error(`${s.email}: ${s.reason}`);
      onDone();
      // A re-sync that brought new students into a class with work already set
      // goes to that class, where the prompt to give them the work is waiting.
      if (result.backfillPending && result.class?.id) {
        qc.invalidateQueries({ queryKey: ["backfill", result.class.id] });
        navigate(`/classes/${result.class.id}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Import failed");
    } finally {
      setImportingId(null);
    }
  };

  return (
    <>
      {loading && <Spinner label="Loading your courses…" />}
      {!loading && error && <ErrorNote error={new Error(error)} />}
      {!loading && !error && courses && courses.length === 0 && (
        <p className="py-6 text-center text-[16px] text-pine/70">No active courses found in Google Classroom.</p>
      )}
      {!loading && !error && courses && courses.length > 0 && (
        <ul className="space-y-2">
          {courses.map((course) => (
            <li key={course.id}>
              <button
                type="button"
                disabled={importingId !== null}
                onClick={() => importCourse(course)}
                className="flex w-full items-center justify-between rounded-[12px] border-[3px] border-pine px-4 py-3 text-left text-[16px] hover:bg-oat disabled:opacity-60"
              >
                <span>
                  <span className="block font-display text-pine">{course.name}</span>
                  {course.section && <span className="block text-[16px] text-pine/70">{course.section}</span>}
                </span>
                {importingId === course.id && (
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-pine/25 border-t-pine" />
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export default function TeacherHome() {
  const qc = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);
  const { data, isLoading, error } = useQuery({
    queryKey: ["classes", showArchived ? "archived" : "active"],
    queryFn: () =>
      api.get<{ classes: ClassRow[] }>(`/api/classes${showArchived ? "?archived=1" : ""}`),
  });
  const [newClassOpen, setNewClassOpen] = useState(false);

  const [confirming, setConfirming] = useState<ClassRow | null>(null);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  /** Bumped when a cover changes in the settings popup, so the card's image reloads. */
  const [coverVersion, setCoverVersion] = useState(0);

  const setArchived = useMutation({
    mutationFn: ({ classId, archived }: { classId: string; archived: boolean }) =>
      api.patch(`/api/classes/${classId}`, { archived }),
    onSuccess: async (_r, { archived }) => {
      await qc.invalidateQueries({ queryKey: ["classes"] });
      toast.success(archived ? "Class archived" : "Class is back");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  /**
   * Archiving is offered here; deleting is not.
   *
   * Deleting a class needs its name typed back, and a card in a grid is the
   * wrong place to ask for that — it belongs on the class itself, where the
   * person has already navigated to the thing they mean. Settings open as a
   * popup over this list, and deleting is at the foot of that popup, behind
   * the same typed-name confirmation the class page uses.
   */
  const classMenu = (cls: ClassRow): MenuItem[] => [
    {
      label: cls.archived ? "Bring the class back" : "Archive class",
      icon: cls.archived
        ? <RotateCcw className="h-5 w-5" strokeWidth={2.5} />
        : <Archive className="h-5 w-5" strokeWidth={2.5} />,
      hint: cls.archived
        ? "Back on everyone's list, and writable again."
        : "Its notebooks and assignments go too. Students keep read-only access.",
      // Bringing one back is reversible and costs nothing, so it just happens.
      // Archiving changes what a roomful of students can see, so it asks.
      onClick: () =>
        cls.archived
          ? setArchived.mutate({ classId: cls.id, archived: false })
          : setConfirming(cls),
    },
    {
      label: "Open class settings",
      icon: <Settings2 className="h-5 w-5" strokeWidth={2.5} />,
      hint: "Details, emoji, color, cover, and deleting if it comes to that.",
      // A popup over the list, not a trip into the class: the teacher came to
      // change a setting, and should land back where they were when it's done.
      onClick: () => setSettingsFor(cls.id),
    },
  ];

  return (
    <Shell>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-[32px] text-pine">
          {showArchived ? "Archived classes" : "Classes"}
        </h1>
        {/* The two actions are wider than a handset once the title is beside
            them, so they drop to their own line rather than push the page. */}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" onClick={() => setShowArchived((v) => !v)}>
            <Archive className="h-4 w-4" strokeWidth={2.5} />
            {showArchived ? "Back to my classes" : "Archived"}
          </Button>
          {!showArchived && (
            <Button type="button" variant="primary" data-tour="new-class" onClick={() => setNewClassOpen(true)}>
              <Plus className="h-4 w-4" strokeWidth={2.5} />
              New class
            </Button>
          )}
        </div>
      </div>

      {isLoading && <Spinner />}
      {error && <ErrorNote error={error as Error} />}
      {!isLoading && !error && data && data.classes.length === 0 && (
        showArchived ? (
          <EmptyState
            title="Nothing archived"
            body="Classes you archive end up here, with everything in them kept."
          />
        ) : (
          <EmptyState
            title="No classes yet"
            body="Create your first class to start building notebooks for your students."
            action={
              <Button type="button" variant="primary" onClick={() => setNewClassOpen(true)}>
                <Plus className="h-4 w-4" strokeWidth={2.5} />
                New class
              </Button>
            }
          />
        )
      )}
      {!isLoading && !error && data && data.classes.length > 0 && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {data.classes.map((cls) => (
            <ClassCard key={cls.id} cls={cls} menu={classMenu(cls)} coverVersion={coverVersion} />
          ))}
        </div>
      )}

      {newClassOpen && <NewClassModal onClose={() => setNewClassOpen(false)} />}

      {/* Only while nothing else is open: a spotlight over a modal would ring
          the form rather than the button the step is talking about. */}
      {confirming && (
        <ConfirmModal
          title="Archive this class?"
          confirmLabel="Archive the class"
          busy={setArchived.isPending}
          onClose={() => setConfirming(null)}
          onConfirm={() =>
            setArchived.mutate(
              { classId: confirming.id, archived: true },
              { onSettled: () => setConfirming(null) },
            )
          }
          body={
            <>
              <span className="font-bold">{confirming.name}</span> comes off your list, and its
              notebooks, assignments and grades go with it.
              <div className="mt-2">
                Your students keep read-only access from their own{" "}
                <span className="font-bold">Archived classes</span> section. Nothing is deleted, and
                you can bring the whole class back.
              </div>
            </>
          }
        />
      )}

      {settingsFor && (
        <ClassSettingsModal
          classId={settingsFor}
          onClose={() => setSettingsFor(null)}
          onCoverChange={() => setCoverVersion((v) => v + 1)}
        />
      )}

      {!newClassOpen && !confirming && !settingsFor && <Tour place="home" />}
    </Shell>
  );
}
