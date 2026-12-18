"use client";

import { loadCustomerPriceHistory } from "@/app/(app)/quotations/actions";
import { Container, FileSpreadsheet, Save, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { fetchLiveRate } from "@/components/quotation/exchange-rate";
import { newKey } from "@/components/quotation/line-utils";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { LoadingOverlay } from "@/components/ui/loading-overlay";
import type { PriceRefEntry } from "@/lib/data/quotations";
import { fmtMoney, fmtNumber, parseNumber } from "@/lib/format";
import { invoiceNoFor } from "@/lib/loading/calc";
import { codeInTitle, loadingCode, parseLoadingCode, titleWithCode } from "@/lib/loading/code";
import { blankContainer, lengthsFor, titleMarkWords, withPartyDetails } from "@/lib/loading/defaults";
import { ACT, buildInvoiceSheets, fixedUsdAmount, containerCharge, growTableSheet, withConsigneeLook, invoiceLineRows, lockedArea, sameChargeRow, nextInvoiceSheets, letterheadName, rateOf, syncSheetLines, takesGoodsValue, withContainers, withGoodsValue, withoutPanelLines, withoutRateCell, withRate, withShippingCompany } from "@/lib/loading/invoice-sheets";
import type { LoadingFileRead } from "@/lib/loading/read-file";
import { checkNote } from "@/lib/loading/scan-check";
import { inrRateOf, inrSheetName, inrSheetOf, syncInrSheet, withoutInrSheet } from "@/lib/loading/sheet2";
import { applyClientPrices, clientLength, itemKey, keepsChinaLengths, keptLength, priceBook, type PriceBook } from "@/lib/loading/prices";
import { buildSheet1, SHEET1_FIELDS, sheet1Virtual, type ItemField } from "@/lib/loading/sheet1";
import { isBlankItem, needsPrice, priceFromText, type KeyedItem } from "@/lib/loading/sheet-lines";
import { fillThickness, findStockItem } from "@/lib/loading/thickness";
import type { CustomerPick } from "@/lib/customers/schema";
import { companyKey, type ShippingCompanyPick } from "@/lib/shipping/schema";
import { invoiceLines, type PriceRefs } from "@/lib/loading/invoice-lines";
import type { PickerItem } from "@/lib/inventory/types";
import type { LoadingContainer, LoadingDoc, LoadingItem } from "@/lib/loading/types";
import { evaluate, evaluateFormula, parseAddr, resolveNames, unresolveNames, type VirtualSheet, type WbCell, type Workbook } from "@/lib/loading/workbook";
import { importOldLoadingsFromDisk, loadingStart, loadPartyDefaults, oldLoadingsOnDisk, saveLoading, type PartyDefaults } from "./actions";
import { ChinaFileDialog } from "./china-file-dialog";
import { AddQuotationButton } from "./quotation-pick";
import { LoadingRibbonFields, type ConsigneeOption } from "./ribbon-fields";
import { ExcelTabs, WorkbookGrid, type CellNote, type MenuItem } from "./workbook-grid";

type Party = { party: string; title: string; customer_name: string; consignee: string };
type PriceRefEntryLike = { price: number; ref?: string | null; date?: string | null };
type Props = { id: string | null; initial: LoadingDoc; parties: Party[]; companies?: ShippingCompanyPick[] };

/** The loading while it is edited: items keyed to their rows on Sheet1, and its invoice sheets. */
/**
 * `increase_pct`: the INVOICE's typed price increase (Increase % box; null = the average), saved in
 * sheets.increasePct; `line_pct`: a line's own % typed in its Diff % (by line key), in sheets.linePct.
 */
type Doc = Omit<LoadingDoc, "items" | "sheets"> & { items: KeyedItem[]; sheets: Workbook; increase_pct: number | null; line_pct: Record<string, number> };
type Snapshot = Pick<Doc, "items" | "containers" | "sheets" | "title" | "client_info" | "client_info_2" | "shipping_line" | "container_type" | "increase_pct" | "line_pct">;

const SHEET1 = "Sheet1";
/** The sheets of the user's loading files; any other sheet is one the user added with the + tab. */
const FILE_SHEETS = ["Performa", "ACT INV", "INVOICE", "Packing List", "C.O"];
const MAX_SHEETS = 20;
const BAD_NAME = /[:\\/?*[\]]/;
/** A sheet name as formulas write it: 'My sheet'!A1 when it has more than letters / digits. */
const refName = (name: string) => (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);
const withKeys = (items: LoadingItem[]): KeyedItem[] => items.map((i) => ({ ...i, key: newKey() }));
const stripKeys = ({ increase_pct, line_pct, ...d }: Doc): LoadingDoc => ({
  ...d,
  // The typed increase and the lines' own % go with the sheets (no column of their own).
  sheets: { ...d.sheets, increasePct: increase_pct, linePct: Object.keys(line_pct).length ? line_pct : undefined },
  items: d.items
    .filter((i) => !isBlankItem(i))
    .map((i) => {
      const { key, ...rest } = i;
      void key;
      return rest;
    }),
});
const blankItem = (container: number): KeyedItem => ({ key: newKey(), description: "", weight_kg: null, price: null, qty: null, length: "", actual_weight: "", container });
/** Lines whose price follows the rule (not typed, not as on an old file). */
const followsRule = (i: LoadingItem) => i.price_from !== "typed" && i.price_from !== "file";
const cleanTitle = (t: string) => t.replace(/[（(]\s*LOADING[^)）]*[)）]?\s*$/i, "").replace(/[（(]\s*$/, "").trim();
const snapshot = (d: Doc): Snapshot => ({ items: d.items, containers: d.containers, sheets: d.sheets, title: d.title, client_info: d.client_info, client_info_2: d.client_info_2, shipping_line: d.shipping_line, container_type: d.container_type, increase_pct: d.increase_pct, line_pct: d.line_pct });

/** Sets one cell of a sheet (keeping its style), as a new workbook. */
function setCell(wb: Workbook, sheetName: string, a: string, cell: WbCell | null): Workbook {
  return {
    sheets: wb.sheets.map((s) => {
      if (s.name !== sheetName) return s;
      const cells = { ...s.cells };
      if (cell && (cell.f != null || (cell.v != null && cell.v !== ""))) cells[a] = { ...cell, s: cell.s ?? s.cells[a]?.s };
      else if (s.cells[a]?.s) cells[a] = { s: s.cells[a].s };
      else delete cells[a];
      return { ...s, cells };
    }),
  };
}
const cellValue = (wb: Workbook, sheetName: string, a: string) => wb.sheets.find((s) => s.name === sheetName)?.cells[a]?.v;
const customerConsigneeText = (c: CustomerPick) => {
  const addr = (c.address ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return [c.name.trim(), ...addr].filter(Boolean).join("\n");
};
const sheetConsigneeText = (wb: Workbook, fallback = "") =>
  [cellValue(wb, ACT, "A8"), cellValue(wb, ACT, "A9"), cellValue(wb, ACT, "A10")].map((x) => String(x ?? "").trim()).filter(Boolean).join("\n") || fallback;
function applyConsigneeToSheets(wb: Workbook, text: string, onlyWhenEmpty = false): Workbook {
  const parts = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const [c1, c2, c3] = [parts[0] ?? "", parts[1] ?? "", parts.slice(2).join(", ")];
  let out = wb;
  for (const sName of [ACT, "Performa"]) {
    const sh = out.sheets.find((s) => s.name === sName);
    if (!sh || sh.cells.A8?.f) continue;
    if (onlyWhenEmpty && String(sh.cells.A8?.v ?? "").trim()) continue;
    out = setCell(out, sName, "A8", { v: c1 });
    out = setCell(out, sName, "A9", { v: c2 });
    out = setCell(out, sName, "A10", { v: c3 });
  }
  // The name dark, the address light and small, on the first 4 sheets.
  return withConsigneeLook(out);
}

/** What was typed in a Sheet1 cell, as text / as a number (a sum like =12*3 is worked out). */
const typedText = (cell: WbCell | null) => (cell?.f ?? (cell?.v == null ? "" : String(cell.v))).trim();
function typedNumber(cell: WbCell | null): number | null | undefined {
  if (!cell || (cell.f == null && (cell.v == null || cell.v === ""))) return null;
  if (typeof cell.v === "number") return cell.v;
  if (cell.f) {
    const v = evaluateFormula(cell.f, () => ({ error: "#REF!" }));
    return typeof v === "number" ? v : undefined;
  }
  return parseNumber(String(cell.v)) ?? undefined;
}
/** "2026-11-19 TGBU3536857 CA(TAPAN)" -> date, container no., mark. */
function parseDateLine(text: string): Pick<LoadingContainer, "date" | "number" | "label"> {
  const m = text.trim().match(/^(?:(\d{4})[-/.](\d{1,2})[-/.](\d{1,2}))?\s*([A-Z]{4}\s?\d{6,7})?\s*(.*)$/i);
  if (!m) return { date: "", number: "", label: text.trim() };
  return { date: m[1] ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : "", number: (m[4] ?? "").replace(/\s/g, "").toUpperCase(), label: (m[5] ?? "").trim() };
}

/**
 * Files read from PDFs or pictures: a line under the success message (the user took a separate
 * message for an error, 2026-12-08, as it covered the success one). A picture's read says what its
 * sums came to (scan-check.ts): every line adds up, what was put right, or the lines to check.
 */
function scanCheck(reads: LoadingFileRead[]): string | undefined {
  const out: string[] = [];
  for (const got of reads) {
    if (got.how === "text") out.push(`Read from ${got.label}: check the lines against it.`);
    else if (got.how !== "file") {
      const said = got.check ? checkNote(got.check, got.check.reads) : "";
      const names = got.how === "ocr" && said && !got.check?.doubts.length ? " Check the item names against it." : "";
      out.push(`Read from ${got.label}${got.how === "ocr" ? " (OCR)" : ""}: ${said ? `${said}${names}` : "check the quantities and prices against it."}`);
    }
    if (got.note) out.push(got.note);
  }
  return out.length ? out.join(" ") : undefined;
}
/** Files of an upload that were left out, and why (one message for all of them). */
function leftOutNote(left: { name: string; why: string }[]) {
  if (left.length) toast.warning(`Left out: ${left.map((f) => `${f.name} (${f.why.replace(/\.$/, "")})`).join("; ")}.`);
}
/** The reader's own message for a file it can't take (too big, wrong kind, empty), else `fallback`. */
const fileError = (e: unknown, fallback: string) => (e instanceof Error && e.name === "LoadingFileError" ? e.message : fallback);

export function LoadingEditor({ id, initial, parties, companies = [] }: Props) {
  const router = useRouter();
  // A "1 USD = RMB" rate cell from before goes: its rate is typed into the formulas, as on the user's files.
  // A saved loading opens with no item lines on the INVOICE / Packing List (the user, 2026-12-08:
  // lines the panel wrote there before are cleared) and the INVOICE's USD Amount showing ACT INV's.
  const [doc, setDoc] = useState<Doc>(() => ({
    ...initial,
    items: withKeys(initial.items),
    sheets: withoutPanelLines(withoutRateCell(initial.sheets ?? buildInvoiceSheets(initial), initial.usd_rate)),
    increase_pct: typeof initial.sheets?.increasePct === "number" ? initial.sheets.increasePct : null,
    line_pct: Object.fromEntries(Object.entries(initial.sheets?.linePct ?? {}).filter(([, v]) => typeof v === "number" && Number.isFinite(v))),
  }));
  const [history, setHistory] = useState<{ past: Snapshot[]; future: Snapshot[] }>({ past: [], future: [] });
  // Tabs as in the files (Performa … C.O), then Sheet1, then the sheets added with +.
  const fileSheets = doc.sheets.sheets.filter((s) => FILE_SHEETS.includes(s.name));
  const addedSheets = doc.sheets.sheets.filter((s) => !FILE_SHEETS.includes(s.name));
  const sheet1Tab = fileSheets.length;
  const tabNames = [...fileSheets.map((s) => s.name), SHEET1, ...addedSheets.map((s) => s.name)];
  // Sheet1 is open first: the items come first.
  const [tab, setTab] = useState(sheet1Tab);
  const [sheetToDelete, setSheetToDelete] = useState<string | null>(null);
  const [defaults, setDefaults] = useState<PartyDefaults | null>(null);
  const [quote, setQuote] = useState<{ ref: string; book: PriceBook } | null>(null);
  const [priceHistory, setPriceHistory] = useState<{ quotes: Map<string, PriceRefEntry>; loadings: Map<string, PriceRefEntry> } | null>(null);
  const [busy, setBusy] = useState<"save" | "file" | "quote" | "party" | "xlsx" | "rate" | "inr" | "import" | null>(null);
  /** The RMB -> INR rate typed while Sheet2 is not ticked (it is used when the box is ticked). */
  const [inrDraft, setInrDraft] = useState<number | null>(null);
  /** The question asked when a file comes in and no loading is saved yet (the old loadings first?). */
  const [askImport, setAskImport] = useState<{ count: number; answer: (yes: boolean) => void } | null>(null);
  /** The saved loading coming back from the server after a save. */
  const [reloading, startReload] = useTransition();
  const [toDelete, setToDelete] = useState<number | null>(null);
  /** The China loading file window (a drop box like the quotation's Import). */
  const [chinaOpen, setChinaOpen] = useState(false);
  const activeTab = Math.min(tab, tabNames.length - 1);
  const onSheet1 = activeTab === sheet1Tab;

  // ACTUAL THICKNESS (Sheet1 column H): a line without one shows the inventory's for the same item;
  // the saved loading and the Excel file get the same.
  const [stock, setStock] = useState<PickerItem[] | null>(null);
  useEffect(() => {
    let stale = false;
    fetch("/api/inventory/all", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { items?: PickerItem[] } | null) => {
        if (!stale && j?.items) setStock(j.items);
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, []);
  const lines = useMemo(() => (stock?.length ? fillThickness(doc.items, stock) : doc.items), [doc.items, stock]);
  // A line whose item is not in the inventory is red on Sheet1, from a file as when typed by hand
  // (the user, 2026-12-07). The same item = the same name, Chinese remarks aside (itemKey).
  const stockKeys = useMemo(() => (stock?.length ? new Set(stock.map((s) => itemKey(s.description))) : null), [stock]);
  const notInStock = useCallback((it: Pick<LoadingItem, "description">) => Boolean(stockKeys && it.description.trim() && !stockKeys.has(itemKey(it.description))), [stockKeys]);

  // Sheet1 from the lines, then the invoice sheets worked out with it (E16 = Sheet1's total ...).
  const plain = useMemo(() => stripKeys({ ...doc, items: lines }), [doc, lines]);
  const blNo = String(cellValue(doc.sheets, ACT, "D9") ?? "");
  // The B/L no. lives in ACT INV (D9); Sheet1's file details show it under the shipping line.
  const sheet1 = useMemo(() => buildSheet1({ ...doc, bl_no: blNo || doc.bl_no, items: lines }), [doc, blNo, lines]);
  const sheet1Value = useMemo(() => evaluate({ sheets: [sheet1.sheet] }), [sheet1]);
  const virtual = useMemo<VirtualSheet[]>(() => [{ name: SHEET1, get: (a) => sheet1Value(SHEET1, a.replace(/\$/g, "").toUpperCase()), names: sheet1.names }], [sheet1Value, sheet1.names]);
  const value = useMemo(() => evaluate(doc.sheets, virtual), [doc.sheets, virtual]);
  const itemByKey = useMemo(() => new Map(doc.items.map((i) => [i.key, i])), [doc.items]);
  /** Where the user dragged Prev. Quote / Prev. Loading: before this Sheet1 column. */
  const [refAt, setRefAt] = useState<Record<string, number>>({});
  // Prev. Quote: the quotation file uploaded here first (the user uploads it to compare its rates,
  // 2026-12-08), then the client's quotations saved in the panel.
  const quoteRefs = useMemo(() => {
    if (!quote?.book.size) return priceHistory?.quotes;
    const m = new Map<string, PriceRefEntry>(priceHistory?.quotes ?? []);
    for (const [k, v] of quote.book) m.set(k, { price: v.price, ref: v.ref, date: null });
    return m;
  }, [quote, priceHistory]);
  // The prices the INVOICE's lines take (the quotations, then the previous loadings), read by commit().
  const priceRefs = useMemo<PriceRefs>(() => ({ quotes: quoteRefs ?? null, loadings: priceHistory?.loadings ?? null }), [quoteRefs, priceHistory]);
  const priceRefsRef = useRef(priceRefs);
  useEffect(() => {
    priceRefsRef.current = priceRefs;
  }, [priceRefs]);
  // New prices (or the loading just opened): the INVOICE's lines at the final prices, the Packing
  // List's per container (set while rendering, as React suggests for state that follows other state).
  const [syncedRefs, setSyncedRefs] = useState<PriceRefs | null>(null);
  if (syncedRefs !== priceRefs) {
    setSyncedRefs(priceRefs);
    setDoc((d) => ({ ...d, sheets: syncSheetLines(d.sheets, d, priceRefs) }));
  }
  // Beside the INVOICE on the screen (not in the download): how each line's unit price (the final RMB price) was found.
  const invoicePrices = useMemo(() => {
    const { lines: invLines, average, used } = invoiceLines(sheet1.layout, priceRefs, doc.increase_pct, doc.line_pct);
    return { byRow: new Map(invLines.map((l) => [l.rows[0], l])), average, used };
  }, [sheet1.layout, priceRefs, doc.increase_pct, doc.line_pct]);
  const invoiceRows = useMemo(() => invoiceLineRows(doc.sheets), [doc.sheets]);
  const sheet1RefCols = useMemo(() => {
    const heads = new Set(sheet1.layout.blocks.map((b) => b.headRow));
    const lookup = (map: Map<string, PriceRefEntry> | undefined, r: number) => {
      if (!map?.size) return null;
      const b = sheet1.binds.get(`A${r}`);
      if (!b || b.k !== "item") return null;
      const it = itemByKey.get(b.key);
      if (!it?.description.trim()) return null;
      const hit = map.get(itemKey(it.description, it.length)) ?? map.get(itemKey(it.description));
      if (!hit) return null;
      const text = hit.ref ? `¥${fmtMoney(hit.price)} (${hit.ref})` : `¥${fmtMoney(hit.price)}`;
      const title = [hit.ref, `¥${fmtMoney(hit.price)}`, hit.date].filter(Boolean).join(" · ");
      return { text, title };
    };
    // After the sheet's own columns (after the file's client / shipping block when it has one), or
    // where the user dragged them to compare the rates (2026-12-07; only on the screen, until reload).
    const end = sheet1.sheet.cols;
    return [
      { col: refAt["Prev. Quote"] ?? end, label: "Prev. Quote", width: 150, headAt: (r: number) => heads.has(r), cell: (r: number) => lookup(quoteRefs, r) },
      { col: refAt["Prev. Loading"] ?? end, label: "Prev. Loading", width: 150, headAt: (r: number) => heads.has(r), cell: (r: number) => lookup(priceHistory?.loadings, r) },
    ];
  }, [sheet1, itemByKey, priceHistory, quoteRefs, refAt]);
  const moveRefCol = useCallback((label: string, before: number | null) => {
    setRefAt((m) => {
      const next = { ...m };
      if (before == null) delete next[label];
      else next[label] = before;
      return next;
    });
  }, []);

  /** A change that Ctrl+Z can undo. */
  const commit = useCallback((change: (d: Doc) => Doc) => {
    setDoc((d) => {
      let next = change(d);
      if (next !== d) {
        if (next.items !== d.items || next.containers !== d.containers) {
          next = { ...next, sheets: syncInrSheet(syncSheetLines(next.sheets, next, priceRefsRef.current), next) };
        } else if (next.increase_pct !== d.increase_pct || next.line_pct !== d.line_pct) {
          // A typed Increase %: the INVOICE's prices of the items with no quotation / previous loading follow it.
          next = { ...next, sheets: syncSheetLines(next.sheets, next, priceRefsRef.current) };
        } else if (next.sheets !== d.sheets && rateOf(next.sheets) !== rateOf(d.sheets)) {
          // A new USD rate typed into ACT INV: the INVOICE's unit prices follow it.
          next = { ...next, sheets: syncSheetLines(next.sheets, next, priceRefsRef.current) };
        }
        // Another customer: Sheet2's tab takes its name.
        if (inrSheetOf(next.sheets) && inrSheetName(next) !== inrSheetName(d)) next = { ...next, sheets: syncInrSheet(next.sheets, next) };
        setHistory((h) => ({ past: [...h.past.slice(-99), snapshot(d)], future: [] }));
      }
      return next;
    });
  }, []);
  // The price columns beside the INVOICE (after commit(): a line's Diff % is typed through it).
  const invoiceRefCols = useMemo(() => {
    const first = Math.min(...invoiceRows.keys());
    const head = Number.isFinite(first) ? first - 1 : -1;
    const lineAt = (r: number) => {
      const s1 = invoiceRows.get(r);
      return s1 == null ? null : (invoicePrices.byRow.get(s1) ?? null);
    };
    const ref = (p: PriceRefEntryLike | null | undefined) =>
      p ? { text: p.ref ? `¥${fmtMoney(p.price)} (${p.ref})` : `¥${fmtMoney(p.price)}`, title: [p.ref, p.date].filter(Boolean).join(" · ") || undefined } : null;
    const pct = `${(invoicePrices.used * 100).toFixed(2)}%`;
    const FROM = {
      quote: "the quotation",
      prev: "the previous loading",
      average: doc.increase_pct != null ? `the list price + the typed increase (${pct})` : `the list price + the average difference (${pct})`,
      typed: "the list price + this line's own %",
    } as const;
    // A line with no quotation / previous loading price: its Diff % can be typed (the user, 2026-12-18:
    // "3.39 -> 3.5, the price changes"); emptied, it goes back to the others' %.
    const setLinePct = (key: string, text: string) => {
      const t = text.replace(/[%+\s,]/g, "");
      const n = Number(t);
      if (t && (!Number.isFinite(n) || n < -100 || n > 1000)) return toast.error("Type a % between -100 and 1000, e.g. 3.5");
      commit((d) => {
        const line_pct = { ...d.line_pct };
        if (t) line_pct[key] = Math.round(n * 1e4) / 1e4;
        else delete line_pct[key];
        return { ...d, line_pct };
      });
    };
    const diffCell = (r: number) => {
      const l = lineAt(r);
      const d = l?.diff;
      if (d == null || !l) return null;
      const text = `${d >= 0 ? "+" : ""}${(d * 100).toFixed(2)}%`;
      const title = `Unit price ¥${fmtMoney(l.final ?? 0)} against the list price${l.from ? `, from ${FROM[l.from]}` : ""}`;
      if (l.from !== "average" && l.from !== "typed") return { text, title };
      const own = doc.line_pct[l.key];
      return {
        text,
        title: l.from === "typed" ? `${title}. Empty it to go back to ${pct}` : `${title}. Type this line's own %`,
        edit: { value: String(typeof own === "number" ? own : Math.round(d * 1e4) / 1e2), onCommit: (t: string) => setLinePct(l.key, t) },
      };
    };
    const isHead = (r: number) => r === head;
    return [
      { col: 5, label: "List price", width: 100, headAt: isHead, cell: (r: number) => { const x = lineAt(r)?.list; return x == null ? null : { text: `¥${fmtMoney(x)}`, title: "Sheet1's RMB/PCS" }; } },
      { col: 5, label: "Prev. loading", width: 130, headAt: isHead, cell: (r: number) => ref(lineAt(r)?.prev) },
      { col: 5, label: "Quotation", width: 130, headAt: isHead, cell: (r: number) => ref(lineAt(r)?.quote) },
      // No Final column (the user, 2026-12-18): the final price is the INVOICE's UNIT PRICE itself, in RMB.
      { col: 5, label: "Diff %", width: 80, headAt: isHead, cell: diffCell },
    ];
  }, [invoiceRows, invoicePrices, doc.increase_pct, doc.line_pct, commit]);
  const undo = () => {
    const prev = history.past[history.past.length - 1];
    if (!prev) return;
    setHistory((h) => ({ past: h.past.slice(0, -1), future: [snapshot(doc), ...h.future] }));
    setDoc((d) => ({ ...d, ...prev }));
  };
  const redo = () => {
    const next = history.future[0];
    if (!next) return;
    setHistory((h) => ({ past: [...h.past, snapshot(doc)], future: h.future.slice(1) }));
    setDoc((d) => ({ ...d, ...next }));
  };

  // A new loading starts with today's USD -> RMB rate in ACT INV's freight and USD amount.
  useEffect(() => {
    if (id) return;
    let stale = false;
    fetchLiveRate("USD", "CNY")
      .then((fx) => {
        if (stale) return;
        setDoc((d) => (rateOf(d.sheets) != null ? d : { ...d, usd_rate: fx.rate, sheets: syncSheetLines(withRate(d.sheets, fx.rate), { ...d, usd_rate: fx.rate }, priceRefsRef.current) }));
      })
      .catch(() => toast.message("No live USD rate right now: type it in the USD → RMB box."));
    return () => {
      stale = true;
    };
  }, [id]);


  /** The loading's name (series + no.) / date: ACT INV's invoice no. and the Sheet1 title follow while they are the automatic ones. */
  const setNameOrDate = (p: { loading_no?: number; series?: string; loading_date?: string | null }) =>
    commit((d) => {
      const next = { ...d, ...p };
      const now = cellValue(d.sheets, ACT, "D8");
      if (now == null || now === "" || now === invoiceNoFor(d.loading_no, d.loading_date)) next.sheets = setCell(d.sheets, ACT, "D8", { v: invoiceNoFor(next.loading_no, next.loading_date) });
      const oldCode = loadingCode(d);
      const newCode = loadingCode(next);
      if (newCode !== oldCode && (!d.title.trim() || codeInTitle(d.title) === oldCode)) next.title = titleWithCode(d.title, newCode);
      return next;
    });
  /** The name typed at the top: "FPP300", or another series ("SKL12"); a bare number keeps the series. */
  const [naming, setNaming] = useState<string | null>(null);
  const applyName = (text: string) => {
    setNaming(null);
    const parsed = parseLoadingCode(text, doc.series);
    if (!parsed) {
      if (text.trim()) toast.error("Type the name as series + number, like FPP300.");
      return;
    }
    if (parsed.series !== doc.series || parsed.loading_no !== doc.loading_no) setNameOrDate(parsed);
  };

  /**
   * The price rule on the lines that follow it (or on the lines `only` names): the uploaded file's
   * own price, else the quotation uploaded here (`q`), else red. `stock`: lines typed or picked from
   * the inventory, which take the quotation's price, else the inventory's.
   */
  const price = <T extends LoadingItem>(items: T[], q: PriceBook | null, only?: Set<number>, stock?: Set<number>): T[] => {
    const ruled = applyClientPrices(items, q ?? new Map(), stock);
    return ruled.map((r, k) => ((only ? only.has(k) : followsRule(items[k])) ? { ...items[k], price: r.price, price_from: r.price_from, price_ref: r.price_ref } : items[k]));
  };

  /** Copies inventory details (weight, China/inventory price, length, thickness) onto a line, keeping any fields in `skip`. */
  const withStockFields = (line: KeyedItem, match: PickerItem, skip?: Set<ItemField>): KeyedItem => {
    const rawLen = match.note ?? "";
    const keepLen = defaults?.last?.items ? keepsChinaLengths(defaults.last.items) : false;
    const next: KeyedItem = {
      ...line,
      china_price: match.unit_price == null ? null : Number(match.unit_price),
    };
    if (!skip?.has("weight_kg")) next.weight_kg = match.weight_kg == null ? null : Number(match.weight_kg);
    if (!skip?.has("length")) next.length = keepLen ? keptLength(rawLen) : clientLength(rawLen);
    if (!skip?.has("actual_weight")) next.actual_weight = match.actual_weight?.trim() ?? "";
    if (!skip?.has("price")) {
      next.price = null;
      next.price_from = undefined;
      next.price_ref = undefined;
      next.total_kg = undefined;
      next.amount = undefined;
    }
    return next;
  };

  // The party's earlier loadings, asked once per party name.
  const partyRef = useRef(initial.party.trim().toLowerCase());
  const cache = useRef(new Map<string, PartyDefaults | null>());
  // `before`: this loading's no.; its earlier loadings are the ones before it (never a later shipment).
  const defaultsFor = useCallback(async (party: string, except: string | null, before: number | null) => {
    const name = party.trim().toLowerCase();
    if (!name) return null;
    const key = `${name}|${before ?? ""}`;
    if (cache.current.has(key)) return cache.current.get(key) ?? null;
    const res = await loadPartyDefaults(party, except ?? undefined, before && before > 0 ? before : undefined);
    if (!res.ok) {
      toast.error(res.error);
      return null;
    }
    cache.current.set(key, res.data);
    return res.data;
  }, []);
  useEffect(() => {
    if (!initial.party.trim()) return;
    let stale = false;
    void defaultsFor(initial.party, id, initial.loading_no).then((d) => {
      if (!stale) setDefaults(d);
    });
    return () => {
      stale = true;
    };
  }, [defaultsFor, initial.party, id, initial.loading_no]);

  // Customer's per-item previous quotations & loadings (shown blurred next to Sheet1, never exported).
  const histMarks = titleMarkWords(doc.title);
  const histMark = histMarks[0] ?? "";
  const histA8 = String(cellValue(doc.sheets, ACT, "A8") ?? "").trim();
  const histConsLine = doc.consignee.split(/\r?\n/)[0]?.trim() ?? "";
  const histCustomer = (doc.customer_name.trim() || histA8 || histConsLine || doc.party.trim() || histMark).slice(0, 200);
  const histParty = (doc.party.trim() || histMark).slice(0, 120);
  const histBefore = doc.loading_no;
  const histDate = /^\d{4}-\d{2}-\d{2}$/.test(doc.loading_date ?? "") ? doc.loading_date : null;
  const histExtraKey = [doc.customer_name, histA8, histConsLine, doc.party, ...histMarks].map((s) => s.trim()).filter(Boolean).join("|");
  useEffect(() => {
    if (!histCustomer && !histParty && !histExtraKey) {
      setPriceHistory(null);
      return;
    }
    const extraTerms = [...new Set(histExtraKey.split("|").map((s) => s.slice(0, 200)).filter(Boolean))].slice(0, 12);
    let stale = false;
    const timer = setTimeout(() => {
      // Prices from before this loading only: earlier shipments, quotations up to its date.
      void loadCustomerPriceHistory({ customerName: histCustomer || histParty, contactPerson: histParty, extraTerms, exceptLoadingId: id, beforeLoadingNo: histBefore || null, onOrBefore: histDate, party: histParty || null, partyKnown: Boolean(id) }).then((res) => {
        if (stale || !res.ok) return;
        setPriceHistory({ quotes: new Map(res.data.quotes), loadings: new Map(res.data.loadings) });
      });
    }, 150);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [histCustomer, histParty, histExtraKey, id, histBefore, histDate]);

  /**
   * A new loading's sheets: the party's last loading's (as the user copies the last file), else the
   * template. This loading's fixed USD Amount (the China file's 总货值) stays, unless `keepUsd` is false.
   */
  const sheetsFrom = (d: PartyDefaults | null, next: Doc, keepUsd = true): Workbook => {
    const r = rateOf(next.sheets);
    const base = { ...stripKeys(next), usd_rate: typeof r === "number" ? r : next.usd_rate, invoice_no: invoiceNoFor(next.loading_no, next.loading_date), bl_no: "", invoice_date: null };
    const built = d?.last ? nextInvoiceSheets(d.last.sheets ?? buildInvoiceSheets(d.last), base, d.last.containers.length) : buildInvoiceSheets(base);
    const usd = keepUsd ? fixedUsdAmount(next.sheets) : null;
    return usd != null ? withGoodsValue(built, usd) : built;
  };

  /** Another party picked: on a new loading its last loading's sheets and details; its prices. */
  const pickParty = async (party: string) => {
    const key = party.trim().toLowerCase();
    if (!key || key === partyRef.current) return;
    partyRef.current = key;
    setBusy("party");
    const d = await defaultsFor(party, id, doc.loading_no);
    setBusy(null);
    setDefaults(d);
    commit((cur) => {
      let next: Doc = { ...cur, party };
      if (d?.last && !id) {
        next = { ...withPartyDetails({ ...stripKeys(next), sheets: null }, d.last, d.partyNextNo), items: next.items, sheets: next.sheets, increase_pct: next.increase_pct, line_pct: next.line_pct };
        next.sheets = sheetsFrom(d, next);
      }
      return { ...next, items: price(next.items, quote?.book ?? null) };
    });
    // Prices stay the uploaded file's (the user, 2026-12-08); the last loading's show under Prev. Loading.
    if (d?.last) toast.success(`Sheets and details from ${d.last.title || loadingCode(d.last)}. Its prices show under Prev. Loading.`);
    else toast.message("New party: no earlier loading to copy.");
  };

  /**
   * The China team's loading file: containers, items with their China prices, the client's details.
   * Excel, .ods, CSV, a PDF or a photo / screenshot of the list (read into a workbook first).
   */
  const onChinaFiles = async (files: File[]): Promise<boolean> => {
    setBusy("file");
    try {
      const [{ readLoadingFiles }, { readInvoiceWorkbookSheets, readLoadingWorkbook }, { mergeLoadingSheets }] = await Promise.all([
        import("@/lib/loading/read-file"),
        import("@/lib/loading/read-workbook"),
        import("@/lib/loading/merge-sheets"),
      ]);
      // Several files at once (the user, 2026-12-07): pictures / PDFs are pages of one list, other
      // files add their containers; the first file with them gives the name and client details.
      const { reads, failed } = await readLoadingFiles(files, "loading");
      const found = reads.map((r) => ({ r, sheet: readLoadingWorkbook(r.wb) }));
      const withTable = found.flatMap((x) => (x.sheet ? [{ r: x.r, sheet: x.sheet }] : []));
      const noTable = found.filter((x) => !x.sheet).map((x) => ({ name: x.r.label, why: "no item table found (ITEMS and QTY headings)" }));
      if (!withTable.length) {
        const scanned = reads.some((r) => r.how !== "file");
        const what = reads.length > 1 || files.length > 1 ? "these files" : "this file";
        toast.error(`No item table ${scanned ? "could be read from" : "found in"} ${what} (ITEMS and QTY headings).${scanned ? " Try a clearer photo or the Excel file." : ""}`);
        leftOutNote(failed);
        return false;
      }
      const { sheet, skipped } = mergeLoadingSheets(withTable.map((x) => x.sheet));
      let fileSheets: ReturnType<typeof readInvoiceWorkbookSheets> = null;
      for (const x of withTable) {
        const raw = readInvoiceWorkbookSheets(x.r.wb);
        if (raw?.sheets.some((s) => s.name === ACT)) {
          fileSheets = raw;
          break;
        }
      }
      const upperConsignee = sheetConsigneeText(doc.sheets, doc.consignee);
      const fileConsignee = fileSheets ? sheetConsigneeText(fileSheets, "") : "";
      const fileCustName = sheet.clientInfo[0] || fileConsignee.split(/\r?\n/)[0] || "";
      let start = await loadingStart({ title: sheet.title, customerName: fileCustName });
      // No loading saved in the panel yet, so the customer's last loading (its consignee, letterhead,
      // charges, prices) can't come. The old loadings of Client Loading Details (on this PC) go in
      // first when the user says so, and this file goes on with them.
      if (start.ok && !start.data.parties.length) {
        const disk = await oldLoadingsOnDisk();
        if (disk.ok && disk.data.count > 0) {
          setBusy(null);
          const yes = await new Promise<boolean>((answer) => setAskImport({ count: disk.data.count, answer }));
          setAskImport(null);
          if (yes) {
            setBusy("import");
            const res = await importOldLoadingsFromDisk();
            if (res.ok) {
              toast.success(res.message ?? "Old loadings saved.");
              cache.current.clear();
              start = await loadingStart({ title: sheet.title, customerName: fileCustName });
            } else toast.error(res.error);
          }
          setBusy("file");
        }
      }
      const matchedCust = start.ok ? start.data.customer : null;
      const markWords = titleMarkWords(sheet.title);
      const markFallback = markWords[0] ?? "";
      const fileParty = (start.ok ? start.data.guess : null) || (matchedCust ? markFallback || matchedCust.name : "") || "";
      const party = fileParty || (!doc.party.trim() ? markFallback : doc.party.trim());
      const loadingNo = !id && sheet.loadingNo ? sheet.loadingNo : doc.loading_no;
      const series = !id && sheet.series ? sheet.series : doc.series;
      const histWho = (matchedCust?.name || fileCustName || party || markFallback || upperConsignee.split(/\r?\n/)[0] || "").slice(0, 200);
      const extraTerms = [...new Set([matchedCust?.name, fileCustName, party, ...markWords].map((s) => s?.trim().slice(0, 200)).filter((s): s is string => Boolean(s)))].slice(0, 12);
      const [d, histRes] = await Promise.all([
        party ? defaultsFor(party, id, loadingNo) : Promise.resolve(null),
        histWho || extraTerms.length
          ? loadCustomerPriceHistory({ customerName: histWho || party, contactPerson: (party || markFallback).slice(0, 120), extraTerms, exceptLoadingId: id, beforeLoadingNo: loadingNo || null, onOrBefore: sheet.date ?? doc.loading_date ?? null, party: party || null, partyKnown: Boolean(start.ok && start.data.guess) })
          : Promise.resolve(null),
      ]);
      partyRef.current = party.trim().toLowerCase();
      setDefaults(d);
      // The saved quotations and loadings show beside Sheet1 (Prev. Quote / Prev. Loading); they never set a price.
      if (histRes?.ok) setPriceHistory({ quotes: new Map(histRes.data.quotes), loadings: new Map(histRes.data.loadings) });
      const read: LoadingItem[] = lengthsFor(
        // Each line as its own file has it: China prices from a China file, the client's from a client file.
        sheet.items.map(({ china, ...i }) => ({ ...i, china_price: china ? i.price : (i.china_price ?? null), price: china ? null : i.price, price_from: china ? undefined : "file" })),
        d?.last?.items ?? null,
      );
      // China-file lines take the file's own price (else a quotation uploaded here, else red); a
      // client file's own prices stay ("file").
      const items = withKeys(price(read, quote?.book ?? null));
      const containers = sheet.containers.length ? sheet.containers : doc.containers;
      const custText = matchedCust ? customerConsigneeText(matchedCust) : "";
      const finalConsignee = d?.last?.consignee?.trim() || custText || fileConsignee || upperConsignee;
      // Sheet2 (Sheet1 in INR) only when it is ticked: it comes back, at its rate, after the file's sheets.
      const inr = inrRateOf(doc.sheets);
      commit((cur) => {
        const curUpper = sheetConsigneeText(cur.sheets, cur.consignee) || upperConsignee;
        const resolvedConsignee = d?.last?.consignee?.trim() || custText || fileConsignee || curUpper;
        let next: Doc = {
          ...cur,
          loading_no: loadingNo,
          series,
          party,
          title: cleanTitle(sheet.title) || cur.title,
          loading_date: sheet.date ?? cur.loading_date,
          containers,
          items,
          customer_name: matchedCust?.name || fileCustName || (!fileParty && !fileConsignee ? cur.customer_name : "") || resolvedConsignee.split(/\r?\n/)[0] || party || "",
          consignee: resolvedConsignee,
          // Sheet1's right side as the uploaded file has it: the client's lines, the shipping line,
          // B/L number and container type (the user, 2026-12-07).
          client_info: sheet.clientInfo.join("\n").slice(0, 2000),
          client_info_2: sheet.clientInfo2.join("\n").slice(0, 2000),
          shipping_line: sheet.shippingLine.slice(0, 200),
          container_type: sheet.containerType || cur.container_type,
          bl_no: sheet.blNo ? sheet.blNo.slice(0, 200) : cur.bl_no,
        };
        if (fileSheets) {
          next.sheets = withoutRateCell(fileSheets, next.usd_rate ?? doc.usd_rate);
          if (resolvedConsignee) next.sheets = applyConsigneeToSheets(next.sheets, resolvedConsignee, true);
          next.sheets = syncSheetLines(withContainers(next.sheets, next), next, priceRefsRef.current);
        } else if (!id) {
          if (d?.last) next = { ...withPartyDetails({ ...stripKeys(next), sheets: null }, d.last, d.partyNextNo), items, sheets: next.sheets, increase_pct: next.increase_pct, line_pct: next.line_pct };
          if (!next.consignee.trim() && resolvedConsignee) next.consignee = resolvedConsignee;
          next.sheets = sheetsFrom(d, next, false);
          if (next.consignee.trim()) next.sheets = applyConsigneeToSheets(next.sheets, next.consignee, true);
        } else {
          next.sheets = syncSheetLines(withContainers(next.sheets, next), next, priceRefsRef.current);
          if (resolvedConsignee) next.sheets = applyConsigneeToSheets(next.sheets, resolvedConsignee, true);
        }
        // The file's 总货值 is the USD Amount at the bottom, fixed (the user, 2026-12-08).
        if (sheet.goodsUsd != null) next.sheets = withGoodsValue(next.sheets, sheet.goodsUsd);
        if (sheet.blNo && !cellValue(next.sheets, ACT, "D9")) next.sheets = setCell(next.sheets, ACT, "D9", { v: sheet.blNo });
        next.sheets = syncInrSheet(next.sheets, next, inr);
        return next;
      });
      setTab(sheet1Tab);
      const red = items.filter(needsPrice).length;
      const missing = items.filter(notInStock).length;
      const who = party || (matchedCust ? matchedCust.name : "") || (finalConsignee ? finalConsignee.split(/\r?\n/)[0] : "");
      const fileCount = withTable.reduce((n, x) => n + x.r.names.length, 0) - skipped.reduce((n, k) => n + withTable[k].r.names.length, 0);
      // The USD Amount: the file's 总货值, or why it isn't (a red flag rather than a guess).
      const goodsSheets = fileSheets ?? (!id ? (d?.last?.sheets ?? null) : doc.sheets);
      const goods = sheet.goodsUsd;
      const usdNote =
        goods != null
          ? goodsSheets && !takesGoodsValue(goodsSheets)
            ? `总货值 $${fmtMoney(goods)} is not put in USD Amount: this party's ACT INV is in USD.`
            : `USD Amount: ${Math.round(goods)} ONLY. (the file's 总货值), fixed.${withTable.some((x) => x.sheet.goodsCount > 1) ? " The file has more than one 总货值 figure: the lowest one is used, check it." : ""}`
          : withTable.some((x) => x.sheet.goodsUsd != null)
            ? "One of the files has no 总货值 figure, so USD Amount is still worked out from the total."
            : "No 总货值 figure in the file, so USD Amount is still worked out from the total.";
      const description = [usdNote, scanCheck(withTable.map((x) => x.r))].filter(Boolean).join(" ");
      toast.success(`${items.length} lines in ${containers.length} container${containers.length === 1 ? "" : "s"} read${fileCount > 1 ? ` from ${fileCount} files` : ""}${who ? ` for ${who}` : ""}.${red ? ` ${red} without a price (red).` : ""}${missing ? ` ${missing} not in the inventory (red).` : ""}`, { description });
      leftOutNote([...failed, ...noTable, ...skipped.map((k) => ({ name: withTable[k].r.label, why: "the same as another file" }))]);
      if (!party && !finalConsignee) toast.message("Type the party / consignee at the top to fill invoice details.");
      return true;
    } catch (e) {
      console.error(e);
      toast.error(fileError(e, files.length > 1 ? "These loading files could not be read." : "This loading file could not be read."));
      return false;
    } finally {
      setBusy(null);
    }
  };

  /**
   * The quotation sent to the client, as its file (prices rounded by hand and all): its lines when
   * the loading has none yet, and its prices for items the party never had (the price rule).
   * Excel, .ods, CSV, a PDF or a photo / screenshot of it.
   */
  const onQuotationFiles = async (files: File[]): Promise<boolean> => {
    setBusy("quote");
    try {
      const [{ readLoadingFiles }, { sheetRows }, { readQuotationSheets }] = await Promise.all([import("@/lib/loading/read-file"), import("@/lib/loading/read-workbook"), import("@/lib/loading/quotation-file")]);
      // Several files at once: pictures / PDFs are pages of one quotation; every file's lines count.
      const { reads, failed } = await readLoadingFiles(files, "quotation");
      const q = readQuotationSheets(reads.flatMap((r) => r.wb.worksheets.filter((ws) => ws.state !== "hidden" && ws.state !== "veryHidden").map((ws) => ({ name: ws.name, rows: sheetRows(ws) }))));
      if (!q) {
        const scanned = reads.some((r) => r.how !== "file");
        const what = reads.length > 1 || files.length > 1 ? "these files" : "this file";
        toast.error(`No quotation table ${scanned ? "could be read from" : "found in"} ${what} (an Items heading and a price heading such as RMB/PCS).${scanned ? " Try a clearer photo or the Excel file." : ""}`);
        leftOutNote(failed);
        return false;
      }
      if (q.chinaOnly) toast.message("This file has only the China price sheet: its lines come in, but no customer prices.");
      const d = defaults ?? (await defaultsFor(doc.party, id, doc.loading_no));
      setDefaults(d);
      // Its name: the quote no. on it, else the Excel file's name; a photo without a no. is "Uploaded".
      const name = q.quoteNo || (reads[0].how === "file" ? reads[0].label.replace(/\.[^.]+$/, "") : "");
      const ref = name || "Uploaded";
      const book = priceBook([{ ref, items: q.lines }]);
      // Added to the quotations uploaded before, never in their place (the user, 2026-12-08: image 1,
      // then image 2, both count; image 2 used to drop image 1's prices from Sheet1 and Prev. Quote).
      // An item in both takes the newest upload's price. Sheet1's lines stay as they are.
      const earlier = quote?.book.size ? quote.book : null;
      const all: PriceBook = new Map([...(earlier ?? []), ...book]);
      setQuote({ ref, book: all });
      const fresh = !doc.items.some((i) => !isBlankItem(i));
      // The loading's lines the quotation has a price for: those show it under Prev. Quote.
      const filled = doc.items.filter((i) => !isBlankItem(i) && i.description.trim());
      const inBook = (b: PriceBook) => filled.filter((i) => b.has(itemKey(i.description, i.length)) || b.has(itemKey(i.description))).length;
      const quoted = inBook(book);
      const quotedAll = earlier ? inBook(all) : quoted;
      commit((cur) => {
        // Lines that come from the quotation keep its prices ("file"); without one, the rule.
        const items = fresh
          ? withKeys(
              q.lines.map<LoadingItem>((l) => ({
                description: l.description,
                weight_kg: l.weight_kg,
                qty: l.qty ?? 0,
                length: clientLength(l.length),
                actual_weight: l.actual_weight,
                container: 0,
                china_price: l.china_price,
                ...(l.price != null && l.price > 0 ? { price: l.price, price_from: "file" as const, price_ref: ref } : { price: null }),
              })),
            )
          : cur.items;
        return { ...cur, items: price(items, all) };
      });
      setTab(sheet1Tab);
      const what = name ? `Quotation ${name}` : "The quotation";
      const together = earlier ? ` With the earlier quotation, ${quotedAll} of ${filled.length} lines have a price under Prev. Quote.` : "";
      if (fresh) toast.success(`${q.lines.length} lines from ${name || "the quotation"}, at its prices.`, { description: scanCheck(reads) });
      else if (!quoted) toast.warning(`${what} (${q.lines.length} items) has none of this loading's ${filled.length} items.${earlier ? together : " Prev. Quote stays empty."}`, { description: scanCheck(reads) });
      else toast.success(`${what}${earlier ? " added" : ""}: ${quoted} of ${filled.length} lines are in it. Its prices show under Prev. Quote; Sheet1 keeps the China file's prices, and only lines the file gives no price take the quotation's.${together}`, { description: scanCheck(reads) });
      leftOutNote(failed);
      return true;
    } catch (e) {
      console.error(e);
      toast.error(fileError(e, files.length > 1 ? "These quotation files could not be read." : "This quotation file could not be read."));
      return false;
    } finally {
      setBusy(null);
    }
  };

  // ---- Sheet1: typing in a cell changes the line, the container or the client behind it
  const syncFromTitle = async (newTitle: string) => {
    const words = titleMarkWords(newTitle);
    if (!words.length) return;
    const res = await loadingStart({ title: newTitle, customerName: "" });
    if (!res.ok) return;
    const foundParty = res.data.guess;
    if (foundParty && foundParty.trim().toLowerCase() !== doc.party.trim().toLowerCase()) {
      await pickParty(foundParty);
      return;
    }
    const foundCust = res.data.customer;
    if (!foundCust) return;
    const text = customerConsigneeText(foundCust);
    const mark = words[0] || foundCust.name;
    let filled = false;
    commit((cur) => {
      const upper = sheetConsigneeText(cur.sheets, cur.consignee);
      if (upper) return cur.party ? cur : { ...cur, party: mark, customer_name: cur.customer_name || foundCust.name };
      filled = true;
      return {
        ...cur,
        party: cur.party || mark,
        customer_name: cur.customer_name || foundCust.name,
        consignee: text,
        sheets: applyConsigneeToSheets(cur.sheets, text, true),
      };
    });
    if (filled) toast.success(`Consignee filled from "${foundCust.name}".`);
  };

  const onSheet1Cells = (changes: Record<string, WbCell | null>) => {
    const { binds, layout } = sheet1;
    const rows = Object.keys(changes).map((a) => parseAddr(a)?.r ?? 0);
    const minRow = Math.min(...rows);
    // A paste that starts on a block's lines runs on past its totals row: those rows are new lines.
    const pasteBlock = rows.length > 1 ? layout.blocks.findIndex((b) => minRow >= b.first && minRow <= b.last) : -1;
    let ignored = false;
    let editedTitle: string | null = null;
    commit((cur) => {
      const items = [...cur.items];
      let containers = cur.containers;
      const next: Doc = { ...cur };
      const touched = new Set<string>();
      const editedFields = new Map<string, Set<ItemField>>();
      const prevDesc = new Map<string, string>();
      const noteField = (key: string, f: ItemField) => {
        let s = editedFields.get(key);
        if (!s) {
          s = new Set();
          editedFields.set(key, s);
        }
        s.add(f);
      };
      const newRows = new Map<string, KeyedItem>();
      const order: string[] = [];
      const setField = (it: KeyedItem, f: ItemField, cell: WbCell | null): KeyedItem => {
        if (f === "description" || f === "length" || f === "actual_weight") return { ...it, [f]: typedText(cell) };
        const n = typedNumber(cell);
        if (n === undefined) return it;
        if (f === "total_kg" || f === "amount") return { ...it, [f]: n == null ? undefined : n };
        if (f === "price") return n == null ? { ...it, price: null, price_from: undefined, price_ref: undefined } : { ...it, price: n, price_from: "typed", price_ref: undefined };
        return { ...it, [f]: n };
      };
      const newItem = (rowKey: string, ci: number) => {
        let it = newRows.get(rowKey);
        if (!it) {
          it = blankItem(ci);
          order.push(rowKey);
        }
        return it;
      };
      for (const [a, cell] of Object.entries(changes)) {
        const p = parseAddr(a);
        if (!p) continue;
        const bind = binds.get(a);
        if (!bind) {
          const b = pasteBlock >= 0 ? layout.blocks[pasteBlock] : null;
          if (b && p.r >= b.totalRow && p.c < SHEET1_FIELDS.length) {
            const k = `${pasteBlock}:${p.r}`;
            const f = SHEET1_FIELDS[p.c];
            const row = newItem(k, pasteBlock);
            newRows.set(k, setField(row, f, cell));
            noteField(row.key, f);
          } else ignored = true;
          continue;
        }
        switch (bind.k) {
          case "title":
            next.title = typedText(cell);
            editedTitle = next.title;
            break;
          case "date":
            containers = containers.map((c, i) => (i === bind.ci ? { ...c, ...parseDateLine(typedText(cell)) } : c));
            break;
          case "item": {
            const at = items.findIndex((i) => i.key === bind.key);
            if (at >= 0) {
              if (!prevDesc.has(bind.key)) prevDesc.set(bind.key, items[at].description);
              items[at] = setField(items[at], bind.f, cell);
              touched.add(bind.key);
              noteField(bind.key, bind.f);
            }
            break;
          }
          case "blank": {
            const k = `${bind.ci}:${p.r}`;
            const row = newItem(k, bind.ci);
            newRows.set(k, setField(row, bind.f, cell));
            noteField(row.key, bind.f);
            break;
          }
        }
      }
      for (const k of order) {
        const it = newRows.get(k)!;
        if (!isBlankItem(it)) {
          items.push(it);
          touched.add(it.key);
        }
      }
      // Manual item entry/paste matching inventory fills WT, LENGTH, ACTUAL THICKNESS, and China/inventory price.
      const stockRows = new Set<number>();
      if (stock?.length) {
        for (let k = 0; k < items.length; k++) {
          const it = items[k];
          if (!touched.has(it.key) || !it.description.trim()) continue;
          const fields = editedFields.get(it.key);
          if (!fields) continue;
          if (fields.has("description")) {
            const oldDesc = prevDesc.get(it.key);
            if (oldDesc != null && itemKey(oldDesc) === itemKey(it.description)) continue;
            const match = findStockItem(it.description, fields.has("length") ? it.length : "", stock);
            if (match) {
              items[k] = withStockFields(it, match, fields);
              if (!fields.has("price")) stockRows.add(k);
            }
          } else if (fields.has("length") && it.length.trim()) {
            const match = findStockItem(it.description, it.length, stock, true);
            if (match) {
              items[k] = withStockFields(it, match, fields);
              if (!fields.has("price")) stockRows.add(k);
            }
          }
        }
      }
      // A line typed without a price takes the party's price (or inventory price for manual matches); a line emptied is removed.
      const ruleAt = new Set(items.flatMap((it, k) => (touched.has(it.key) && it.description.trim() && it.price == null && it.price_from !== "typed" ? [k] : [])));
      const priced = ruleAt.size ? price(items, quote?.book ?? null, ruleAt, stockRows) : items;
      next.items = priced.filter((it) => !(touched.has(it.key) && isBlankItem(it)));
      if (containers !== cur.containers || next.container_type !== cur.container_type) next.sheets = withContainers(next.sheets, { containers, container_type: next.container_type });
      next.containers = containers;
      return next;
    });
    if (ignored) toast.info("That cell is worked out from the lines (totals, headings): type in the lines.");
    if (editedTitle && titleMarkWords(editedTitle).length) void syncFromTitle(editedTitle);
  };

  const onSheet1PickItem = (a: string, item: PickerItem) => {
    const bind = sheet1.binds.get(a);
    if (!bind || (bind.k !== "item" && bind.k !== "blank") || bind.f !== "description") return;
    commit((cur) => {
      const items = [...cur.items];
      let idx = -1;
      if (bind.k === "item") {
        idx = items.findIndex((i) => i.key === bind.key);
        if (idx < 0) return cur;
        items[idx] = withStockFields({ ...items[idx], description: item.description }, item);
      } else {
        idx = items.length;
        items.push(withStockFields({ ...blankItem(bind.ci), description: item.description }, item));
      }
      const idxSet = new Set([idx]);
      return { ...cur, items: price(items, quote?.book ?? null, idxSet, idxSet) };
    });
  };

  const insertLine = (key: string, below: boolean) =>
    commit((d) => {
      const at = d.items.findIndex((i) => i.key === key);
      if (at < 0) return d;
      const items = [...d.items];
      items.splice(below ? at + 1 : at, 0, blankItem(d.items[at].container));
      return { ...d, items };
    });
  const deleteLine = (key: string) => commit((d) => ({ ...d, items: d.items.filter((i) => i.key !== key) }));
  const setContainers = (containers: LoadingContainer[], items?: (cur: Doc) => KeyedItem[]) =>
    commit((d) => {
      const next = { ...d, containers, items: items ? items(d) : d.items };
      return { ...next, sheets: withContainers(d.sheets, next) };
    });
  const addContainer = () => {
    setContainers([...doc.containers, blankContainer(doc.loading_date ?? "")]);
    setTab(sheet1Tab);
    toast.success("A new container block is at the end of Sheet1: type its date line and lines.");
  };
  const removeContainer = (i: number) => {
    setContainers(
      doc.containers.filter((_, k) => k !== i),
      (d) => d.items.filter((it) => it.container !== i).map((it) => (it.container > i ? { ...it, container: it.container - 1 } : it)),
    );
    setToDelete(null);
  };

  const sheet1Menu = (p: { c: number; r: number }): MenuItem[] => {
    const a = `${String.fromCharCode(65 + p.c)}${p.r}`;
    const bind = sheet1.binds.get(a);
    const out: MenuItem[] = [];
    if (bind?.k === "item") {
      out.push({ label: "Insert line above", run: () => insertLine(bind.key, false) }, { label: "Insert line below", run: () => insertLine(bind.key, true) }, { label: "Delete line", danger: true, run: () => deleteLine(bind.key) });
    }
    const block = sheet1.layout.blocks.findIndex((b) => p.r >= b.dateRow && p.r <= b.totalRow);
    out.push({ label: "Add container block", run: addContainer });
    if (block >= 0 && doc.containers.length > 1) out.push({ label: `Delete container ${doc.containers[block]?.number || block + 1}`, danger: true, run: () => setToDelete(block) });
    return out;
  };
  // The party's previous loading (before this one), worked out, for checking ACT INV's charges against it.
  const prevLoading = defaults?.last ?? null;
  const prevValue = useMemo(() => (prevLoading?.sheets ? evaluate(prevLoading.sheets, [sheet1Virtual(prevLoading)]) : null), [prevLoading]);
  /**
   * A charge of ACT INV selected, its name or its amount (the user, 2026-12-18: "when I select it,
   * show the previous price and the current price, to check the halving", in a small card on the
   * cell's side): the previous loading's amount for its containers, this loading's for its own.
   * Only the charges the containers change (inland, loading, CO, insurance, other charges); not the
   * commission, tax, freight formula or totals ("just the charges").
   */
  const actNote = (a: string): CellNote | null => {
    const m = a.match(/^[BE](\d+)$/);
    if (!m) return null;
    const r = Number(m[1]);
    if (r < 17) return null;
    const act = doc.sheets.sheets.find((sh) => sh.name === ACT);
    const label = String(act?.cells[`B${r}`]?.v ?? "").trim();
    const now = value(ACT, `E${r}`);
    if (!label || typeof now !== "number" || /TOTAL/i.test(label) || !containerCharge(label, act?.cells[`E${r}`])) return null;
    const sign = doc.currency === "USD" ? "$" : "¥";
    const money = (x: number) => `${x < 0 ? "−" : ""}${sign}${fmtMoney(Math.abs(x))}`;
    const n = Math.max(1, doc.containers.length);
    const at = prevLoading?.sheets ? sameChargeRow(prevLoading.sheets, label) : null;
    const before = at != null && prevValue ? prevValue(ACT, `E${at}`) : null;
    const nowRow = { label: `Now · ${n} cont.`, value: money(now), strong: true };
    if (typeof before !== "number" || !prevLoading) return { title: label, rows: [nowRow], foot: "Not on the previous loading" };
    const pn = Math.max(1, prevLoading.containers.length);
    const ref = `${prevLoading.series}${prevLoading.loading_no}`;
    const change = before !== 0 && Math.abs(now - before) > 0.005 ? ((now - before) / Math.abs(before)) * 100 : null;
    return {
      title: label,
      rows: [{ label: `Previous ${ref} · ${pn} cont.`, value: money(before) }, nowRow],
      foot: change == null ? "Same as the previous loading" : `${change > 0 ? "+" : "−"}${Math.abs(change).toFixed(2)}%${pn !== n ? ` (for ${n} instead of ${pn} cont.)` : ""}`,
    };
  };
  const sheet1Info = (a: string) => {
    const bind = sheet1.binds.get(a);
    if (bind?.k === "item") {
      const it = itemByKey.get(bind.key);
      if (!it) return null;
      if (bind.f === "price" || bind.f === "description") {
        const from = priceFromText(it);
        const missing = bind.f === "description" && notInStock(it) ? "Not in the inventory" : "";
        return [missing, from, it.china_price != null ? `China ${fmtNumber(it.china_price, 0, 4)}` : ""].filter(Boolean).join(" · ") || null;
      }
    }
    if (bind?.k === "date") return "Date, container no. and mark: 2026-11-19 TGBU3536857 CA(TAPAN)";
    return null;
  };
  const sheet1Mark = (a: string) => {
    const bind = sheet1.binds.get(a);
    if (bind?.k !== "item" || (bind.f !== "price" && bind.f !== "description")) return false;
    const it = itemByKey.get(bind.key);
    if (!it) return false;
    // The name is red too when the item is not in the inventory (from a file as when typed).
    return bind.f === "description" ? needsPrice(it) || notInStock(it) : needsPrice(it);
  };

  // ---- tabs: + adds a blank sheet (like Excel); added sheets can be renamed and deleted
  const isAdded = (name: string) => name !== SHEET1 && !FILE_SHEETS.includes(name);
  const addSheet = () => {
    if (doc.sheets.sheets.length >= MAX_SHEETS - 1) return toast.info(`A loading file can have at most ${MAX_SHEETS} sheets.`);
    const taken = new Set(tabNames.map((n) => n.toLowerCase()));
    let n = 2;
    while (taken.has(`sheet${n}`)) n++;
    const name = `Sheet${n}`;
    commit((d) => ({ ...d, sheets: { sheets: [...d.sheets.sheets, { name, widths: [], merges: [], cells: {}, rows: 50, cols: 10 }] } }));
    setTab(tabNames.length);
  };
  const renameTab = (i: number, typed: string) => {
    const old = tabNames[i];
    const name = typed.trim();
    if (name === old || !name) return;
    if (!isAdded(old)) return toast.info(`"${old}" keeps its name: it is part of every loading file and other sheets' formulas use it.`);
    if (name.length > 31 || BAD_NAME.test(name)) return toast.error("A sheet name has at most 31 characters and none of : \\ / ? * [ ]");
    if (tabNames.some((t, k) => k !== i && t.toLowerCase() === name.toLowerCase())) return toast.error(`There is already a sheet called "${name}".`);
    // Formulas that point at the sheet follow its new name, as in Excel.
    const esc = old.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/'/g, "''");
    const ref = new RegExp(`(?:'${esc}'|\\b${esc})!`, "g");
    commit((d) => ({
      ...d,
      sheets: {
        sheets: d.sheets.sheets.map((sh) => ({
          ...sh,
          name: sh.name === old ? name : sh.name,
          cells: Object.fromEntries(Object.entries(sh.cells).map(([a, c]) => [a, c.f ? { ...c, f: c.f.replace(ref, `${refName(name)}!`) } : c])),
        })),
      },
    }));
  };
  const deleteTab = (i: number) => {
    const name = tabNames[i];
    if (!isAdded(name)) return toast.info(`"${name}" is part of every loading file.`);
    setSheetToDelete(name);
  };
  const removeSheet = (name: string) => {
    commit((d) => ({ ...d, sheets: { sheets: d.sheets.sheets.filter((sh) => sh.name !== name) } }));
    setTab((t) => Math.max(0, Math.min(t, tabNames.length - 2)));
    setSheetToDelete(null);
  };

  // ---- save / download
  const save = async () => {
    if (busy || reloading) return;
    setBusy("save");
    const res = await saveLoading(id, plain);
    setBusy(null);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(res.message);
    // The loader stays up until the saved loading is back, so nothing typed meanwhile is lost.
    startReload(() => (id ? router.refresh() : router.replace(`/loadings/${res.data.id}`)));
  };
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void saveRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const download = async () => {
    setBusy("xlsx");
    try {
      const [{ buildLoadingWorkbook, loadingFileName }, { downloadBlob }] = await Promise.all([import("@/lib/loading/export-excel"), import("@/lib/quotation/export-columns")]);
      const buffer = await buildLoadingWorkbook({ ...plain, bl_no: blNo }, doc.sheets);
      downloadBlob(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), loadingFileName(plain));
      toast.success("Excel downloaded: Performa, ACT INV, INVOICE, Packing List, C.O and Sheet1.");
    } catch (e) {
      console.error(e);
      toast.error("The Excel file could not be made.");
    } finally {
      setBusy(null);
    }
  };


  // The right side shows Average / Count / Sum of the selected cells, as Excel's status bar
  // (the user, 2026-12-08: in place of "Total CNF").
  const tabsBar = (status: ReactNode) => <ExcelTabs names={tabNames} active={activeTab} onSelect={setTab} onAdd={addSheet} onRename={renameTab} onDelete={deleteTab} right={status} />;
  // While data loads or saves, the whole screen waits (the live rate only spins its button).
  const loader: [string, string?] | null = reloading
    ? ["Saving", "Bringing back the saved loading…"]
    : busy === "save"
      ? ["Saving"]
      : busy === "party"
        ? ["Loading", "The party's last loading and prices…"]
        : busy === "quote"
          ? ["Loading", "The quotation's lines…"]
          : busy === "import"
            ? ["Importing", "Your old loadings from Client Loading Details…"]
            : busy === "file"
            ? ["Reading the file", "The loading file: containers, items and prices…"]
            : busy === "xlsx"
              ? ["Preparing Excel", "Performa, ACT INV, INVOICE, Packing List, C.O and Sheet1…"]
              : null;
  /**
   * The loading's USD -> RMB rate (the user types 6.66 once): ACT INV's freight and USD amount and the
   * INVOICE's unit prices all take it, as the rate is typed into their formulas.
   */
  const setUsdRate = (rate: number) => {
    if (!(rate > 0)) return toast.error("Type the USD → RMB rate (for example 6.66).");
    commit((d) => ({ ...d, usd_rate: rate, sheets: syncSheetLines(withRate(d.sheets, rate), { ...d, usd_rate: rate }, priceRefsRef.current) }));
  };
  const liveUsd = async () => {
    setBusy("rate");
    try {
      setUsdRate((await fetchLiveRate("USD", "CNY")).rate);
    } catch {
      toast.error("No live USD rate right now: type it in the USD → RMB box.");
    } finally {
      setBusy(null);
    }
  };
  /**
   * Sheet2 = Sheet1 in INR, its tab named after the customer (else the party). Typing the RMB -> INR
   * rate or taking today's live rate in the ribbon makes it at once and opens it (the user,
   * 2026-12-08: "when I click it makes it with the customer name"); its box removes it again (the
   * rate stays in `inrDraft`) or brings it back.
   */
  const inrSheet = inrSheetOf(doc.sheets);
  const addInrSheet = (rate: number) => {
    const after = syncInrSheet(doc.sheets, doc, rate);
    const made = inrSheetOf(after);
    commit((d) => ({ ...d, sheets: syncInrSheet(d.sheets, d, rate) }));
    if (made) setTab(sheet1Tab + 1 + after.sheets.filter((s) => !FILE_SHEETS.includes(s.name)).indexOf(made));
    const name = made?.name ?? inrSheetName(doc);
    const unnamed = !doc.customer_name.trim() && !doc.party.trim();
    toast.success(`"${name}": Sheet1's prices in INR at ₹${rate} a yuan.`, unnamed ? { description: "Its tab takes the customer's name once you type the consignee." } : undefined);
  };
  const setInrRate = (rate: number) => {
    if (!(rate > 0)) return toast.error("Type the RMB → INR rate (for example 11.85).");
    setInrDraft(rate);
    if (inrSheet) commit((d) => ({ ...d, sheets: syncInrSheet(d.sheets, d, rate) }));
    else addInrSheet(rate);
  };
  const liveInr = async () => {
    setBusy("inr");
    try {
      setInrRate((await fetchLiveRate("CNY", "INR")).rate);
    } catch {
      toast.error("No live INR rate right now: type it in the RMB → INR box.");
    } finally {
      setBusy(null);
    }
  };
  const toggleInrSheet = async (on: boolean) => {
    if (!on) {
      if (!inrSheet) return;
      // Its tab goes: a tab after it moves one to the left.
      const at = sheet1Tab + 1 + addedSheets.indexOf(inrSheet);
      commit((d) => ({ ...d, sheets: withoutInrSheet(d.sheets) }));
      setTab((t) => (t === at ? sheet1Tab : t > at ? t - 1 : t));
      return;
    }
    if (inrSheet) return;
    let rate = inrDraft;
    if (rate == null) {
      setBusy("inr");
      rate = await fetchLiveRate("CNY", "INR")
        .then((fx) => fx.rate)
        .catch(() => null);
      setBusy(null);
      if (rate == null) return toast.error("No live INR rate right now: type it in the RMB → INR box.");
      setInrDraft(rate);
    }
    addInrSheet(rate);
  };
  // Consignee / Invoice no. at the right end of the ribbon: ACT INV A8 / D8, which the other sheets follow.
  const consigneeNow = String(value(ACT, "A8") ?? "");
  const invoiceNow = String(value(ACT, "D8") ?? "");
  // The consignees of earlier loadings, each once (name and address), with every party that ships to
  // it (newest first). Only real consignees: a loading with none adds nothing (its customer name is
  // often the importer, SKF IRON AND MINING, not a consignee).
  const consignees = useMemo(() => {
    const byText = new Map<string, ConsigneeOption & { parties: string[] }>();
    for (const p of parties) {
      const lines = (p.consignee ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const name = lines[0] ?? "";
      if (!name || !p.party.trim()) continue;
      const key = lines.join(" ").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
      const known = byText.get(key);
      if (known) {
        if (!known.parties.some((x) => x.toUpperCase() === p.party.toUpperCase())) known.parties.push(p.party);
      } else byText.set(key, { name, party: p.party, parties: [p.party], customerName: p.customer_name, consignee: p.consignee });
    }
    return [...byText.values()];
  }, [parties]);
  const setConsignee = (text: string, picked?: CustomerPick, partyHint?: string) => {
    // A consignee of an earlier loading: its party's last loading (sheets, details, prices), as picking the party did.
    const up = text.trim().toUpperCase();
    const known =
      consignees.find((c) => (partyHint ? c.party === partyHint : c.name.toUpperCase() === up || (c.customerName ?? "").toUpperCase() === up || c.parties.some((x) => x.toUpperCase() === up))) ?? null;
    const addrLines = (picked?.address ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const fullText = [text.trim(), ...addrLines].filter(Boolean).join("\n");
    commit((d) => {
      let sheets = setCell(d.sheets, ACT, "A8", { v: text });
      if (picked) {
        sheets = setCell(sheets, ACT, "A9", { v: addrLines[0] ?? "" });
        sheets = setCell(sheets, ACT, "A10", { v: addrLines.slice(1).join(", ") });
      }
      sheets = applyConsigneeToSheets(sheets, sheetConsigneeText(sheets, fullText), !picked);
      return {
        ...d,
        // A consignee several parties ship to keeps this loading's party when it is one of them.
        party: known?.parties.some((x) => x.toUpperCase() === d.party.trim().toUpperCase()) ? d.party : known?.party || partyHint || (!d.party.trim() ? text.trim() : d.party),
        customer_name: picked?.name || known?.customerName || text.trim() || d.customer_name,
        consignee: fullText || d.consignee,
        sheets,
      };
    });
    if (known && known.party.trim().toLowerCase() !== doc.party.trim().toLowerCase()) void pickParty(known.party);
    else if (!doc.party.trim() && !known) partyRef.current = text.trim().toLowerCase();
  };
  const setInvoiceNo = (text: string) => commit((d) => ({ ...d, sheets: setCell(d.sheets, ACT, "D8", { v: text }) }));
  // The shipping company on the letterhead (A1/A2 of Performa, ACT INV, INVOICE, Packing List): the one whose name is there.
  const headKey = companyKey(letterheadName(doc.sheets));
  const companyId = companies.find((c) => companyKey(c.name) === headKey)?.id ?? null;
  const setCompany = (c: ShippingCompanyPick) => {
    commit((d) => ({ ...d, sheets: withShippingCompany(d.sheets, c) }));
    toast.success(`${c.name} is on the top of Performa, ACT INV, INVOICE and the Packing List.`);
  };
  const ribbonFields = (
    <LoadingRibbonFields
      consignee={consigneeNow}
      invoiceNo={invoiceNow}
      consignees={consignees}
      onConsignee={setConsignee}
      onInvoiceNo={setInvoiceNo}
      usdRate={rateOf(doc.sheets) ?? doc.usd_rate}
      onUsdRate={setUsdRate}
      onLiveUsd={liveUsd}
      liveUsdBusy={busy === "rate"}
      inrRate={inrRateOf(doc.sheets) ?? inrDraft}
      onInrRate={setInrRate}
      onLiveInr={liveInr}
      liveInrBusy={busy === "inr"}
      inrSheet={inrSheet ? inrSheet.name : null}
      onInrSheet={toggleInrSheet}
      inrSheetFor={inrSheetName(doc)}
      companies={companies}
      companyId={companyId}
      onCompany={setCompany}
      increase={
        !onSheet1 && tabNames[activeTab] === "INVOICE"
          ? { auto: invoicePrices.average * 100, value: doc.increase_pct, onCommit: (v) => commit((d) => (d.increase_pct === v ? d : { ...d, increase_pct: v })) }
          : undefined
      }
    />
  );
  const invoiceSheet = onSheet1 ? null : (doc.sheets.sheets.find((sh) => sh.name === tabNames[activeTab]) ?? null);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="mr-auto min-w-0">
          <h1 className="flex min-w-0 items-baseline gap-2 text-xl font-semibold text-slate-900">
            {naming != null ? (
              <input
                autoFocus
                aria-label="Loading name"
                value={naming}
                onChange={(e) => setNaming(e.target.value.toUpperCase())}
                onFocus={(e) => e.target.select()}
                onBlur={() => applyName(naming)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") applyName(naming);
                  else if (e.key === "Escape") setNaming(null);
                }}
                className="w-44 rounded-md border border-brand-400 bg-white px-2 py-0.5 text-xl font-semibold uppercase outline-none ring-2 ring-brand-100"
              />
            ) : (
              // Renamed on a double-click (the user, 2026-12-08); a single click does nothing.
              <button
                type="button"
                onDoubleClick={() => setNaming(loadingCode(doc))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === "F2") {
                    e.preventDefault();
                    setNaming(loadingCode(doc));
                  }
                }}
                title="Double-click to rename: FPP300, or another series"
                className="-mx-1 select-none rounded-md px-1 hover:bg-slate-100"
              >
                {loadingCode(doc)}
              </button>
            )}
            {doc.party ? <span className="truncate text-base font-normal text-slate-500">· {doc.party}</span> : null}
          </h1>
        </div>
        <Button variant="outline" onClick={() => setChinaOpen(true)} loading={busy === "file"} data-shortcut="l" aria-keyshortcuts="L" title="Read the China team's loading file (Excel, .ods, CSV, PDF or a photo / screenshot): drop it in the window, choose it or paste a screenshot">
          <Upload /> China loading file
        </Button>
        <ChinaFileDialog open={chinaOpen} onClose={() => setChinaOpen(false)} onFiles={onChinaFiles} />
        <AddQuotationButton onFiles={onQuotationFiles} busy={busy === "quote"} />
        <Button variant="outline" onClick={addContainer} data-shortcut="c" aria-keyshortcuts="C" title="Add a container: a new block (date line, items, totals) at the end of Sheet1">
          <Container /> Add container
        </Button>
        <Button variant="excel" onClick={download} loading={busy === "xlsx"} data-shortcut="e" aria-keyshortcuts="E" title="Performa, ACT INV, INVOICE, Packing List, C.O and Sheet1 in one file">
          <FileSpreadsheet /> Excel
        </Button>
        <Button onClick={save} loading={busy === "save"} data-shortcut="s" aria-keyshortcuts="S" title="Save (Ctrl+S)">
          <Save /> Save
        </Button>
      </div>


      {/* The workbook first, one full screen high, like Excel */}
      <section className="h-[calc(100dvh-7.5rem)] min-h-[480px]">
        {invoiceSheet ? (
          <WorkbookGrid
            key={invoiceSheet.name}
            sheet={invoiceSheet}
            value={(a) => value(invoiceSheet.name, a)}
            showFormula={(f) => resolveNames(f, virtual)}
            storeFormula={(f) => unresolveNames(f, virtual)}
            onCells={(changes) =>
              commit((d) => {
                let sheets = d.sheets;
                for (const [a, cell] of Object.entries(changes)) sheets = setCell(sheets, invoiceSheet.name, a, cell);
                sheets = growTableSheet(sheets, invoiceSheet.name, changes);
                return { ...d, sheets };
              })
            }
            onChange={(change) => commit((d) => ({ ...d, sheets: change(d.sheets) }))}
            locked={lockedArea(invoiceSheet.name)}
            onUndo={undo}
            onRedo={redo}
            canUndo={history.past.length > 0}
            canRedo={history.future.length > 0}
            tabs={tabsBar}
            ribbonExtra={ribbonFields}
            refCols={invoiceSheet.name === "INVOICE" && invoiceRows.size ? invoiceRefCols : undefined}
            note={invoiceSheet.name === ACT ? actNote : undefined}
            fill
          />
        ) : (
          <WorkbookGrid
            key={SHEET1}
            sheet={sheet1.sheet}
            value={(a) => sheet1Value(SHEET1, a)}
            showFormula={(f) => f}
            storeFormula={(f) => f}
            onCells={onSheet1Cells}
            suggestAt={(a) => {
              const b = sheet1.binds.get(a);
              return (b?.k === "item" || b?.k === "blank") && b.f === "description";
            }}
            onPickItem={onSheet1PickItem}
            suggestNextCol={3}
            menu={sheet1Menu}
            mark={sheet1Mark}
            info={sheet1Info}
            refCols={sheet1RefCols}
            onMoveRefCol={moveRefCol}
            onUndo={undo}
            onRedo={redo}
            canUndo={history.past.length > 0}
            canRedo={history.future.length > 0}
            tabs={tabsBar}
            ribbonExtra={ribbonFields}
            fill
          />
        )}
      </section>


      {loader ? <LoadingOverlay label={loader[0]} detail={loader[1]} /> : null}
      <ConfirmDialog
        open={askImport != null}
        title="Bring in your old loadings first?"
        message={
          <>
            No loading is saved in the panel yet, so this customer&apos;s last loading (consignee, letterhead, charges and prices) can&apos;t be copied. Import the{" "}
            <b>{askImport?.count ?? 0} old loadings</b> from <b>Client Loading Details</b> now? It takes a few seconds and is needed only once.
          </>
        }
        confirmLabel="Import and continue"
        tone="primary"
        onConfirm={() => askImport?.answer(true)}
        onClose={() => askImport?.answer(false)}
      />
      <ConfirmDialog
        open={toDelete != null}
        title={`Delete container ${toDelete != null ? doc.containers[toDelete]?.number || toDelete + 1 : ""}?`}
        message="Its block and lines are removed from Sheet1."
        confirmLabel="Delete container"
        onConfirm={() => toDelete != null && removeContainer(toDelete)}
        onClose={() => setToDelete(null)}
      />
      <ConfirmDialog
        open={sheetToDelete != null}
        title={`Delete sheet "${sheetToDelete ?? ""}"?`}
        message="Everything typed on it goes. Formulas on other sheets that use it show #REF!."
        confirmLabel="Delete sheet"
        onConfirm={() => sheetToDelete != null && removeSheet(sheetToDelete)}
        onClose={() => setSheetToDelete(null)}
      />
    </div>
  );
}
