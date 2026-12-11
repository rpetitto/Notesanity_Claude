/**
 * Shared state for working inside a notebook instance: layer maps, undo history,
 * field values, and the autosave queue that keeps them on the server.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, type WorkResponse } from "./api";
import { useAutosave } from "./autosave";
import { type LayerData, emptyLayer, serializeLayer, serializeDelta } from "./ink";
import { buildLayerMaps, type LayerMap } from "../components/NotebookSurface";

const HISTORY_LIMIT = 40;

interface Options {
  notebookId: string;
  studentId?: string;
  /** Which layer this session writes to. `null` is read-only. */
  writeTarget: "student" | "teacher" | null;
  data?: WorkResponse;
}

export function useNotebookWork({ notebookId, studentId, writeTarget, data }: Options) {
  const [studentLayers, setStudentLayers] = useState<LayerMap>({});
  const [teacherLayers, setTeacherLayers] = useState<LayerMap>({});
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const revs = useRef<Record<string, number>>({});
  /**
   * The strokes the server is known to hold, per layer, as the very objects
   * that are in state. Identity is what tells an append apart from an erase.
   */
  const syncedStrokes = useRef<Record<string, LayerData["s"]>>({});
  const dirtyLayers = useRef<Set<string>>(new Set());
  const dirtyValues = useRef<Set<string>>(new Set());

  // Undo/redo, scoped to the page currently being edited.
  const history = useRef<Record<string, { past: LayerData[]; future: LayerData[] }>>({});
  const [historyTick, setHistoryTick] = useState(0);

  const saveKey = `notesanity:work:${notebookId}:${studentId ?? "me"}:${writeTarget ?? "ro"}`;
  const layersRef = useRef({ studentLayers, teacherLayers, fieldValues });
  layersRef.current = { studentLayers, teacherLayers, fieldValues };
  /** Whose work the unsaved marks belong to, captured when they were made. */
  const dirtyOwner = useRef<{ notebookId: string; studentId?: string; target: "student" | "teacher" } | null>(null);
  const markDirty = () => { if (writeTarget) dirtyOwner.current = { notebookId, studentId, target: writeTarget }; };

  /**
   * Send what's unsaved for the work being left, addressed to its owner, before
   * the state moves on to someone else's. Whole layers, retried a few times —
   * this is the rare path, so it favours certainty over bytes.
   */
  const rescueUnsaved = () => {
    const owner = dirtyOwner.current;
    if (!owner || (dirtyLayers.current.size === 0 && dirtyValues.current.size === 0)) return;
    const { studentLayers: sl, teacherLayers: tl, fieldValues: fv } = layersRef.current;
    const map = owner.target === "teacher" ? tl : sl;
    const query = owner.studentId ? `?student=${encodeURIComponent(owner.studentId)}` : "";
    const jobs: (() => Promise<unknown>)[] = [];
    for (const pageId of dirtyLayers.current) {
      const layer = map[pageId] ?? emptyLayer();
      const url = `/api/notebooks/${owner.notebookId}/layers/${pageId}${query}`;
      let rev = revs.current[`${owner.target}:${pageId}`] ?? 0;
      jobs.push(async () => {
        try {
          await api.put(url, { kind: owner.target, data: serializeLayer(layer), rev });
        } catch (err) {
          const theirs = err instanceof ApiError && err.status === 409 ? err.body?.rev : undefined;
          if (typeof theirs !== "number") throw err;
          rev = theirs;
          await api.put(url, { kind: owner.target, data: serializeLayer(layer), rev });
        }
      });
    }
    if (dirtyValues.current.size > 0 && owner.target === "student") {
      const values = Array.from(dirtyValues.current).map((fieldId) => ({ fieldId, value: fv[fieldId] ?? "" }));
      jobs.push(() => api.put(`/api/notebooks/${owner.notebookId}/values${query}`, { values }));
    }
    for (const job of jobs) {
      void (async () => {
        for (const wait of [0, 1000, 3000, 8000]) {
          if (wait) await new Promise((r) => setTimeout(r, wait));
          try { await job(); return; } catch { /* try again */ }
        }
      })();
    }
    dirtyOwner.current = null;
  };

  /** Whose work the state currently holds — a new key means a different notebook, student or layer. */
  const loadedKey = useRef<string | null>(null);

  useEffect(() => {
    if (!data) return;
    const maps = buildLayerMaps(data.layers);
    const sameWork = loadedKey.current === saveKey;
    loadedKey.current = saveKey;

    if (!sameWork) {
      // Marks made in the last second on the work we're leaving (the next
      // student in grading) haven't been sent yet. Clearing them here used to
      // drop them; send them now, for whoever they belong to.
      rescueUnsaved();
      setStudentLayers(maps.student);
      setTeacherLayers(maps.teacher);
      revs.current = maps.revs;
      // Everything just loaded is by definition what the server holds, so the
      // first stroke drawn after opening a page can already go up as a delta.
      syncedStrokes.current = {};
      for (const [pageId, layer] of Object.entries(maps.student)) {
        syncedStrokes.current[`student:${pageId}`] = layer.s.slice();
      }
      for (const [pageId, layer] of Object.entries(maps.teacher)) {
        syncedStrokes.current[`teacher:${pageId}`] = layer.s.slice();
      }
      history.current = {};
      dirtyLayers.current.clear();
      dirtyValues.current.clear();
      const values: Record<string, string> = {};
      for (const v of data.values) values[v.field_id] = v.value;
      setFieldValues(values);
      return;
    }

    /**
     * The same work, fetched again — the window regained focus, or something
     * else on the page refreshed it. Taking it wholesale used to throw away
     * the undo history and any ink still waiting to save. Keep every layer we
     * already hold at the revision the server reports (and anything unsaved);
     * take only what genuinely changed elsewhere.
     */
    const merge = (kind: "student" | "teacher", prev: LayerMap, incoming: LayerMap): LayerMap => {
      const out: LayerMap = { ...incoming };
      for (const [pageId, layer] of Object.entries(prev)) {
        const key = `${kind}:${pageId}`;
        const unsaved = kind === writeTarget && dirtyLayers.current.has(pageId);
        // A refetch that left before our latest save landed reports an older
        // revision than we hold; ours is the newer one.
        if (unsaved || (maps.revs[key] ?? 0) <= (revs.current[key] ?? 0)) { out[pageId] = layer; continue; }
        // Changed on the server: theirs wins, and this page's history no longer applies.
        if (kind === writeTarget) delete history.current[pageId];
        revs.current[key] = maps.revs[key];
        syncedStrokes.current[key] = (incoming[pageId] ?? emptyLayer()).s.slice();
      }
      for (const pageId of Object.keys(incoming)) {
        const key = `${kind}:${pageId}`;
        if (!(pageId in prev)) { revs.current[key] = maps.revs[key]; syncedStrokes.current[key] = incoming[pageId].s.slice(); }
      }
      return out;
    };
    const { studentLayers: sPrev, teacherLayers: tPrev, fieldValues: vPrev } = layersRef.current;
    setStudentLayers(merge("student", sPrev, maps.student));
    setTeacherLayers(merge("teacher", tPrev, maps.teacher));
    const values: Record<string, string> = {};
    for (const v of data.values) values[v.field_id] = v.value;
    for (const id of dirtyValues.current) if (id in vPrev) values[id] = vPrev[id];
    setFieldValues(values);
    // Not the same object any more, but the same content — the state above is
    // only a new map, so pages that didn't change keep their layer objects and
    // don't repaint.
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const { status, queue, flush } = useAutosave<number>({
    key: saveKey,
    enabled: writeTarget !== null,
    save: async () => {
      const target = writeTarget;
      if (!target) return;
      const map = target === "teacher" ? layersRef.current.teacherLayers : layersRef.current.studentLayers;
      const pageIds = Array.from(dirtyLayers.current);
      const query = studentId ? `?student=${encodeURIComponent(studentId)}` : "";

      for (const pageId of pageIds) {
        const layer = map[pageId] ?? emptyLayer();
        const revKey = `${target}:${pageId}`;
        const url = `/api/notebooks/${notebookId}/layers/${pageId}${query}`;
        const rev = revs.current[revKey] ?? 0;
        const synced = syncedStrokes.current[revKey];

        // A pure append leaves every already-saved stroke untouched, so the
        // strokes we sent last time are still the same objects in the same
        // order. Erasing or undoing rebuilds the array and fails this check,
        // which is exactly when the whole layer has to go.
        const appended =
          synced !== undefined &&
          layer.s.length >= synced.length &&
          synced.every((st, i) => st === layer.s[i]);

        /**
         * Send the whole layer, answering a refused revision with the one the
         * server reports it holds.
         *
         * Retrying the revision that was just refused can only be refused
         * again, so without this a single conflict became a save loop that
         * never recovered — the failure this whole path exists to survive.
         */
        const putWhole = async (baseRev: number): Promise<{ rev: number }> => {
          try {
            return await api.put<{ rev: number }>(url, { kind: target, data: serializeLayer(layer), rev: baseRev });
          } catch (err) {
            const theirs = err instanceof ApiError && err.status === 409 ? err.body?.rev : undefined;
            if (typeof theirs !== "number" || theirs === baseRev) throw err;
            return await api.put<{ rev: number }>(url, { kind: target, data: serializeLayer(layer), rev: theirs });
          }
        };

        let res: { rev: number };
        if (appended) {
          try {
            res = await api.put<{ rev: number }>(url, {
              kind: target,
              rev,
              delta: serializeDelta(layer, synced!.length),
            });
          } catch (err) {
            // The server refused the base revision — a save from another
            // device, or one of ours it never acknowledged. Fall back to the
            // whole layer, starting from the revision it says it has.
            const theirs = err instanceof ApiError && err.status === 409 ? err.body?.rev : undefined;
            res = await putWhole(typeof theirs === "number" ? theirs : rev);
          }
        } else {
          res = await putWhole(rev);
        }

        revs.current[revKey] = res.rev;
        // Remember the exact stroke objects the server now holds.
        syncedStrokes.current[revKey] = layer.s.slice();

        // Ink drawn while this request was in flight left the page dirty for a
        // reason. Clearing the flag regardless dropped those strokes on the
        // floor: the next flush found nothing to send and reported success.
        const current = (target === "teacher" ? layersRef.current.teacherLayers : layersRef.current.studentLayers)[pageId];
        if (current === layer) dirtyLayers.current.delete(pageId);
      }

      if (dirtyValues.current.size > 0 && target === "student") {
        const ids = Array.from(dirtyValues.current);
        await api.put(`/api/notebooks/${notebookId}/values${query}`, {
          values: ids.map((fieldId) => ({ fieldId, value: layersRef.current.fieldValues[fieldId] ?? "" })),
        });
        dirtyValues.current.clear();
      }
    },
  });

  /**
   * Put one page's layer in place now. History is kept outside React's state
   * updaters on purpose: an updater may run twice (StrictMode does it every
   * time), and popping the undo stack inside one skipped a step.
   */
  const place = useCallback((target: "student" | "teacher", pageId: string, next: LayerData) => {
    const field = target === "teacher" ? "teacherLayers" : "studentLayers";
    const map = { ...layersRef.current[field], [pageId]: next };
    layersRef.current = { ...layersRef.current, [field]: map };
    (target === "teacher" ? setTeacherLayers : setStudentLayers)(map);
    dirtyLayers.current.add(pageId);
    markDirty();
    queue(Date.now());
  }, [queue]); // eslint-disable-line react-hooks/exhaustive-deps

  const currentLayer = (target: "student" | "teacher", pageId: string) =>
    (target === "teacher" ? layersRef.current.teacherLayers : layersRef.current.studentLayers)[pageId] ?? emptyLayer();

  const setLayer = useCallback(
    (pageId: string, next: LayerData, recordHistory = true) => {
      const target = writeTarget;
      if (!target) return;
      if (recordHistory) {
        const entry = (history.current[pageId] ??= { past: [], future: [] });
        entry.past.push(currentLayer(target, pageId));
        if (entry.past.length > HISTORY_LIMIT) entry.past.shift();
        entry.future = [];
      }
      place(target, pageId, next);
      if (recordHistory) setHistoryTick((t) => t + 1);
    },
    [writeTarget, place], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const undo = useCallback((pageId: string) => {
    const target = writeTarget;
    if (!target) return;
    const entry = history.current[pageId];
    if (!entry?.past.length) return;
    entry.future.push(currentLayer(target, pageId));
    place(target, pageId, entry.past.pop()!);
    setHistoryTick((t) => t + 1);
  }, [writeTarget, place]); // eslint-disable-line react-hooks/exhaustive-deps

  const redo = useCallback((pageId: string) => {
    const target = writeTarget;
    if (!target) return;
    const entry = history.current[pageId];
    if (!entry?.future.length) return;
    entry.past.push(currentLayer(target, pageId));
    place(target, pageId, entry.future.pop()!);
    setHistoryTick((t) => t + 1);
  }, [writeTarget, place]); // eslint-disable-line react-hooks/exhaustive-deps

  const setFieldValue = useCallback((fieldId: string, value: string) => {
    setFieldValues((prev) => ({ ...prev, [fieldId]: value }));
    dirtyValues.current.add(fieldId);
    markDirty();
    queue(Date.now());
  }, [queue]);

  const canUndo = useCallback((pageId: string) => (history.current[pageId]?.past.length ?? 0) > 0, []);
  const canRedo = useCallback((pageId: string) => (history.current[pageId]?.future.length ?? 0) > 0, []);

  return useMemo(
    () => ({
      studentLayers, teacherLayers, fieldValues,
      setLayer, setFieldValue, undo, redo, canUndo, canRedo,
      status, flush, historyTick,
    }),
    [studentLayers, teacherLayers, fieldValues, setLayer, setFieldValue, undo, redo, canUndo, canRedo, status, flush, historyTick],
  );
}
