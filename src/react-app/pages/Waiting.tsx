/**
 * Everything a child under 13 has until a parent says yes: typing the parent's
 * address, and trying their class notebooks. Nothing they do here is saved,
 * and the page says so. See `lib/parents.ts` in the worker.
 */

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MailCheck, PenLine } from "lucide-react";
import { Link, Navigate, Route, Routes, useParams } from "react-router-dom";
import InkToolbar from "../components/InkToolbar";
import NotebookSurface, { type LayerMap, type ZoomMode } from "../components/NotebookSurface";
import type { FieldValue, ToolState } from "../components/PageCanvas";
import { ErrorNote, Logo, Spinner } from "../components/Shell";
import { Button, ButtonLink, Card, Input, Label } from "../components/ui";
import { api, type FieldRec, type PageRec } from "../lib/api";
import { parseLayer, type LayerData } from "../lib/ink";
import { signOutHref, useSession } from "../lib/session";

interface WaitingData {
  /** Nobody can ask a parent for now. */
  held: boolean;
  parent: string | null; asksLeft: number; deleteOn: string;
  classes: { name: string; teacher: string }[];
  notebooks: { id: string; title: string; color: string; className: string; pages: number }[];
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric" });

export default function Waiting() {
  return (
    <Routes>
      <Route path="/try/:notebookId" element={<Try />} />
      <Route path="/" element={<Home />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function Home() {
  const qc = useQueryClient();
  const { user } = useSession();
  // The parent answers on another device, so look now and then.
  const q = useQuery({ queryKey: ["waiting"], queryFn: () => api.get<WaitingData>("/api/waiting"), refetchInterval: 20_000, retry: false });
  // Any refusal may mean a parent has answered: this isn't their page any more.
  useEffect(() => { if (q.error) void qc.invalidateQueries({ queryKey: ["me"] }); }, [q.error, qc]);
  const data = q.data;
  return (
    <main className="mx-auto flex min-h-dvh max-w-[720px] flex-col gap-7 px-4 py-6">
      <header className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 font-display text-[22px] font-bold text-pine"><Logo size={32} />Notesanity</span>
        <span className="flex min-w-0 items-center gap-3">
          <span className="hidden truncate text-[16px] font-bold text-pine/70 sm:block">{user?.name}</span>
          <a href={signOutHref} className="inline-flex min-h-[44px] shrink-0 items-center font-bold text-pine underline underline-offset-2">Sign out</a>
        </span>
      </header>
      {!data ? q.error ? <ErrorNote error={q.error as Error} /> : <Spinner /> : (
        <>
          {data.held ? <Held data={data} /> : <AskParent data={data} />}
          <section aria-labelledby="try" className="flex flex-col gap-3">
            <h1 id="try" className="text-[24px] text-pine">Try your notebooks</h1>
            <p className="text-[17px] text-pine/80">You can open them and write on them now. We don't save any of it, and your teacher can't see it.{!data.held && " When a parent says yes, you do it again so that it counts."}</p>
            {data.notebooks.length > 0 ? (
              <ul className="flex flex-col gap-3">
                {data.notebooks.map((n) => (
                  <li key={n.id}>
                    <Card accent={n.color || "#20302C"}>
                      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 p-4">
                        <div className="min-w-[180px] flex-1 [overflow-wrap:anywhere]">
                          <h2 className="font-display text-[19px] text-pine">{n.title}</h2>
                          <p className="text-[16px] text-pine/70">{n.className} · {n.pages} page{n.pages === 1 ? "" : "s"}</p>
                        </div>
                        <ButtonLink to={`/try/${n.id}`} aria-label={`Try ${n.title}`}><PenLine aria-hidden className="h-4 w-4" strokeWidth={2.5} />Try it</ButtonLink>
                      </div>
                    </Card>
                  </li>
                ))}
              </ul>
            ) : <p className="rounded-[16px] border-2 border-dashed border-pine/25 bg-white/60 px-4 py-4 text-[17px] text-pine/80">{data.classes.length ? "Your teacher hasn't handed anything out yet." : "Type your class code to see your notebooks."}</p>}
          </section>
          <Classes classes={data.classes} held={data.held} />
        </>
      )}
    </main>
  );
}

/** In place of asking a parent, while everyone under 13 is on hold (`hold` in the worker's `lib/parents.ts`). */
function Held({ data }: { data: WaitingData }) {
  return (
    <Card pressable className="p-6" data-testid="held">
      <h2 className="text-[24px] text-pine">You can try notebooks for now</h2>
      <p className="mt-2 text-[17px]">Notesanity isn't saving work for students under 13 yet. Ask your teacher how to do your work another way.</p>
      <p className="mt-2 text-[16px] text-pine/75">If that hasn't changed by {day(data.deleteOn)}, we delete your account. You can sign in again after that.</p>
    </Card>
  );
}

function AskParent({ data }: { data: WaitingData }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [again, setAgain] = useState(false);
  const ask = useMutation({
    mutationFn: () => api.post<{ devLink?: string }>("/api/waiting/ask", { email }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ["waiting"] }); setAgain(false); setEmail(""); },
  });
  return (
    <Card pressable className="p-6" data-testid="ask-parent">
      {data.parent && !again ? (
        <>
          <h2 className="flex items-center gap-3 text-[24px] text-pine"><MailCheck aria-hidden className="h-7 w-7 shrink-0" strokeWidth={2.4} />Waiting for your parent</h2>
          <p className="mt-2 text-[17px] [overflow-wrap:anywhere]">We sent an email to <b>{data.parent}</b>. When they press the button in it, your work starts to count.</p>
          <p className="mt-2 text-[16px] text-pine/75">Nothing there? Ask them to look in their spam folder. If nobody answers by {day(data.deleteOn)}, we delete your account and their email.</p>
          {ask.data?.devLink && <a href={ask.data.devLink} data-testid="dev-link" className="mt-2 inline-flex min-h-[44px] items-center font-bold underline">Local testing: open the parent's link</a>}
          {data.asksLeft > 0 && <Button className="mt-4" onClick={() => { setAgain(true); setEmail(data.parent!); }}>Send again or change it</Button>}
        </>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); ask.mutate(); }}>
          <h2 className="text-[24px] text-pine">Ask a parent to say yes</h2>
          <p className="mt-2 text-[17px] text-pine/80">Before we can save your work, a parent or guardian has to agree. Type their email and we'll send them a message with one button to press.</p>
          <div className="mt-4">
            <Label htmlFor="parent-email">Parent's or guardian's email</Label>
            <Input id="parent-email" type="email" required maxLength={254} autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} className="mt-1.5" />
          </div>
          {ask.error && <div className="mt-4"><ErrorNote error={ask.error as Error} /></div>}
          <div className="mt-4 flex flex-wrap gap-3">
            <Button type="submit" variant="primary" disabled={ask.isPending}>{ask.isPending ? "Sending…" : "Send it"}</Button>
            {again && <Button type="button" onClick={() => setAgain(false)}>Cancel</Button>}
          </div>
          <p className="mt-3 text-[16px] text-pine/70">We use it only to ask, and to tell them how to change their mind.</p>
        </form>
      )}
    </Card>
  );
}

