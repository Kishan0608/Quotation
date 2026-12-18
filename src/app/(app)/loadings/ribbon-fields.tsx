"use client";

import { Check, ChevronDown, RefreshCw, Ship, UserRound } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import type { CustomerPick } from "@/lib/customers/schema";
import { shortCompanyName, type ShippingCompanyPick } from "@/lib/shipping/schema";

const BOX = "h-6 rounded border border-[#d0d0d0] bg-white px-2 text-[11.5px] text-[#262626] placeholder:text-[#888] outline-none transition-colors hover:border-[#b5b5b5] focus:border-[#217346] focus:ring-1 focus:ring-[#217346]";

/** A small labelled box in the ribbon: typed freely, kept on Enter or when left; Esc puts it back. */
function RibbonText({ label, value, onCommit, width, placeholder, wrap }: { label: string; value: string; onCommit: (v: string) => void; width: string; placeholder?: string; wrap?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft == null) return;
    setDraft(null);
    if (draft.trim() !== value.trim()) onCommit(draft.trim());
  };
  return (
    <label className={cn("flex flex-col gap-1 text-[10.5px] leading-none font-medium text-[#616161]", wrap)}>
      {label}
      <input
        value={draft ?? value}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            commit();
            (e.target as HTMLInputElement).blur();
          } else if (e.key === "Escape") setDraft(null);
        }}
        className={`${BOX} ${width}`}
        aria-label={label}
      />
    </label>
  );
}

/** A consignee of earlier loadings; `party` = the newest party shipping to it, `parties` = all of them. */
/**
 * A rate box in the ribbon, on one line (the two rates sit one under the other): its name, the rate
 * (typed, kept on Enter / when left) and a button for today's live rate. `check`: a box before the
 * name (RMB -> INR: Sheet2 is there while it is ticked).
 */
function RibbonRate({
  label,
  hint,
  value,
  onCommit,
  onLive,
  busy,
  placeholder,
  check,
}: {
  label: string;
  hint: string;
  value: number | null;
  onCommit: (rate: number) => void;
  onLive: () => void;
  busy?: boolean;
  placeholder: string;
  check?: { on: boolean; onChange: (on: boolean) => void; title: string; disabled?: boolean };
}) {
  return (
    <div className="flex items-center gap-1.5 text-[10.5px] leading-none font-medium text-[#616161]">
      {check ? (
        <label title={check.title} className="flex w-[76px] shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap">
          <input
            type="checkbox"
            checked={check.on}
            disabled={check.disabled}
            onChange={(e) => check.onChange(e.target.checked)}
            className="size-3 shrink-0 cursor-pointer accent-[#217346] disabled:cursor-wait"
          />
          {label}
        </label>
      ) : (
        <span title={hint} className="w-[76px] shrink-0 whitespace-nowrap">
          {label}
        </span>
      )}
      <span className="flex items-center gap-1">
        <RibbonText key={`${label}:${value ?? ""}`} label="" value={value == null ? "" : String(value)} onCommit={(v) => onCommit(Number(v.replace(/,/g, "")))} width="w-16" placeholder={placeholder} />
        <button
          type="button"
          onClick={onLive}
          disabled={busy}
          title={`Today's live ${label.replace(/\s*\(.*\)$/, "")} rate`}
          aria-label={`Today's live ${label.replace(/\s*\(.*\)$/, "")} rate`}
          className="grid size-6 place-items-center rounded border border-[#d0d0d0] bg-white text-[#444] transition-colors hover:border-[#217346] hover:text-[#217346] disabled:opacity-50"
        >
          <RefreshCw className={cn("size-3.5", busy && "animate-spin")} />
        </button>
      </span>
    </div>
  );
}

export type ConsigneeOption = { name: string; party: string; parties?: string[]; customerName?: string; consignee?: string };

/**
 * Consignee ribbon field: opens a selectable list of customers from the `customers` table and
 * earlier loadings on focus/click/typing, and also works as plain free text if none is picked.
 */
