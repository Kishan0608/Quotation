"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Result = { ok: true } | { ok: false; error: string };
type Options<R extends Result> = {
  /** Changes made by the user so far: a new number is something to save. */
  edits: number;
  /** There is enough to save (a customer, an item ...); until then it waits, with nothing shown as wrong. */
  ready: boolean;
  /** Something else is going on (a file being read, a dialog): wait for it. */
  hold?: boolean;
  /** Saves what is on the screen now. */
  send: () => Promise<R>;
  /** After an automatic save. */
  onSaved?: (res: Extract<R, { ok: true }>) => void;
};

const DELAY_MS = 2000;
/** No connection: tried again this often until it is saved. */
const RETRY_MS = 8000;

/**
 * Saves by itself (the user, 2026-12-25): 2 seconds after the last change, and at once when the page
 * is left. One save at a time; a change made meanwhile is saved after it. A save the server refuses
 * (the number is taken) shows its reason and is tried again with the next change; without a connection it tries again by itself.
 */
export function useAutosave<R extends Result>(opts: Options<R>) {
  const { edits, ready, hold = false } = opts;
  const [saved, setSaved] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<{ edits: number; error: string; offline: boolean } | null>(null);
  const latest = useRef(opts);
  const done = useRef(0);
  const refused = useRef(-1);
  const inflight = useRef<Promise<unknown> | null>(null);
  const stopped = useRef(false);
  useEffect(() => {
    latest.current = opts;
  });

  /** Saves now (the Save button too); null when there was a problem sending it. */
  const run = useCallback(async (): Promise<R | null> => {
    while (inflight.current) await inflight.current;
    const { edits: n, send } = latest.current;
    setSaving(true);
    const sent = send().catch(() => null);
    inflight.current = sent;
    const res = await sent;
    inflight.current = null;
    setSaving(false);
    if (res?.ok) {
      done.current = n;
      refused.current = -1;
      setSaved(n);
      setFailed(null);
    } else {
      if (res) refused.current = n;
      setFailed({ edits: n, error: res ? res.error : "No connection to the server. It tries again by itself.", offline: !res });
    }
    return res;
  }, []);

  const waiting = edits !== saved;
  const refusedNow = failed?.edits === edits;
  const retry = refusedNow && failed?.offline === true;
  useEffect(() => {
    if (!waiting || !ready || hold || saving || (refusedNow && !retry) || stopped.current) return;
    const timer = setTimeout(() => {
      void run().then((res) => {
        if (res?.ok) latest.current.onSaved?.(res as Extract<R, { ok: true }>);
      });
    }, retry ? RETRY_MS : DELAY_MS);
    return () => clearTimeout(timer);
  }, [edits, waiting, ready, hold, saving, refusedNow, retry, run]);

  // Leaving the page: what is not saved yet goes now.
  useEffect(
    () => () => {
      const left = () => !stopped.current && latest.current.ready && latest.current.edits !== done.current && latest.current.edits !== refused.current;
      if (left())
        void (inflight.current ?? Promise.resolve()).then(() => {
          if (left()) return latest.current.send().catch(() => undefined);
        });
    },
    [],
  );
  useEffect(() => {
    if (!waiting) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [waiting]);

  return {
    run,
    waiting,
    /** No more saves (it was deleted). */
    stop: useCallback(() => {
      stopped.current = true;
    }, []),
    status: saving ? ("saving" as const) : refusedNow && failed ? ("failed" as const) : waiting ? ("waiting" as const) : edits > 0 ? ("saved" as const) : ("idle" as const),
    error: refusedNow ? (failed?.error ?? null) : null,
  };
}
