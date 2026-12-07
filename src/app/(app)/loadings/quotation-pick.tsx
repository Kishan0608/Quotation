"use client";

import { FileText, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/field";
import { fmtDate, fmtMoney } from "@/lib/format";
import { searchQuotationsForLoading, type QuotationPick } from "./actions";

/**
 * "Add from quotation": type the quotation no. (or the customer) and pick it. `compact` = the small
 * box in the sheet's ribbon, whose list floats over the page (the ribbon would cut it off).
 */
export function QuotationPicker({ onPick, disabled, compact = false }: { onPick: (q: QuotationPick) => void; disabled?: boolean; compact?: boolean }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const place = () => {
    const r = inputRef.current?.getBoundingClientRect();
    if (r) setAt({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 456)) });
  };
  const [found, setFound] = useState<QuotationPick[]>([]);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (!open) return;
    const n = ++seq.current;
    const timer = setTimeout(async () => {
      setBusy(true);
      const res = await searchQuotationsForLoading(q);
      if (n !== seq.current) return;
      setBusy(false);
      setFound(res.ok ? res.data : []);
    }, 250);
    return () => clearTimeout(timer);
  }, [q, open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    <div ref={ref} className={compact ? "relative w-full" : "relative w-full sm:w-60"}>
      <Search className={compact ? "pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-[#777]" : "pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-400"} />
      {compact ? (
        <input
          ref={inputRef}
          value={q}
          disabled={disabled}
          onChange={(e) => {
            setQ(e.target.value);
            place();
            setOpen(true);
          }}
          onFocus={() => {
            place();
            setOpen(true);
          }}
          onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
          placeholder="Add from quote"
          aria-label="Add from quotation"
          className="h-6 w-full rounded border border-[#d0d0d0] bg-white pr-2 pl-6 text-[11.5px] text-[#262626] placeholder:text-[#888] outline-none transition-colors hover:border-[#b5b5b5] focus:border-[#217346] focus:ring-1 focus:ring-[#217346]"
        />
      ) : (
        <Input
          value={q}
          disabled={disabled}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
          placeholder="Add from quotation"
          className="h-8 pl-8 text-xs"
          aria-label="Add from quotation"
        />
      )}
      {open ? (
        <div
          className={compact ? "fixed z-50 max-h-80 w-[28rem] overflow-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg" : "absolute z-30 mt-1 max-h-80 w-full overflow-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg sm:w-[28rem]"}
          style={compact && at ? { top: at.top, left: at.left } : undefined}
        >
          {busy && !found.length ? <p className="px-3 py-2 text-xs text-slate-500">Searching…</p> : null}
          {!busy && !found.length ? <p className="px-3 py-2 text-xs text-slate-500">No quotation found.</p> : null}
          {found.map((x) => (
            <button
              key={x.id}
              type="button"
              onClick={() => {
                setOpen(false);
                setQ("");
                onPick(x);
              }}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50"
            >
              <FileText className="size-4 shrink-0 text-slate-400" />
              <span className="font-semibold text-brand-700">{x.quote_no}</span>
              <span className="min-w-0 flex-1 truncate text-slate-700">{x.customer_name}</span>
              <span className="shrink-0 text-xs text-slate-500">
                {fmtDate(x.quote_date)} · {x.currency} {fmtMoney(x.grand_total)}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
