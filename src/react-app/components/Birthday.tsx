/**
 * When were you born? A student with no school behind them answers it once,
 * before anything else. It never says why it's asked, what age counts or that
 * a different answer would help, because a hint is an invitation to make one
 * up. See `lib/parents.ts` in the worker.
 */

import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { signOutHref } from "../lib/session";
import { ErrorNote, Logo } from "./Shell";
import { Button, Card, Input, Label, Select } from "./ui";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** One card on an empty page: this question, and the page a parent's email opens. */
export const LoneCard = ({ children, foot }: { children: ReactNode; foot?: ReactNode }) => (
  <main className="mx-auto flex min-h-dvh max-w-[520px] flex-col justify-center px-4 py-10">
    <div className="mb-5 flex items-center gap-2.5 font-display text-[26px] font-bold text-pine"><Logo size={36} />Notesanity</div>
    <Card pressable className="p-6">{children}</Card>
    {foot && <div className="mt-4">{foot}</div>}
  </main>
);

export default function Birthday() {
  const qc = useQueryClient();
  const [month, setMonth] = useState("");
  const [year, setYear] = useState("");
  // Shown back once: a slip here would send a student who's old enough to look for a parent.
  const [checking, setChecking] = useState(false);
  const send = useMutation({
    mutationFn: () => api.post<{ ok: boolean }>("/api/auth/age", { month: Number(month), year: Number(year) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
    onError: () => setChecking(false),
  });
  return (
    <LoneCard foot={<a href={signOutHref} className="inline-flex min-h-[44px] items-center font-bold text-pine underline underline-offset-2">Use a different account</a>}>
      {checking ? (
        <div data-testid="birthday-check">
          <h1 className="text-[24px] leading-tight text-pine">You were born in {MONTHS[Number(month) - 1]} {year}. Is that right?</h1>
          <div className="mt-5 flex flex-col gap-3">
            <Button variant="primary" disabled={send.isPending} onClick={() => send.mutate()}>{send.isPending ? "One moment…" : "Yes, that's right"}</Button>
            <Button disabled={send.isPending} onClick={() => setChecking(false)}>Change it</Button>
          </div>
        </div>
      ) : (
        <form data-testid="birthday" onSubmit={(e) => { e.preventDefault(); setChecking(true); }}>
          <h1 className="text-[24px] leading-tight text-pine">When were you born?</h1>
          <div className="mt-4 grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3">
            <div>
              <Label htmlFor="born-month">Month</Label>
              <Select id="born-month" required className="mt-1.5" value={month} onChange={(e) => setMonth(e.target.value)}>
                <option value="">Choose</option>
                {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
              </Select>
            </div>
            <div>
              <Label htmlFor="born-year">Year</Label>
              <Input id="born-year" required inputMode="numeric" pattern="[0-9]{4}" title="Four numbers" maxLength={4} autoComplete="off" className="mt-1.5" value={year} onChange={(e) => setYear(e.target.value.replace(/\D/g, ""))} />
            </div>
          </div>
          {send.error && <div className="mt-4"><ErrorNote error={send.error as Error} /></div>}
          <Button type="submit" variant="primary" className="mt-5 w-full">Next</Button>
          <p className="mt-3 text-[16px] text-pine/70">We don't save the date.</p>
        </form>
      )}
    </LoneCard>
  );
}
