import { useEffect, useId, useState, type ReactNode } from "react";
import { Button, ConfirmModal, Input, Label, Modal } from "./ui";

/**
 * `confirm()`, in the app's own clothes.
 *
 * The browser's confirm box says "notesanity.com says", can't be styled, can't
 * mark a destructive choice as one, and blocks the page. This asks the same
 * question in the app's dialog and answers with a promise, so a call site reads
 * the way it did: `if (await confirmDialog({...})) doIt()`.
 */
export interface ConfirmOptions {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "default" | "danger";
}

type Pending = ConfirmOptions & { resolve: (ok: boolean) => void };
let show: ((p: Pending) => void) | null = null;

export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    // No host mounted (a test render, say): fall back rather than hang.
    if (!show) { resolve(window.confirm(typeof options.body === "string" ? `${options.title}\n\n${options.body}` : options.title)); return; }
    show({ ...options, resolve });
  });
}

/**
 * `prompt()`, in the app's own clothes.
 *
 * Same reasons as above, plus one of its own: the browser's prompt box can't
 * suggest what's already there (the groups a notebook already has, say) or
 * change its button as the answer changes. Resolves with the trimmed text, or
 * `null` when the teacher backs out. An empty answer is an answer, not a
 * cancel: call sites decide what blank means.
 */
export interface PromptOptions {
  title: string;
  label: string;
  body?: ReactNode;
  defaultValue?: string;
  placeholder?: string;
  /** Offered as the teacher types; they can still type anything. */
  suggestions?: string[];
  /** The button's label for what's typed so far. */
  confirmLabel: string | ((value: string) => string);
  cancelLabel?: string;
  maxLength?: number;
  /** Whether a blank answer can be submitted. Off by default. */
  allowEmpty?: boolean;
}

type PendingPrompt = PromptOptions & { resolve: (value: string | null) => void };
let showPrompt: ((p: PendingPrompt) => void) | null = null;

export function promptDialog(options: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => {
    if (!showPrompt) { resolve(window.prompt(options.label, options.defaultValue ?? "")?.trim() ?? null); return; }
    showPrompt({ ...options, resolve });
  });
}

function PromptModal({ prompt, onDone }: { prompt: PendingPrompt; onDone: (value: string | null) => void }) {
  const [value, setValue] = useState(prompt.defaultValue ?? "");
  const inputId = useId();
  const listId = useId();
  const cancel = () => onDone(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onDone(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDone]);
  const label = typeof prompt.confirmLabel === "function" ? prompt.confirmLabel(value.trim()) : prompt.confirmLabel;
  const canSubmit = !!value.trim() || !!prompt.allowEmpty;
  const suggestions = (prompt.suggestions ?? []).filter((s) => s && s !== value);
  return (
    <Modal onClose={cancel} title={prompt.title}>
      <form onSubmit={(e) => { e.preventDefault(); if (canSubmit) onDone(value.trim()); }}>
        {prompt.body && <div className="mb-4 text-[16px] leading-relaxed text-pine/80">{prompt.body}</div>}
        <Label htmlFor={inputId} className="mb-1.5">{prompt.label}</Label>
        <Input
          id={inputId}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={prompt.placeholder}
          maxLength={prompt.maxLength}
          list={suggestions.length ? listId : undefined}
          autoComplete="off"
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
        />
        {suggestions.length > 0 && (
          <datalist id={listId}>{suggestions.map((s) => <option key={s} value={s} />)}</datalist>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={cancel}>{prompt.cancelLabel ?? "Cancel"}</Button>
          <Button type="submit" variant="primary" disabled={!canSubmit}>{label}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Mounted once, beside the context menu host. */
export function ConfirmHost() {
  const [pending, setPending] = useState<Pending | null>(null);
  const [pendingPrompt, setPendingPrompt] = useState<PendingPrompt | null>(null);
  useEffect(() => {
    show = (p) => setPending((prev) => { prev?.resolve(false); return p; });
    showPrompt = (p) => setPendingPrompt((prev) => { prev?.resolve(null); return p; });
    return () => { show = null; showPrompt = null; };
  }, []);
  if (pendingPrompt) {
    return <PromptModal prompt={pendingPrompt} onDone={(v) => { pendingPrompt.resolve(v); setPendingPrompt(null); }} />;
  }
  if (!pending) return null;
  const finish = (ok: boolean) => { pending.resolve(ok); setPending(null); };
  return (
    <ConfirmModal
      title={pending.title}
      body={pending.body}
      confirmLabel={pending.confirmLabel}
      cancelLabel={pending.cancelLabel}
      tone={pending.tone}
      onConfirm={() => finish(true)}
      onClose={() => finish(false)}
    />
  );
}
