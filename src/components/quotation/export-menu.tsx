"use client";

import { ChevronDown, Download, FileSpreadsheet, FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { chinaDocument } from "@/lib/quotation/china-document";
import type { QuoteDocument } from "@/lib/quotation/types";

type Props = {
  buildDocument: () => QuoteDocument | null;
  fileBase: { quoteNo: string; customer: string; date: string };
  /** The customer's tab (the contact person, else the company): its PDF is called that in the menu. */
  customerSheet: string;
};

/**
 * Excel / PDF download. The Excel file has both price lists (the China sheet, then the
 * customer's, as on the screen); the PDF is one or the other, A4 portrait. The files have exactly
 * the sheet's columns (delete a column on the sheet to leave it out).
 */
export function ExportMenu({ buildDocument, fileBase, customerSheet }: Props) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState<"xlsx" | "pdf" | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || busy != null) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((i) => (i + 1) % 3);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => (i + 2) % 3);
        return;
      }
      if (e.key === "Home") {
        e.preventDefault();
        setActive(0);
        return;
      }
      if (e.key === "End") {
        e.preventDefault();
        setActive(2);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (active === 0) void run("xlsx");
        else if (active === 1) void run("pdf", true);
        else void run("pdf");
        return;
      }
      if (e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k === "x") {
        e.preventDefault();
        void run("xlsx");
      } else if (k === "c") {
        e.preventDefault();
        void run("pdf", true);
      } else if (k === "p") {
        e.preventDefault();
        void run("pdf");
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `run` reads fresh props while the menu is open
  }, [open, busy, active]);

  const run = async (kind: "xlsx" | "pdf", china = false) => {
    const doc = buildDocument();
    if (!doc) return;
    setBusy(kind);
    try {
      const { downloadBlob, quoteFileName } = await import("@/lib/quotation/export-columns");
      if (kind === "xlsx") {
        const { buildQuotationWorkbook } = await import("@/lib/quotation/export-excel");
        const buffer = await buildQuotationWorkbook(doc, chinaDocument(doc));
        downloadBlob(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), quoteFileName(fileBase.quoteNo, fileBase.customer, fileBase.date, "xlsx"));
      } else {
        const { buildQuotationPdf } = await import("@/lib/quotation/export-pdf");
        const blob = await buildQuotationPdf(china ? chinaDocument(doc) : doc, { orientation: "portrait" });
        downloadBlob(blob, quoteFileName(fileBase.quoteNo, fileBase.customer, fileBase.date, "pdf", china ? "CHINA" : ""));
      }
      toast.success(kind === "xlsx" ? `Excel file downloaded (China + ${customerSheet} sheets).` : `PDF downloaded (${china ? "China" : customerSheet} price).`);
      setOpen(false);
    } catch (e) {
      console.error(e);
      toast.error("Could not generate the file. Please try again.");
    } finally {
      setBusy(null);
    }
  };

  // Opens on hover (with a short grace period so the pointer can reach the menu) or on click.
  const openNow = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    if (!open) setActive(0);
    setOpen(true);
  };
  const closeSoon = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => setOpen(false), 250);
  };
  const item = (idx: number) =>
    `flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm transition-colors disabled:opacity-50 ${active === idx ? "bg-brand-50 font-medium text-brand-900 ring-1 ring-brand-200" : "hover:bg-slate-50"}`;

  return (
    <div className="relative" ref={ref} onMouseEnter={openNow} onMouseLeave={closeSoon}>
      <Button
        variant="secondary"
        onClick={() =>
          setOpen((v) => {
            if (!v) setActive(0);
            return !v;
          })
        }
        aria-expanded={open}
        aria-haspopup="menu"
        loading={busy != null}
        data-shortcut="e d"
        aria-keyshortcuts="E D"
        title="Export / Download Excel or PDF (E / D)"
      >
        <Download /> Export <ChevronDown className="opacity-70" />
      </Button>
      {open ? (
        <div role="menu" className="absolute right-0 z-50 w-64 pt-2">
          <div className="animate-scale-in rounded-xl border border-slate-200 bg-white p-2 shadow-pop">
            <p className="px-2 pt-1 pb-2 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Download as</p>
            <button type="button" role="menuitem" onMouseEnter={() => setActive(0)} onClick={() => run("xlsx")} disabled={busy != null} className={item(0)}>
              <FileSpreadsheet className="size-4 text-excel-700" /> Excel workbook (.xlsx)
            </button>
            <button type="button" role="menuitem" onMouseEnter={() => setActive(1)} onClick={() => run("pdf", true)} disabled={busy != null} className={item(1)}>
              <FileText className="size-4 text-red-600" /> PDF · China
            </button>
            <button type="button" role="menuitem" onMouseEnter={() => setActive(2)} onClick={() => run("pdf")} disabled={busy != null} className={item(2)}>
              <FileText className="size-4 text-red-600" /> <span className="min-w-0 truncate">PDF · {customerSheet}</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
