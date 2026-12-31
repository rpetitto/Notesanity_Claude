/**
 * Where the button in a parent's email leads. Pressing it there is the yes, so this page gives it without asking again,
 * and then says how to take it back. The token is in the address's fragment and goes by POST. A mail scanner that opens the
 * page itself gets a button to press instead: it says it's automated, or nobody is looking at the page.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { LoneCard } from "../components/Birthday";
import { ErrorNote, Spinner } from "../components/Shell";
import { Button } from "../components/ui";
import { api } from "../lib/api";

type Answer = "look" | "yes" | "no" | "grown";
interface Child { name: string; okAt: string | null; answerBy?: string; held?: boolean }

const someoneIsHere = () => !navigator.webdriver && document.visibilityState === "visible";
const link = "font-bold underline underline-offset-2";

export default function Parent() {
  // "#token" from the yes button, "#no.token" from the no, "#see.token" from the email a day later.
  const [, why, token] = /^#(?:(no|see)\.)?(.*)$/.exec(window.location.hash) ?? ["", "", ""];
  const [child, setChild] = useState<Child | null>(null);
  const [done, setDone] = useState<Answer | null>(null);
  const [asking, setAsking] = useState<"no" | "grown" | null>(why === "no" ? "no" : null);
  const send = useMutation({
    mutationFn: (answer: Answer) => api.post<Child>("/api/parent", { token, answer }),
    onSuccess: (r, answer) => { setChild((old) => ({ ...old, ...r })); if (answer !== "look") { setDone(answer); setAsking(null); } },
  });
  const { mutateAsync } = send;
  const once = useRef(false);
  const open = useCallback(async () => {
    const found = await mutateAsync("look");
    if (!found.okAt && !found.held && !why && someoneIsHere()) await mutateAsync("yes");
  }, [mutateAsync, why]);
  useEffect(() => { if (!once.current) { once.current = true; void open().catch(() => {}); } }, [open]);

  const busy = send.isPending;
  const first = child?.name.split(" ")[0] ?? "";
  const help = <p className="mt-5 text-pine/70">Read our <a href="/privacy#coppa" className={link}>privacy notice</a>, or <a href="/contact" className={link}>write to us</a> to ask for a copy of what we have.</p>;
  const problem = send.error && <div className="mt-4"><ErrorNote error={send.error as Error} /></div>;

  if (!child) return send.error ? <Page title="We couldn't open this">{problem}{help}</Page> : <Spinner label="One moment…" />;
  if (done === "no") return <Page title="It's deleted"><p className="mt-2" data-testid="parent-done">We deleted {first}'s account, everything in it and your email address. Their teacher sees that a student couldn't join, not who.</p></Page>;
  if (done === "grown") return <Page title="Thank you"><p className="mt-2" data-testid="parent-done">{first} now has the same account as any student 13 or older. We deleted your email address.</p></Page>;
  if (asking) {
    return (
      <Page title={asking === "no" ? `Delete what we have about ${first}?` : `Is ${first} 13 or older?`}>
        <p className="mt-2">{asking === "grown" ? "Then the limits for younger students are switched off, and we don't need your permission or your email address any more."
          : child.okAt ? "This takes your permission back. We delete the account with all the work and grades in it, and your email address. It can't be undone." : "We delete the account and your email address. It can't be undone."}</p>
        {problem}
        <div className="mt-5 flex flex-col gap-3">
          <Button variant={asking === "no" ? "danger" : "primary"} disabled={busy} onClick={() => send.mutate(asking)}>{asking === "no" ? "Yes, delete it" : `Yes, ${first} is 13 or older`}</Button>
          <Button disabled={busy} onClick={() => setAsking(null)}>Go back</Button>
        </div>
      </Page>
    );
  }
  if (!child.okAt && child.held) {
    return (
      <Page title="We can't take your yes yet">
        <p className="mt-2" data-testid="parent-held">We aren't opening accounts for students under 13 right now. {first} can still try the notebooks, and we don't save anything they do.</p>
        <p className="mt-2 text-pine/75">If you don't come back to say yes by {new Date(child.answerBy!).toLocaleDateString("en-US", { dateStyle: "long" })}, we delete the account and your email address.</p>
        {problem}
        <div className="mt-5 flex flex-col gap-3">
          <Button disabled={busy} onClick={() => setAsking("no")}>Delete what you have now</Button>
          <Button variant="ghost" disabled={busy} onClick={() => setAsking("grown")}>{first} is 13 or older</Button>
        </div>
        {help}
      </Page>
    );
  }
  if (!child.okAt) {
    return (
      <Page title={`May ${child.name} use Notesanity?`}>
        <p className="mt-2">If you say yes, we save {first}'s work so that their teacher can see and grade it. The email we sent you says what we keep. Only a parent or guardian can answer.</p>
        {problem}
        <div className="mt-5 flex flex-col gap-3">
          <Button variant="primary" disabled={busy} onClick={() => send.mutate("yes")}>{busy ? "One moment…" : `Yes, ${first} may use it`}</Button>
          <Button disabled={busy} onClick={() => setAsking("no")}>No, delete what you have</Button>
          <Button variant="ghost" disabled={busy} onClick={() => setAsking("grown")}>{first} is 13 or older</Button>
        </div>
        {help}
      </Page>
    );
  }
  return (
    <Page title={done === "yes" ? "Thank you. That's all we need" : `${first} has your permission`}>
      <p className="mt-2" data-testid="parent-done">
        {done === "yes" ? `${first}'s work is saved from now on, and their teacher can see it. We'll email you once more tomorrow, with a way to change your mind.`
          : `You said yes on ${new Date(child.okAt).toLocaleDateString("en-US", { dateStyle: "long" })}. ${first}'s teacher can see their work.`}
      </p>
      <div className="mt-5 flex flex-col gap-3">
        <Button disabled={busy} onClick={() => setAsking("no")}>Take it back and delete the account</Button>
        <Button variant="ghost" disabled={busy} onClick={() => setAsking("grown")}>{first} is 13 or older</Button>
      </div>
      {help}
    </Page>
  );
}

const Page = ({ title, children }: { title: string; children: ReactNode }) => <LoneCard><h1 className="text-[26px] leading-tight text-pine [overflow-wrap:anywhere]">{title}</h1>{children}</LoneCard>;
