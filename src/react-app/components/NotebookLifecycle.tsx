/**
 * Retracting, deleting and restoring a class notebook.
 *
 * A published notebook can't be deleted in one press. Retracting comes first:
 * it takes the notebook back from students and keeps every answer and grade,
 * so it's safe to do on a hunch and undo by publishing again. Only a notebook
 * that students don't have can be deleted, and when it was ever published the
 * delete shows what goes with it and asks for the title typed back. A deleted
 * notebook sits in the class's "Recently deleted" list for 30 days.
 *
 * The class page and the editor both open these, so the warnings read the
 * same wherever a teacher starts from.
 */

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ExternalLink, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button, ConfirmModal, Input, Modal } from "./ui";
import { Spinner } from "./Shell";
import { api } from "../lib/api";

/**
 * Every list a class notebook appears in. Lists are cached for 30 seconds, so
 * without this a deleted notebook lingered on the class page and the
 * Notebooks page until a refresh.
 */
export function notebookListsChanged(qc: QueryClient) {
  for (const key of [["class"], ["classes"], ["teaching-notebooks"], ["my-trash"], ["assignments"], ["my-assignments"], ["notebook-assignments"]]) {
    void qc.invalidateQueries({ queryKey: key });
  }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface NotebookImpact {
  title: string;
  status: string;
  everPublished: boolean;
  studentsWithWork: number;
  assignments: number;
  grades: number;
  classroomPosts: { id: string; title: string; link: string | null }[];
}

/** Take a published notebook back from students. */
export function RetractNotebookModal({ notebookId, title, onClose, onDone }: {
  notebookId: string;
  title: string;
  onClose: () => void;
  onDone?: () => void;
}) {
  const qc = useQueryClient();
  const retract = useMutation({
    mutationFn: () => api.post(`/api/notebooks/${notebookId}/retract`),
    onSuccess: () => {
      notebookListsChanged(qc);
      toast.success("Retracted. Students no longer see it, and their work is kept.");
      onDone?.();
      onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <ConfirmModal
      title="Retract this notebook from students?"
      confirmLabel="Retract it"
      busy={retract.isPending}
      onClose={onClose}
      onConfirm={() => retract.mutate()}
      body={
        <>
          <span className="font-bold">{title}</span> goes back to being a draft. Students stop
          seeing it straight away, along with any assignments built from it and their grades.
          <div className="mt-2">
            Nothing is deleted. Every student's work and every grade is kept, and publishing it
            again gives it all back exactly as they left it.
          </div>
          <div className="mt-2 text-pine/60">
            Retracting is also the first step if you want to delete it.
          </div>
        </>
      }
    />
  );
}

/**
 * Delete a notebook students don't have. Fetches what it would take with it
 * first, and asks for the title typed back when that's more than an empty
 * draft.
 */
export function DeleteNotebookDialog({ notebookId, onClose, onDeleted }: {
  notebookId: string;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const qc = useQueryClient();
  const [impact, setImpact] = useState<NotebookImpact | null>(null);
  const [typed, setTyped] = useState("");
  useEffect(() => {
    let live = true;
    api.get<NotebookImpact>(`/api/notebooks/${notebookId}/impact`)
      .then((r) => { if (live) setImpact(r); })
      .catch((e: Error) => { toast.error(e.message); onClose(); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notebookId]);

  const remove = useMutation({
    mutationFn: () => api.del(`/api/notebooks/${notebookId}${impact?.everPublished ? `?confirm=${encodeURIComponent(typed.trim())}` : ""}`),
    onSuccess: () => {
      // The notebook is gone from the server; drop it from the cache now so
      // no screen shows it for even a moment, then refetch every list.
      qc.removeQueries({ queryKey: ["notebook", notebookId] });
      notebookListsChanged(qc);
      toast.success("Deleted. Restore it from Recently deleted, on the class page or the Notebooks page, for 30 days.", { duration: 6000 });
      onDeleted();
    },
    onError: (e: Error) => toast.error(e.message, { duration: 8000 }),
  });

  if (!impact) {
    return <Modal onClose={onClose} title="Delete this notebook?"><div className="py-8"><Spinner label="Checking what's in it…" /></div></Modal>;
  }

  // Students still have it: the only way forward is retracting.
  if (impact.status === "published") {
    return (
      <ConfirmModal
        title="Retract it first"
        confirmLabel="OK"
        onClose={onClose}
        onConfirm={onClose}
        body={<>Students still have <span className="font-bold">{impact.title}</span>. Retract it first, which takes it back from them and keeps their work, and then you can delete it.</>}
      />
    );
  }

  const needsName = impact.everPublished;
  const matches = typed.trim().toLowerCase() === impact.title.trim().toLowerCase();
  const loses = [
    impact.studentsWithWork ? plural(impact.studentsWithWork, "student") + (impact.studentsWithWork === 1 ? " has" : " have") + " written in it" : "",
    impact.assignments ? plural(impact.assignments, "assignment") + " built from it" : "",
    impact.grades ? plural(impact.grades, "grade") + " already given" : "",
  ].filter(Boolean);

  return (
    <Modal onClose={onClose} title="Delete this notebook?">
      <div className="rounded-[14px] border-[3px] border-[#a3341f] bg-[#a3341f]/8 p-4 text-[16px] leading-relaxed text-[#7d2716]">
        This deletes <span className="font-bold">{impact.title}</span>
        {loses.length > 0 ? ", and with it:" : "."}
        {loses.length > 0 && (
          <ul className="mt-2 list-disc space-y-0.5 pl-5 font-bold">
            {loses.map((l) => <li key={l}>{l}</li>)}
          </ul>
        )}
        {loses.length > 0 && (
          <div className="mt-2">All of that work and every one of those grades goes with it.</div>
        )}
        <div className="mt-2">
          It stays in <span className="font-bold">Recently deleted</span> on the class page for 30 days
          in case you change your mind. After that it's gone for good.
        </div>
      </div>

      {impact.classroomPosts.length > 0 && (
        <div className="mt-3 rounded-[12px] border-[3px] border-pine/20 bg-oat p-3 text-[16px] leading-relaxed text-pine/80">
          {impact.classroomPosts.length === 1 ? "One assignment was" : `${impact.classroomPosts.length} assignments were`} posted
          to Google Classroom. Notesanity can't remove {impact.classroomPosts.length === 1 ? "that post" : "those posts"}, so
          delete {impact.classroomPosts.length === 1 ? "it" : "them"} in Classroom too, or students will see a link that opens nothing.
          <ul className="mt-1.5 space-y-0.5">
            {impact.classroomPosts.map((p) => (
              <li key={p.id}>
                {p.link ? (
                  <a href={p.link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-bold text-pine underline">
                    {p.title} <ExternalLink className="h-3.5 w-3.5" strokeWidth={2.5} />
                  </a>
                ) : <span className="font-bold">{p.title}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {needsName && (
        <>
          <label className="label-caps mb-1 mt-5 block text-pine/70" htmlFor="del-notebook">
            Type the notebook's name to confirm
          </label>
          <Input
            id="del-notebook"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={impact.title}
            autoFocus
            autoComplete="off"
          />
        </>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={remove.isPending}>Cancel</Button>
        <Button variant="danger" disabled={(needsName && !matches) || remove.isPending} onClick={() => remove.mutate()}>
          <Trash2 className="h-4 w-4" strokeWidth={2.5} /> {remove.isPending ? "Deleting…" : "Delete notebook"}
        </Button>
      </div>
    </Modal>
  );
}

interface TrashItem {
  id: string; title: string; detail: string; deletedAt: string; purgeAfter: string; deletedBy: string | null;
  classId?: string; className?: string;
}

const daysLeft = (iso: string) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000));

/**
 * "Recently deleted": a class's own list on its Notebooks tab, or, with no
 * class, every class the teacher teaches, on the main Notebooks page. Renders
 * nothing when nothing has been deleted.
 */
export function RecentlyDeleted({ classId }: { classId?: string }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: classId ? ["class", classId, "trash"] : ["my-trash"],
    queryFn: () => api.get<{ items: TrashItem[] }>(classId ? `/api/classes/${classId}/trash` : "/api/my/trash"),
  });
  const restore = useMutation({
    mutationFn: (t: TrashItem) => api.post(`/api/classes/${classId ?? t.classId}/trash/${t.id}/restore`),
    onSuccess: async () => {
      notebookListsChanged(qc);
      toast.success("Restored as a draft. Publish it when you want students to have it again.", { duration: 6000 });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  return (
    <section className="mt-8" data-testid="recently-deleted">
      <h3 className="label-caps mb-1 text-pine/70">Recently deleted</h3>
      <p className="mb-2 text-[15px] text-pine/60">Kept for 30 days, then erased for good.</p>
      <div className="divide-y-2 divide-pine/10 rounded-[14px] border-[3px] border-pine/20 bg-white">
        {items.map((t) => (
          <div key={t.id} className="flex items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="truncate font-display text-[16px] text-pine">{t.title}</div>
              <div className="text-[15px] text-pine/60">
                {!classId && t.className ? `${t.className} · ` : ""}
                {t.detail ? `${t.detail} · ` : ""}erased in {plural(daysLeft(t.purgeAfter), "day")}
              </div>
            </div>
            <Button size="sm" variant="secondary" disabled={restore.isPending} onClick={() => restore.mutate(t)}>
              <RotateCcw className="h-4 w-4" strokeWidth={2.5} /> Restore
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}
