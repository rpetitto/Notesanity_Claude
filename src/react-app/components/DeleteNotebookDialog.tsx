import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { Button, Modal } from "./ui";
import { Spinner } from "./Shell";

interface Impact { students: number; assignments: number; grades: number; published: boolean; restorableDays: number }

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * Deleting a class notebook.
 *
 * A draft nobody has seen goes with an ordinary "are you sure". One students
 * have had is different: their work and the grades built on it go too, so the
 * dialog says exactly how much, offers archiving (which loses nothing) as the
 * other way out, and won't delete until the teacher ticks that they mean it.
 * What's deleted is kept for 30 days and can be put back by us.
 */
export function DeleteNotebookDialog({
  notebookId, title, pageCount, onClose, onDeleted, onArchiveInstead,
}: {
  notebookId: string;
  title: string;
  pageCount: number;
  onClose: () => void;
  onDeleted: () => void;
  onArchiveInstead: () => void;
}) {
  const impact = useQuery({
    queryKey: ["delete-impact", notebookId],
    queryFn: () => api.get<Impact>(`/api/notebooks/${notebookId}/delete-impact`),
    staleTime: 0,
  });
  const [sure, setSure] = useState(false);
  const used = !!impact.data && (impact.data.published || impact.data.assignments > 0);
  const remove = useMutation({
    mutationFn: () => api.del(`/api/notebooks/${notebookId}${used ? "?confirm=work" : ""}`),
    onSuccess: () => {
      toast.success(used ? "Notebook deleted. If that was a mistake, ask us within 30 days and we'll bring it back." : "Notebook deleted");
      onDeleted();
    },
    onError: (e: Error) => toast.error(e.message, { duration: 8000 }),
  });

  return (
    <Modal onClose={remove.isPending ? () => {} : onClose} title="Delete this notebook?">
      {impact.isLoading ? (
        <Spinner label="Checking what's in it…" />
      ) : !used ? (
        <p className="text-[16px] leading-relaxed text-pine/80" data-testid="delete-simple">
          This deletes <b>{title}</b> and its {n(pageCount, "page")}. It hasn't been published, so no
          student has a copy to lose.
        </p>
      ) : (
        <div data-testid="delete-used">
          <div className="rounded-[14px] border-[3px] border-[#a3341f] bg-[#a3341f]/8 p-4 text-[16px] leading-relaxed text-[#7d2716]">
            <p>Deleting <b>{title}</b> also deletes, for everyone:</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>{impact.data!.students === 1 ? "1 student's work in it" : impact.data!.students ? `${impact.data!.students} students' work in it` : "Each student's copy (nobody has written in theirs yet)"}</li>
              {impact.data!.assignments > 0 && (
                <li>
                  {n(impact.data!.assignments, "assignment")} built on it
                  {impact.data!.grades ? `, with ${n(impact.data!.grades, "grade")}` : ""}
                </li>
              )}
            </ul>
            <p className="mt-2">Grades already sent to Google Classroom stay there.</p>
          </div>
          <p className="mt-3 text-[16px] leading-relaxed text-pine/80">
            To take it away from students and keep everything,{" "}
            <button
              type="button"
              onClick={onArchiveInstead}
              disabled={remove.isPending}
              className="inline font-bold text-pine underline decoration-mint decoration-2 underline-offset-2"
            >
              archive it instead
            </button>
            . You can bring an archived notebook back any time.
          </p>
          <label className="mt-3 flex min-h-[44px] cursor-pointer items-start gap-3 text-[16px] font-bold text-pine">
            <input
              type="checkbox"
              checked={sure}
              onChange={(e) => setSure(e.target.checked)}
              className="mt-0.5 h-5 w-5 shrink-0 accent-[#a3341f]"
            />
            Delete my students' work and grades along with it
          </label>
        </div>
      )}
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={remove.isPending}>Cancel</Button>
        <Button
          variant="danger"
          onClick={() => remove.mutate()}
          disabled={impact.isLoading || !!impact.error || remove.isPending || (used && !sure)}
        >
          <Trash2 className="h-4 w-4" strokeWidth={2.5} /> {remove.isPending ? "Deleting…" : "Delete notebook"}
        </Button>
      </div>
      {impact.error && <p className="mt-3 text-[16px] text-[#a3341f]">{(impact.error as Error).message}</p>}
    </Modal>
  );
}
