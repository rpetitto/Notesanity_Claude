/**
 * Start loading a screen's data before it's opened.
 *
 * Moving between screens used to mean a click, then a spinner for as long as
 * that screen's requests took. Two things take most of it away:
 *
 * - **On intent.** A pointer resting on a link, a finger landing on it, or
 *   keyboard focus reaching it starts that screen's requests. A click follows
 *   a hover by a couple of hundred milliseconds, which on a school network is
 *   most of a round trip, so the screen usually opens with its data in hand.
 * - **When idle.** A teacher's main tabs (Classes, Notebooks, Assignments,
 *   Library, Settings) are loaded once the first screen has settled, so the
 *   first trip to each opens without a spinner.
 *
 * Each entry has to name the same query key and URL its screen asks for, or
 * the screen fetches again regardless. They're written here, against the
 * screens' own `useQuery` calls, rather than shared, so that this file can be
 * read on its own; if a screen changes what it asks for, change it here too.
 * A prefetch that misses costs one wasted request and nothing else.
 */
import { useEffect } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

type Want = [queryKey: unknown[], url: string];

/** The requests each in-app path makes on arrival. */
export function wantsFor(path: string, role: string | undefined): Want[] {
  const teacher = role === "teacher";
  let m: RegExpMatchArray | null;
  if (path === "/classes") return teacher ? [[["classes", "active"], "/api/classes"]] : [];
  if (path === "/notebooks") return teacher ? [[["teaching-notebooks"], "/api/my/teaching-notebooks"], [["classes", "active"], "/api/classes"]] : [];
  if (path === "/assignments") return teacher ? [[["my-teaching"], "/api/my/teaching"]] : [];
  if (path === "/library") return teacher ? [[["page-library"], "/api/my/page-library"]] : [];
  if (path === "/settings") return [[["auth-methods"], "/api/auth/methods"], ...(teacher ? [[["guide-available"], "/api/my/guide"]] as Want[] : [])];
  if ((m = path.match(/^\/classes\/([^/]+)$/))) {
    const id = m[1];
    return [
      [["class", id], `/api/classes/${id}`],
      [["assignments", id], `/api/classes/${id}/assignments`],
      ...(teacher ? [[["backfill", id], `/api/classes/${id}/backfill`]] as Want[] : []),
    ];
  }
  if ((m = path.match(/^\/notebooks\/([^/]+)\/edit$/))) {
    const id = m[1];
    return teacher ? [
      [["notebook", id], `/api/notebooks/${id}?archived=1`],
      [["notebook-assignments", id], `/api/notebooks/${id}/assignments`],
      [["annotations", id], `/api/notebooks/${id}/annotations`],
    ] : [];
  }
  if ((m = path.match(/^\/notebooks\/([^/]+)\/live$/))) {
    return teacher ? [[["notebook", m[1]], `/api/notebooks/${m[1]}`]] : [];
  }
  if ((m = path.match(/^\/notebooks\/([^/]+)$/))) {
    // A teacher passes through here to the editor; a student does the work.
    return teacher ? [[["notebook-meta", m[1]], `/api/notebooks/${m[1]}`]] : [[["work", m[1]], `/api/notebooks/${m[1]}/work`]];
  }
  return [];
}

function prefetch(qc: QueryClient, wants: Want[]) {
  for (const [queryKey, url] of wants) {
    // Fresh data already in hand is left alone; anything older is refreshed.
    void qc.prefetchQuery({ queryKey, queryFn: () => api.get(url), staleTime: 30_000 });
  }
}

/** The tabs worth having before a teacher reaches for them. */
const TEACHER_TABS = ["/classes", "/notebooks", "/assignments", "/library", "/settings"];

/**
 * Mount once, inside the router, for a signed-in person. Listens on the
 * document rather than on each link, so every link in the app — nav tabs,
 * class cards, notebook cards — is covered without touching them.
 */
export function usePrefetchScreens(role: string | undefined) {
  const qc = useQueryClient();

  useEffect(() => {
    if (!role) return;
    const seen = new Map<string, number>();
    const onIntent = (e: Event) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.origin !== location.origin) return;
      const path = a.pathname;
      if (path === location.pathname) return;
      // A pointer sweeping across a list shouldn't ask for the same screen
      // again and again.
      const last = seen.get(path) ?? 0;
      if (Date.now() - last < 10_000) return;
      seen.set(path, Date.now());
      prefetch(qc, wantsFor(path, role));
    };
    document.addEventListener("pointerover", onIntent, { passive: true });
    document.addEventListener("touchstart", onIntent, { passive: true });
    document.addEventListener("focusin", onIntent);
    return () => {
      document.removeEventListener("pointerover", onIntent);
      document.removeEventListener("touchstart", onIntent);
      document.removeEventListener("focusin", onIntent);
    };
  }, [qc, role]);

  useEffect(() => {
    if (role !== "teacher") return;
    // After the first screen has had the network to itself.
    const idle = (cb: () => void) =>
      "requestIdleCallback" in window
        ? (window as any).requestIdleCallback(cb, { timeout: 4000 })
        : setTimeout(cb, 1500);
    const t = setTimeout(() => idle(() => {
      for (const path of TEACHER_TABS) if (path !== location.pathname) prefetch(qc, wantsFor(path, role));
    }), 1200);
    return () => clearTimeout(t);
  }, [qc, role]);
}
