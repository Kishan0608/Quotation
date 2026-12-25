import { CheckCircle2, CircleAlert } from "lucide-react";
import { RingSpinner } from "./spinner";

/** In the page's top bar: whether what is on the screen is saved (useAutosave). */
/** `needs`: what is still missing before it can be saved ("add the customer name"). */
export function SaveState({ status, error, needs }: { status: "idle" | "waiting" | "saving" | "saved" | "failed"; error?: string | null; needs?: string | null }) {
  if (status === "idle") return null;
  return (
    <span role="status" className="inline-flex max-w-72 items-center gap-1.5 text-xs text-slate-500">
      {status === "failed" ? (
        <>
          <CircleAlert className="size-4 shrink-0 text-red-600" aria-hidden />
          <span className="text-red-700">Not saved: {error}</span>
        </>
      ) : status === "saved" ? (
        <>
          <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden /> Saved
        </>
      ) : status === "saving" ? (
        <>
          <RingSpinner size={14} label="Saving" /> Saving…
        </>
      ) : (
        <span>Not saved yet{needs ? `: ${needs}` : ""}</span>
      )}
    </span>
  );
}
