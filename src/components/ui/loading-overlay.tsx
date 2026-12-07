"use client";

import { useEffect } from "react";
import { cn } from "@/lib/cn";
import { RingSpinner } from "./spinner";

/** Keys that still work while the screen is blocked: reload (F5, Ctrl+R) and the developer tools. */
const letThrough = (e: KeyboardEvent) => e.key === "F5" || e.key === "F12" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r");

/**
 * The loader shown while data loads: a dark card with the loading ring and "Loading" over a dimmed
 * page. Full screen (default), it takes every click and key until the data is in, so nothing can
 * be changed half-way; the visible part fades in after a moment so a quick load doesn't flash.
 * `area` covers only the nearest `relative` parent (a table being searched) and leaves the keys
 * alone, so typing in the search box goes on.
 */
export function LoadingOverlay({ label = "Loading", detail, area = false, className }: { label?: string; detail?: string; area?: boolean; className?: string }) {
  useEffect(() => {
    if (area) return;
    const block = (e: KeyboardEvent) => {
      if (letThrough(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", block, true);
    window.addEventListener("keypress", block, true);
    window.addEventListener("keyup", block, true);
    return () => {
      window.removeEventListener("keydown", block, true);
      window.removeEventListener("keypress", block, true);
      window.removeEventListener("keyup", block, true);
    };
  }, [area]);

  const card = (
    <div
      className={cn(
        "flex animate-loader-card flex-col items-center rounded-2xl bg-slate-900/90 text-white shadow-2xl ring-1 shadow-slate-950/40 ring-white/10 backdrop-blur-md",
        area ? "min-w-28 gap-2.5 px-6 py-5" : "min-w-36 gap-3.5 px-9 py-7",
      )}
    >
      <RingSpinner size={area ? 36 : 56} />
      <div className="text-center" role={area ? undefined : "status"} aria-live={area ? undefined : "polite"}>
        <p className={cn("font-medium tracking-wide", area ? "text-[13px]" : "text-[15px]")}>{label}</p>
        {detail ? <p className="mt-0.5 max-w-60 text-xs text-slate-300">{detail}</p> : null}
      </div>
    </div>
  );

  if (area) {
    return (
      <div role="status" aria-live="polite" aria-busy="true" className={cn("absolute inset-0 z-20 flex animate-loader-in cursor-wait justify-center rounded-[inherit] bg-white/55", className)}>
        <div className="sticky top-[35vh] mt-10 mb-6 h-fit">{card}</div>
      </div>
    );
  }

  return (
    <div
      // A modal while it's up: page shortcuts (nav-shortcuts.ts) stay quiet too.
      role="dialog"
      aria-modal="true"
      aria-label={label}
      aria-busy="true"
      // Takes the clicks at once; the dimming and the card fade in after a moment.
      className={cn("fixed inset-0 z-[1000] grid animate-loader-in cursor-wait place-items-center bg-slate-950/30 backdrop-blur-[2px] select-none", className)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {card}
    </div>
  );
}