function ConsigneeCombo({
  value,
  consignees,
  onCommit,
}: {
  value: string;
  consignees: ConsigneeOption[];
  onCommit: (text: string, picked?: CustomerPick, partyHint?: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<CustomerPick[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(-1);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  const shown = draft ?? value;
  const q = shown.trim();

  const place = () => {
    const r = inputRef.current?.getBoundingClientRect();
    if (r) setAt({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 368)) });
  };

  useEffect(() => {
    if (!open) return;
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    const n = ++seq.current;
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/customers/search?${new URLSearchParams({ q, limit: "20" })}`, { cache: "no-store" });
        const json = (await res.json().catch(() => ({}))) as { items?: CustomerPick[] };
        if (n === seq.current && res.ok) setFound(json.items ?? []);
      } catch {
        // offline or table unavailable: falls back to plain text + local consignees
      } finally {
        if (n === seq.current) setLoading(false);
      }
    }, q ? 150 : 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [q, open]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  // Combine customers table matches with earlier loading parties/consignees (searchable by name, customer, or party).
  const seen = new Set(found.map((c) => c.name.trim().toUpperCase()));
  const ql = q.toLowerCase();
  const extraConsignees: (CustomerPick & { _party?: string })[] = consignees
    .filter((c) => {
      if (seen.has(c.name.trim().toUpperCase())) return false;
      if (!ql) return true;
      return (
        c.name.toLowerCase().includes(ql) ||
        (c.parties ?? [c.party]).some((p) => p.toLowerCase().includes(ql)) ||
        (c.customerName ?? "").toLowerCase().includes(ql)
      );
    })
    .slice(0, 12)
    .map((c) => ({
      id: `party:${c.party}:${c.name}`,
      name: c.name,
      contact_person: (c.parties ?? [c.party]).length > 1 ? `Parties: ${(c.parties ?? []).join(", ")}` : c.party ? `Party: ${c.party}` : null,
      phone: null,
      email: null,
      address: c.consignee && c.consignee !== c.name ? c.consignee.split(/\r?\n/).slice(1).join("\n") : null,
      _party: c.party,
    }));
  const suggestions: (CustomerPick & { _party?: string })[] = [...found, ...extraConsignees];
  const showList = open && (suggestions.length > 0 || loading);

  const commitText = () => {
    setOpen(false);
    setActive(-1);
    if (draft == null) return;
    const next = draft.trim();
    setDraft(null);
    if (next !== value.trim()) onCommit(next);
  };

  const pickItem = (c: CustomerPick & { _party?: string }) => {
    setOpen(false);
    setActive(-1);
    setDraft(null);
    onCommit(c.name, c.id.startsWith("party:") ? undefined : c, c._party);
    inputRef.current?.blur();
  };

  return (
    <div ref={wrap} className="relative flex max-w-[13rem] min-w-[6.5rem] flex-[1.5_1_13rem] flex-col gap-1 text-[10.5px] leading-none font-medium text-[#616161]">
      <span>Consignee</span>
      <div className="relative">
        <input
          ref={inputRef}
          value={shown}
          placeholder="Select or type consignee"
          autoComplete="off"
          role="combobox"
          aria-label="Consignee"
          aria-expanded={showList}
          aria-autocomplete="list"
          onFocus={() => {
            place();
            setOpen(true);
          }}
          onChange={(e) => {
            setDraft(e.target.value);
            place();
            setOpen(true);
            setActive(-1);
          }}
          onBlur={commitText}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (showList && e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, suggestions.length - 1));
            } else if (showList && e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, -1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (showList && active >= 0 && suggestions[active]) pickItem(suggestions[active]);
              else {
                commitText();
                inputRef.current?.blur();
              }
            } else if (e.key === "Escape") {
              setOpen(false);
              setActive(-1);
              setDraft(null);
            }
          }}
          className={`${BOX} w-full pr-6`}
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label="Toggle consignee list"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (open) {
              setOpen(false);
            } else {
              place();
              setOpen(true);
              inputRef.current?.focus();
            }
          }}
          className="absolute inset-y-0 right-0 flex w-6 items-center justify-center text-[#666] hover:text-[#111]"
        >
          <ChevronDown className="size-3.5" />
        </button>
      </div>
      {showList && at ? (
        <div
          role="listbox"
          // Prevents clicking items or scrolling inside the list from blurring the input before onClick fires.
          onMouseDown={(e) => e.preventDefault()}
          className="fixed z-50 max-h-64 w-88 overflow-auto rounded-lg border border-slate-200 bg-white py-1 text-left shadow-lg"
          style={{ top: at.top, left: at.left }}
        >
          {loading && !suggestions.length ? (
            <p className="px-3 py-2 text-xs text-slate-500">Searching…</p>
          ) : null}
          {suggestions.map((c, i) => (
            <button
              key={c.id}
              type="button"
              role="option"
              aria-selected={i === active}
              ref={i === active ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
              onClick={() => pickItem(c)}
              onMouseEnter={() => setActive(i)}
              className={cn("flex w-full items-start gap-2 px-3 py-1.5 text-left text-xs", i === active ? "bg-brand-50" : "hover:bg-slate-50")}
            >
              <UserRound className="mt-0.5 size-3.5 shrink-0 text-slate-400" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-slate-900">{c.name}</span>
                <span className="block truncate text-[11px] text-slate-500">{[c.contact_person, c.phone, c.address].filter(Boolean).join(" · ") || "Customer"}</span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The shipping company on the letterhead: the box shows its short name (Yiwu, Cangzhou), the list
 * that opens shows the full names and addresses (the user, 2026-12-18).
 */
function CompanyPicker({ companies, companyId, onCompany }: { companies: ShippingCompanyPick[]; companyId: string | null; onCompany: (c: ShippingCompanyPick) => void }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const current = companies.find((c) => c.id === companyId) ?? null;

  const place = () => {
    const r = btn.current?.getBoundingClientRect();
    if (r) setAt({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 368)) });
  };
  const show = () => {
    place();
    setActive(Math.max(0, companies.findIndex((c) => c.id === companyId)));
    setOpen(true);
  };
  const pick = (c: ShippingCompanyPick) => {
    setOpen(false);
    if (c.id !== companyId) onCompany(c);
    btn.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    const move = () => {
      const r = btn.current?.getBoundingClientRect();
      if (r) setAt({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 368)) });
    };
    document.addEventListener("mousedown", close);
    window.addEventListener("scroll", move, true);
    window.addEventListener("resize", move);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", move, true);
      window.removeEventListener("resize", move);
    };
  }, [open]);

  return (
    <div ref={wrap} className="relative flex max-w-[8.5rem] min-w-[5.5rem] flex-[1_1_7rem] flex-col gap-1 text-[10.5px] leading-none font-medium text-[#616161]">
      <span>Shipping company</span>
      <button
        ref={btn}
        type="button"
        aria-label="Shipping company"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={current?.name ?? "Pick a company"}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (!open) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              show();
            }
            return;
          }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => (a + (e.key === "ArrowDown" ? 1 : companies.length - 1)) % companies.length);
          } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (companies[active]) pick(companies[active]);
          } else if (e.key === "Escape" || e.key === "Tab") {
            if (e.key === "Escape") e.preventDefault();
            setOpen(false);
          }
        }}
        className={cn(BOX, "flex w-full items-center gap-1 pr-1 text-left")}
      >
        <span className={cn("min-w-0 flex-1 truncate", !current && "text-[#888]")}>{current ? shortCompanyName(current.name, companies) : "Pick a company"}</span>
        <ChevronDown className={cn("size-3.5 shrink-0 text-[#666] transition-transform", open && "rotate-180")} />
      </button>
      {open && at ? (
        <div role="listbox" aria-label="Shipping company" className="fixed z-50 w-88 overflow-auto rounded-lg border border-slate-200 bg-white py-1 text-left shadow-lg" style={{ top: at.top, left: at.left }}>
          {companies.map((c, i) => (
            <button
              key={c.id}
              type="button"
              role="option"
              aria-selected={c.id === companyId}
              onClick={() => pick(c)}
              onMouseEnter={() => setActive(i)}
              className={cn("flex w-full items-start gap-2 px-3 py-1.5 text-left text-xs", i === active ? "bg-brand-50" : "hover:bg-slate-50")}
            >
              <Ship className="mt-0.5 size-3.5 shrink-0 text-slate-400" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-slate-900">{c.name}</span>
                {c.address ? <span className="block truncate text-[11px] text-slate-500">{c.address}</span> : null}
              </span>
              {c.id === companyId ? <Check className="mt-0.5 size-3.5 shrink-0 text-brand-600" /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const pctText = (x: number) => String(Math.round(x * 100) / 100);

/**
 * Increase %: how much the INVOICE raises the list price of the items with no quotation or previous
 * loading price (the user, 2026-12-18). Empty, it is the average of the other items' differences
 * (shown greyed in the box); a % typed there is used instead; the button goes back to the average.
 */
function IncreaseBox({ auto, value, onCommit }: { auto: number; value: number | null; onCommit: (pct: number | null) => void }) {
  return (
    <div className="flex shrink-0 flex-col gap-1 text-[10.5px] leading-none font-medium text-[#616161]">
      <span title="The price increase on the INVOICE for items with no quotation or previous loading price">Increase %</span>
      <span className="flex items-center gap-1">
        <RibbonText
          key={`inc:${value ?? ""}`}
          label=""
          value={value == null ? "" : pctText(value)}
          onCommit={(v) => {
            const t = v.replace(/[%\s,]/g, "");
            if (!t) return onCommit(null);
            const n = Number(t);
            if (Number.isFinite(n) && n >= -100 && n <= 1000) onCommit(n);
          }}
          width="w-16"
          placeholder={`${pctText(auto)} avg`}
        />
        <button
          type="button"
          onClick={() => onCommit(null)}
          disabled={value == null}
          title={`Back to the average of the others (${pctText(auto)}%)`}
          aria-label="Back to the average"
          className="grid size-6 place-items-center rounded border border-[#d0d0d0] bg-white text-[#444] transition-colors hover:border-[#217346] hover:text-[#217346] disabled:opacity-40"
        >
          <RefreshCw className="size-3.5" />
        </button>
      </span>
    </div>
  );
}

type Props = {
  consignee: string;
  invoiceNo: string;
  /** Consignees / parties of earlier loadings: picking one takes that party's last loading. */
  consignees: ConsigneeOption[];
  onConsignee: (v: string, picked?: CustomerPick, partyHint?: string) => void;
  onInvoiceNo: (v: string) => void;
  /** The loading's USD -> RMB rate (in ACT INV's formulas), typed or today's live rate. */
  usdRate: number | null;
  onUsdRate: (rate: number) => void;
  onLiveUsd: () => void;
  liveUsdBusy?: boolean;
  /** Sheet2's RMB -> INR rate (or the one typed before it is ticked), typed or today's live rate. */
  inrRate: number | null;
  onInrRate: (rate: number) => void;
  onLiveInr: () => void;
  liveInrBusy?: boolean;
  /** Sheet2's tab name while it is there, else null; a rate (typed or live) or the box adds it, the box removes it. */
  inrSheet: string | null;
  onInrSheet: (on: boolean) => void;
  /** The name a new Sheet2 gets (the customer). */
  inrSheetFor: string;
  /** The shipping companies (Masters); picking one puts its name and address on the letterhead of the first 4 sheets. */
  companies?: ShippingCompanyPick[];
  /** The company now on the letterhead (matched by name), or null. */
  companyId?: string | null;
  onCompany?: (company: ShippingCompanyPick) => void;
  /**
   * The INVOICE's price increase for the items with no quotation / previous loading price (shown on
   * the INVOICE tab): `auto` = the average of the others (%), `value` = the % typed (null = auto).
   */
  increase?: { auto: number; value: number | null; onCommit: (pct: number | null) => void };
  /** More boxes after these (the quotation search). */
  children?: ReactNode;
};

/**
 * The loading's Consignee and Invoice no. at the right end of the sheet ribbon. They are ACT INV's
 * A8 and D8; INVOICE, the Packing List and the C.O take them from there, so they change everywhere.
 */
export function LoadingRibbonFields({
  consignee,
  invoiceNo,
  consignees,
  onConsignee,
  onInvoiceNo,
  usdRate,
  onUsdRate,
  onLiveUsd,
  liveUsdBusy,
  inrRate,
  onInrRate,
  onLiveInr,
  liveInrBusy,
  inrSheet,
  onInrSheet,
  inrSheetFor,
  companies,
  companyId,
  onCompany,
  increase,
  children,
}: Props) {
  return (
    <>
      {companies && companies.length > 0 && onCompany ? <CompanyPicker companies={companies} companyId={companyId ?? null} onCompany={onCompany} /> : null}
      <ConsigneeCombo key={`c:${consignee}`} value={consignee} consignees={consignees} onCommit={onConsignee} />
      {/* The boxes take the room left in the ribbon (each down to a smallest size), so nothing runs past its edge. */}
      <RibbonText key={`i:${invoiceNo}`} label="Invoice no." value={invoiceNo} onCommit={onInvoiceNo} width="w-full" wrap="min-w-[6rem] max-w-[9rem] flex-[1_1_9rem]" placeholder="CSL 2026-27/300" />
      <div className="flex shrink-0 flex-col justify-center gap-1">
        <RibbonRate label="USD → RMB" hint="The USD rate of this loading: ACT INV's freight and USD amount, and the INVOICE's unit prices" value={usdRate} onCommit={onUsdRate} onLive={onLiveUsd} busy={liveUsdBusy} placeholder="6.66" />
        <RibbonRate
          label="RMB → INR"
          hint="Sheet2 shows Sheet1's prices in INR at this rate"
          value={inrRate}
          onCommit={onInrRate}
          onLive={onLiveInr}
          busy={liveInrBusy}
          placeholder="11.85"
          check={{
            on: inrSheet != null,
            onChange: onInrSheet,
            disabled: liveInrBusy,
            title: inrSheet != null ? `Untick to remove "${inrSheet}" (Sheet1 in INR)` : `Type the rate, take the live rate or tick: Sheet1 in INR comes as a sheet named "${inrSheetFor}"`,
          }}
        />
      </div>
      {increase ? <IncreaseBox {...increase} /> : null}
      {children ? <div className="flex max-w-[8rem] min-w-[4.5rem] flex-[1_1_7rem] flex-col gap-1 text-[10.5px] leading-none font-medium text-[#616161]">Quotation{children}</div> : null}
    </>
  );
}