function Classes({ classes, held }: Pick<WaitingData, "classes" | "held">) {
  const qc = useQueryClient();
  const [code, setCode] = useState("");
  const join = useMutation({
    mutationFn: () => api.post("/api/waiting/join", { code }),
    onSuccess: () => { setCode(""); return qc.invalidateQueries({ queryKey: ["waiting"] }); },
  });
  return (
    <section aria-labelledby="your-classes" className="flex flex-col gap-3 pb-8">
      <h2 id="your-classes" className="text-[22px] text-pine">Your classes</h2>
      {classes.length > 0 && (
        <ul className="flex flex-col gap-1 text-[17px]">{classes.map((c, i) => <li key={i} className="[overflow-wrap:anywhere]"><b>{c.name}</b> with {c.teacher}.{!held && " Your work there starts to count when a parent says yes."}</li>)}</ul>
      )}
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); join.mutate(); }}>
        <div className="min-w-[180px] flex-1 sm:max-w-[260px]">
          <Label htmlFor="class-code">Class code</Label>
          <Input id="class-code" required value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={12} placeholder="From your teacher"
            autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} className="mt-1.5 font-display tracking-[0.08em]" />
        </div>
        <Button type="submit" disabled={join.isPending}>Add the class</Button>
      </form>
      {join.error && <ErrorNote error={join.error as Error} />}
    </section>
  );
}

/** A class notebook on the same surface a student writes on, held in this tab and nowhere else. */
function Try() {
  const { notebookId = "" } = useParams();
  const q = useQuery({
    queryKey: ["waiting-notebook", notebookId],
    queryFn: () => api.get<{ notebook: { title: string }; pages: PageRec[]; fields: FieldRec[]; masterAnnotations: { pageId: string; data: string }[] }>(`/api/waiting/notebooks/${encodeURIComponent(notebookId)}`),
    retry: false,
  });
  const [layers, setLayers] = useState<LayerMap>({});
  const [values, setValues] = useState<Record<string, FieldValue>>({});
  const [tool, setTool] = useState<ToolState>({ kind: "pen", color: "#202124", width: 2.5, stamp: "⭐", fontSize: 14, erase: "quick" });
  const [finger, setFinger] = useState(false);
  const [zoom, setZoom] = useState<ZoomMode>("page");
  const masters = useMemo(() => Object.fromEntries((q.data?.masterAnnotations ?? []).map((a) => [a.pageId, parseLayer(a.data)])), [q.data]);
  if (!q.data) return q.error ? <main className="mx-auto flex max-w-lg flex-col gap-5 p-6 pt-16"><ErrorNote error={q.error as Error} /><ButtonLink to="/" className="self-start">Your notebooks</ButtonLink></main> : <Spinner label="Opening your notebook…" />;
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-oat">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b-2 border-[#8a6a1f] bg-[#fdf1cf] px-4 py-2 text-[16px] text-[#5c4713]" data-testid="trying">
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><b>{q.data.notebook.title}</b>. Just trying: nothing you do here is saved.</span>
        <Link to="/" className="inline-flex min-h-[44px] items-center font-bold underline underline-offset-2">Back</Link>
      </div>
      <div className="overflow-x-auto">
        <InkToolbar tool={tool} onToolChange={setTool} fingerDraw={finger} onFingerDrawChange={setFinger} zoom={zoom} onZoomChange={setZoom} />
      </div>
      <div className="min-h-0 flex-1">
        <NotebookSurface
          notebookId={notebookId} pages={q.data.pages} fields={q.data.fields}
          studentLayers={layers} teacherLayers={{}} masterLayers={masters} fieldValues={values}
          writeTarget="student" tool={tool} fingerDraw={finger} zoom={zoom} onZoomChange={setZoom} fieldsEditable preview
          onLayerChange={(id: string, layer: LayerData) => setLayers((m) => ({ ...m, [id]: layer }))}
          onFieldChange={(id: string, value: string) => setValues((m) => ({ ...m, [id]: value }))}
        />
      </div>
    </div>
  );
}
