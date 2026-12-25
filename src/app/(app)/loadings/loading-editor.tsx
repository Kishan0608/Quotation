"use client";

import { loadCustomerPriceHistory } from "@/app/(app)/quotations/actions";
import { CircleCheck, Container, FileSpreadsheet, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { fetchLiveRate } from "@/components/quotation/exchange-rate";
import { newKey } from "@/components/quotation/line-utils";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { keepPageAs } from "@/components/ui/fresh-page";
import { LoadingOverlay } from "@/components/ui/loading-overlay";
import { SaveState } from "@/components/ui/save-state";
import type { PriceRefEntry } from "@/lib/data/quotations";
import { fmtMoney, fmtNumber, parseNumber } from "@/lib/format";
import { invoiceNoFor } from "@/lib/loading/calc";
import { useAutosave } from "@/lib/use-autosave";
import { applyConsigneeToSheets, clientInDetails, consigneeOnSheets, sameCompany, withConsigneeAddress } from "@/lib/loading/consignee";
import { customerConsigneeText, priceLines, sheetsFrom, withLastDetails, withLoadingFile } from "@/lib/loading/from-file";
import { codeInTitle, loadingCode, parseLoadingCode, shortRef, titleWithCode } from "@/lib/loading/code";
import { blankContainer, lengthsFor, titleMarkWords } from "@/lib/loading/defaults";
import { ACT, buildInvoiceSheets, containerCharge, growTableSheet, invoiceLineRows, lockedArea, sameChargeRow, letterheadName, rateOf, syncSheetLines, takesGoodsValue, withContainers, withoutPanelLines, withoutRateCell, withRate, withShippingCompany } from "@/lib/loading/invoice-sheets";
import type { LoadingFileRead } from "@/lib/loading/read-file";
import { checkNote } from "@/lib/loading/scan-check";
import { inrRateOf, inrSheetName, inrSheetOf, syncInrSheet, withoutInrSheet } from "@/lib/loading/sheet2";
import { clientLength, itemKey, keepsChinaLengths, keptLength, priceBook, type PriceBook } from "@/lib/loading/prices";
import { englishText } from "@/lib/loading/english";
import { buildSheet1, SHEET1_FIELDS, sheet1Layout, sheet1Virtual, type ItemField } from "@/lib/loading/sheet1";
import { isBlankItem, needsPrice, priceFromText, type KeyedItem } from "@/lib/loading/sheet-lines";
import { fillThickness, findStockItem } from "@/lib/loading/thickness";
import type { CustomerPick } from "@/lib/customers/schema";
import { companyKey, type ShippingCompanyPick } from "@/lib/shipping/schema";
import { invoiceLines, priceRefFor, withFinalPrices, type PriceRefs } from "@/lib/loading/invoice-lines";
import type { PickerItem } from "@/lib/inventory/types";
import type { LoadingContainer, LoadingDoc, LoadingItem } from "@/lib/loading/types";
import { evaluate, evaluateFormula, parseAddr, resolveNames, unresolveNames, type VirtualSheet, type WbCell, type Workbook } from "@/lib/loading/workbook";
import { importOldLoadingsFromDisk, loadingStart, loadPartyDefaults, oldLoadingsOnDisk, saveLoading, setLoadingVerified, type PartyDefaults } from "./actions";
import { ChinaFileDialog } from "./china-file-dialog";
import { AddQuotationButton } from "./quotation-pick";
import { LoadingRibbonFields, type ConsigneeOption } from "./ribbon-fields";
import { ExcelTabs, WorkbookGrid, type CellNote, type MenuItem } from "./workbook-grid";

type Party = { party: string; title: string; customer_name: string; consignee: string };
type PriceRefEntryLike = { price: number; ref?: string | null; date?: string | null };
/** `verifiedAt`: when it was ticked Verified, null not yet. */
type Props = { id: string | null; initial: LoadingDoc; parties: Party[]; companies?: ShippingCompanyPick[]; verifiedAt?: string | null };

/** The loading while it is edited: items keyed to their rows on Sheet1, and its invoice sheets. */
/** `line_pct`: a line's own % typed in its Diff % (by line key), saved in sheets.linePct. */
type Doc = Omit<LoadingDoc, "items" | "sheets"> & { items: KeyedItem[]; sheets: Workbook; line_pct: Record<string, number> };
type Snapshot = Pick<Doc, "items" | "containers" | "sheets" | "title" | "client_info" | "client_info_2" | "shipping_line" | "container_type" | "line_pct">;

const SHEET1 = "Sheet1";
/** The sheets of the user's loading files; any other sheet is one the user added with the + tab. */
const FILE_SHEETS = ["Performa", "ACT INV", "INVOICE", "Packing List", "C.O"];
const MAX_SHEETS = 20;
const BAD_NAME = /[:\\/?*[\]]/;
/** A sheet name as formulas write it: 'My sheet'!A1 when it has more than letters / digits. */
const refName = (name: string) => (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);
const withKeys = (items: LoadingItem[]): KeyedItem[] => items.map((i) => ({ ...i, key: newKey() }));
const stripKeys = ({ line_pct, ...d }: Doc): LoadingDoc => ({
  ...d,
  // The lines' own % go with the sheets (no column of their own).
  sheets: { ...d.sheets, increasePct: undefined, linePct: Object.keys(line_pct).length ? line_pct : undefined },
  items: d.items
    .filter((i) => !isBlankItem(i))
    .map((i) => {
      const { key, ...rest } = i;
      void key;
      return rest;
    }),
});
const blankItem = (container: number): KeyedItem => ({ key: newKey(), description: "", weight_kg: null, price: null, qty: null, length: "", actual_weight: "", container });
const snapshot = (d: Doc): Snapshot => ({ items: d.items, containers: d.containers, sheets: d.sheets, title: d.title, client_info: d.client_info, client_info_2: d.client_info_2, shipping_line: d.shipping_line, container_type: d.container_type, line_pct: d.line_pct });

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
/** Sheet1's RMB/PCS at the final prices (the uploaded price kept as the list price). */
const priced = (d: Doc, refs: PriceRefs): Doc => {
  const items = withFinalPrices(d.items, sheet1Layout(d), refs, null, d.line_pct);
  return items === d.items ? d : { ...d, items };
};
const cellValue = (wb: Workbook, sheetName: string, a: string) => wb.sheets.find((s) => s.name === sheetName)?.cells[a]?.v;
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

export function LoadingEditor({ id: openedId, initial, parties, companies = [], verifiedAt }: Props) {
  /** A new loading's id after its first save: the page stays as it is (the user, 2026-12-25: "like a google sheet"). */
  const [madeId, setMadeId] = useState<string | null>(null);
  const id = openedId ?? madeId;
  const router = useRouter();
  // A "1 USD = RMB" rate cell from before goes: its rate is typed into the formulas, as on the user's files.
  // A saved loading opens with no item lines on the INVOICE / Packing List (the user, 2026-12-08:
  // lines the panel wrote there before are cleared) and the INVOICE's USD Amount showing ACT INV's.
  const [doc, setDoc] = useState<Doc>(() => ({
    ...initial,
    items: withKeys(initial.items),
    // A consignee that has only its name gets the address of the client's details on Sheet1 (2026-12-25).
    sheets: withConsigneeAddress(withoutPanelLines(withoutRateCell(initial.sheets ?? buildInvoiceSheets(initial), initial.usd_rate)), { clientInfo: initial.client_info }),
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
    setDoc((d) => {
      const p = priced(d, priceRefs);
      return { ...p, sheets: syncSheetLines(p.sheets, p, priceRefs) };
    });
  }
  // Beside the INVOICE on the screen (not in the download): how each line's unit price (the final RMB price) was found.
  const invoicePrices = useMemo(() => {
    const { lines: invLines, average, used } = invoiceLines(sheet1.layout, priceRefs, null, doc.line_pct);
    return { byRow: new Map(invLines.map((l) => [l.rows[0], l])), average, used };
  }, [sheet1.layout, priceRefs, doc.line_pct]);
  const invoiceRows = useMemo(() => invoiceLineRows(doc.sheets), [doc.sheets]);
  const sheet1RefCols = useMemo(() => {
    const heads = new Set(sheet1.layout.blocks.map((b) => b.headRow));
    const lookup = (map: Map<string, PriceRefEntry> | undefined, r: number) => {
      if (!map?.size) return null;
      const b = sheet1.binds.get(`A${r}`);
      if (!b || b.k !== "item") return null;
      const it = itemByKey.get(b.key);
      if (!it?.description.trim()) return null;
      const hit = priceRefFor(map, it, it.list_price ?? it.price);
      if (!hit) return null;
      // Only the price and the quotation's number; the whole name shows under the mouse.
      const no = shortRef(hit.ref ?? "");
      const text = no ? `¥${fmtMoney(hit.price)} (${no})` : `¥${fmtMoney(hit.price)}`;
      const title = [hit.ref, `¥${fmtMoney(hit.price)}`, hit.date].filter(Boolean).join(" · ");
      return { text, title };
    };
    // After the sheet's own columns (after the file's client / shipping block when it has one), or
    // where the user dragged them to compare the rates (2026-12-07; only on the screen, until reload).
    const end = sheet1.sheet.cols;
    // Both columns always stand there (the user, 2026-12-25); a cell has a price only when it is certain.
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

  /** Changes made by the user so far: each new one is saved by itself (useAutosave). */
  const [edits, setEdits] = useState(0);

  /** A change that Ctrl+Z can undo. */
  const commit = useCallback((change: (d: Doc) => Doc) => {
    setEdits((n) => n + 1);
    setDoc((d) => {
      let next = change(d);
      if (next !== d) {
        // Items, containers or a line's % changed: Sheet1's prices are the final ones again.
        if (next.items !== d.items || next.containers !== d.containers || next.line_pct !== d.line_pct) next = priced(next, priceRefsRef.current);
        if (next.items !== d.items || next.containers !== d.containers) {
          next = { ...next, sheets: syncInrSheet(syncSheetLines(next.sheets, next, priceRefsRef.current), next) };
        } else if (next.line_pct !== d.line_pct) {
          // A line's own %: its price on the INVOICE follows it.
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
      p ? { text: shortRef(p.ref ?? "") ? `¥${fmtMoney(p.price)} (${shortRef(p.ref ?? "")})` : `¥${fmtMoney(p.price)}`, title: [p.ref, p.date].filter(Boolean).join(" · ") || undefined } : null;
    const pct = `${(invoicePrices.used * 100).toFixed(2)}%`;
    const FROM = {
      quote: "the quotation",
      prev: "the previous loading",
      average: `the list price + the average difference (${pct})`,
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
        // A typed % takes over from a unit price typed before: back to the list price to work from.
        const items = d.items.map((it) => (it.price_from === "typed" && itemKey(it.description, it.length) === key ? { ...it, price: it.list_price ?? it.price, price_from: "file" as const } : it));
        return { ...d, line_pct, items };
      });
    };
    const diffCell = (r: number) => {
      const l = lineAt(r);
      const d = l?.diff;
      if (d == null || !l) return null;
      const text = `${d >= 0 ? "+" : ""}${(d * 100).toFixed(2)}%`;
      const title = `Unit price ¥${fmtMoney(l.final ?? 0)} against the list price${l.from ? `, from ${FROM[l.from]}` : ""}`;
      // Every line's Diff % can be typed (2026-12-19), its unit price follows.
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
  }, [invoiceRows, invoicePrices, doc.line_pct, commit]);
  const undo = () => {
    const prev = history.past[history.past.length - 1];
    if (!prev) return;
    setHistory((h) => ({ past: h.past.slice(0, -1), future: [snapshot(doc), ...h.future] }));
    setDoc((d) => ({ ...d, ...prev }));
    setEdits((n) => n + 1);
  };
  const redo = () => {
    const next = history.future[0];
    if (!next) return;
    setHistory((h) => ({ past: [...h.past, snapshot(doc)], future: h.future.slice(1) }));
    setDoc((d) => ({ ...d, ...next }));
    setEdits((n) => n + 1);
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

  const price = priceLines;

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

  // The client's own previous quotations and loadings per item (beside Sheet1, never exported; the final prices use them).
  const histCompanies = [doc.customer_name, String(cellValue(doc.sheets, ACT, "A8") ?? "")].map((n) => n.trim().slice(0, 200)).filter(Boolean).join("\n");
  const histParty = doc.party.trim().slice(0, 120);
  const histBefore = doc.loading_no;
  const histDate = /^\d{4}-\d{2}-\d{2}$/.test(doc.loading_date ?? "") ? doc.loading_date : null;
  const histKey = histCompanies || histParty ? JSON.stringify([histCompanies, histParty, histBefore, histDate]) : "";
  /** The client the prices on the screen were read for; until they are, the automatic save waits. */
  const [histFor, setHistFor] = useState("");
  const histShown = useRef("");
  useEffect(() => {
    let stale = false;
    const timer = setTimeout(async () => {
      // Prices from before this loading only: earlier shipments, quotations up to its date.
      const res = histKey
        ? await loadCustomerPriceHistory({ companies: histCompanies.split("\n").filter(Boolean), party: histParty, exceptLoadingId: id, beforeLoadingNo: histBefore || null, onOrBefore: histDate }).catch(() => null)
        : null;
      if (stale) return;
      if (res?.ok) setPriceHistory({ quotes: new Map(res.data.quotes), loadings: new Map(res.data.loadings) });
      // Not read: another client's prices never stay on the screen.
      else if (histShown.current !== histKey) setPriceHistory(null);
      histShown.current = histKey;
      setHistFor(histKey);
    }, 150);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [histKey, histCompanies, histParty, id, histBefore, histDate]);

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
        next = withLastDetails(next, d.last, d.partyNextNo);
        next.sheets = withConsigneeAddress(sheetsFrom(d.last, next), { clientInfo: next.client_info });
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
      const [{ readLoadingFiles }, { readInvoiceWorkbookSheets, readLoadingWorkbook }, { mergeLoadingSheets, newestVersions }] = await Promise.all([
        import("@/lib/loading/read-file"),
        import("@/lib/loading/read-workbook"),
        import("@/lib/loading/merge-sheets"),
      ]);
      // Several files at once (the user, 2026-12-07): pictures / PDFs are pages of one list, other
      // files add their containers; the first file with them gives the name and client details.
      const { reads, failed } = await readLoadingFiles(files, "loading");
      const found = reads.map((r) => ({ r, sheet: readLoadingWorkbook(r.wb) }));
      const tables = found.flatMap((x) => (x.sheet ? [{ r: x.r, sheet: x.sheet }] : []));
      // A file and its REVISED one: only the newest, or the goods would count twice.
      const { kept, older } = newestVersions(tables.map((x) => ({ name: x.r.label, sheet: x.sheet, modified: files.find((f) => f.name === x.r.label)?.lastModified })));
      const withTable = kept.map((k) => tables[k]);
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
      const upperConsignee = consigneeOnSheets(doc.sheets, doc.consignee);
      const fileConsignee = fileSheets ? consigneeOnSheets(fileSheets, "") : "";
      const fileCustName = clientInDetails(sheet.clientInfo.join("\n")) || fileConsignee.split(/\r?\n/)[0] || "";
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
      const d = party ? await defaultsFor(party, id, loadingNo) : null;
      partyRef.current = party.trim().toLowerCase();
      setDefaults(d);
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
      commit((cur) =>
        withLoadingFile<KeyedItem, Doc>(cur, {
          sheet,
          fileSheets,
          items,
          containers,
          party,
          partyFromFile: Boolean(fileParty),
          loadingNo,
          series,
          last: d?.last ?? null,
          partyNextNo: d?.partyNextNo,
          customer: matchedCust,
          isNew: !id,
          refs: priceRefsRef.current,
          inr,
        }),
      );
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
      leftOutNote([...failed, ...noTable, ...skipped.map((k) => ({ name: withTable[k].r.label, why: "the same as another file" })), ...older.map((o) => ({ name: tables[o.index].r.label, why: `an older version of ${tables[o.by].r.label}` }))]);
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
      const upper = consigneeOnSheets(cur.sheets, cur.consignee);
      if (upper) return cur.party ? cur : { ...cur, party: mark, customer_name: cur.customer_name || foundCust.name };
      filled = true;
      return {
        ...cur,
        party: cur.party || mark,
        customer_name: cur.customer_name || foundCust.name,
        consignee: text,
        sheets: withConsigneeAddress(applyConsigneeToSheets(cur.sheets, text, true), { clientInfo: cur.client_info }),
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
    // Sheet1's column widths stay when the container keeping them goes.
    const widths = doc.containers.find((c) => c.col_widths)?.col_widths;
    setContainers(
      doc.containers.filter((_, k) => k !== i).map((c, k) => (k === 0 && widths ? { ...c, col_widths: widths } : c)),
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
    const m = a.match(/^E(\d+)$/); // the amount only, not the name (2026-12-19)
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
  /**
   * Sheet1's price selected (the user, 2026-12-18): a card with the list price uploaded, the final
   * price in the cell and the difference between them in % and in RMB.
   */
  const sheet1Note = (a: string): CellNote | null => {
    const bind = sheet1.binds.get(a);
    if (bind?.k !== "item" || bind.f !== "price") return null;
    const it = itemByKey.get(bind.key);
    if (!it?.description.trim() || it.price == null) return null;
    const list = it.list_price ?? null;
    const rows = [
      ...(list != null ? [{ label: "List price (uploaded)", value: `¥${fmtMoney(list)}` }] : []),
      { label: it.price_from === "typed" ? "Final price (typed)" : "Final price", value: `¥${fmtMoney(it.price)}`, strong: true },
    ];
    if (list == null || !(list > 0)) return { title: englishText(it.description), rows, foot: "No list price uploaded" };
    const diff = it.price - list;
    const pct = (diff / list) * 100;
    const sign = (x: number) => (x > 0 ? "+" : x < 0 ? "−" : "");
    return { title: englishText(it.description), rows, foot: `Difference ${sign(diff)}¥${fmtMoney(Math.abs(diff))} · ${sign(pct)}${Math.abs(pct).toFixed(2)}%` };
  };
  const sheet1Info = (a: string) => {
    const bind = sheet1.binds.get(a);
    if (bind?.k === "item") {
      const it = itemByKey.get(bind.key);
      if (!it) return null;
      // The price has its card beside the cell (sheet1Note), nothing up here.
      if (bind.f === "price") return null;
      if (bind.f === "description") {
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
  /** The loading's id once saved (a new one gets it with its first save). */
  const savedId = useRef(id);
  // A new loading is saved once it has an item.
  const canSave = Boolean(id) || doc.items.some((i) => !isBlankItem(i) && i.description.trim() !== "");
  const adopt = (newId: string) => {
    if (id) return;
    setMadeId(newId);
    keepPageAs(newId);
  };
  const autosave = useAutosave({
    edits,
    ready: canSave,
    hold: busy != null || reloading || histFor !== histKey,
    send: async () => {
      const res = await saveLoading(savedId.current, plain);
      if (res.ok) savedId.current = res.data.id;
      return res;
    },
    onSaved: (res) => adopt(res.data.id),
  });
  const save = async () => {
    if (busy || reloading || !canSave) return;
    const res = await autosave.run();
    if (!res?.ok) {
      toast.error(res ? res.error : "Could not save: no connection to the server.");
      return;
    }
    adopt(res.data.id);
  };
  /**
   * Verified ticked (the user, 2026-12-25): the loading is saved as it is on the screen, then the next
   * one still to check opens by itself (321, then 322 ...). Changed after that, the button is Verify
   * again, so the click saves and never takes the tick off. Ticked off, it stays open.
   */
  const [verifiedEdits, setVerifiedEdits] = useState(0);
  const isVerified = Boolean(verifiedAt) && edits === verifiedEdits;
  const verify = async () => {
    if (busy || reloading) return;
    if (!canSave) return void toast.error("Add an item first: upload the China loading file or type one on Sheet1.");
    setBusy("save");
    const saved = await autosave.run();
    if (!saved?.ok) {
      setBusy(null);
      toast.error(saved ? saved.error : "Could not save: no connection to the server.");
      return;
    }
    adopt(saved.data.id);
    const res = await setLoadingVerified(saved.data.id, !isVerified);
    setBusy(null);
    if (!res.ok) toast.error(res.error);
    else {
      const { next, left } = res.data;
      setVerifiedEdits(edits);
      toast.success(res.message, isVerified ? undefined : { description: next ? `${next.name} is next. ${left} left to verify.` : "Every loading is verified." });
      if (next) return startReload(() => router.push(`/loadings/${next.id}`));
    }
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
    ? ["Loading", "Opening the loading…"]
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
      // The address: the customer list's, else the earlier loading's of this consignee, else the
      // client's details on Sheet1. Another company's address never stays under the new name.
      const knownLines = (known?.consignee ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const knownAddress = sameCompany(knownLines[0] ?? "", text) ? knownLines.slice(1) : [];
      const same = sameCompany(text, String(cellValue(d.sheets, ACT, "A8") ?? ""));
      const address = addrLines.length ? addrLines : knownAddress;
      let sheets = same && !address.length ? setCell(d.sheets, ACT, "A8", { v: text }) : applyConsigneeToSheets(d.sheets, [text.trim(), ...address].join("\n"));
      sheets = withConsigneeAddress(sheets, { clientInfo: d.client_info });
      return {
        ...d,
        // A consignee several parties ship to keeps this loading's party when it is one of them.
        party: known?.parties.some((x) => x.toUpperCase() === d.party.trim().toUpperCase()) ? d.party : known?.party || partyHint || (!d.party.trim() ? text.trim() : d.party),
        customer_name: picked?.name || known?.customerName || text.trim() || d.customer_name,
        consignee: consigneeOnSheets(sheets, fullText || d.consignee),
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
        <SaveState status={autosave.status === "idle" && id ? "saved" : autosave.status} error={autosave.error} />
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
        {/* No Save button (the user, 2026-12-25): it saves by itself, and Verify is the final save. */}
        <Button
          variant={isVerified ? "outline" : "primary"}
          onClick={verify}
          loading={busy === "save"}
          aria-pressed={isVerified}
          title={isVerified ? "Saved and checked. Click to mark it not verified" : "Save it, mark it verified and open the next one to check"}
          className={isVerified ? "border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100" : undefined}
        >
          <CircleCheck /> {isVerified ? "Verified" : "Verify"}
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
            onCells={(changes0) =>
              commit((d) => {
                // The INVOICE's UNIT PRICE typed on a line (2026-12-19): that line's price, on Sheet1 too;
                // its Diff % follows. The cell itself is written again by the sync.
                let changes = changes0;
                let items = d.items;
                let line_pct = d.line_pct;
                if (invoiceSheet.name === "INVOICE") {
                  const inv = d.sheets.sheets.find((sh) => sh.name === "INVOICE");
                  const first = Math.min(...invoiceRows.keys());
                  const priceCol = inv ? ["C", "D", "E", "F"].find((c) => [first - 1, first - 2].some((r) => /PRICE|RATE/i.test(String(inv.cells[`${c}${r}`]?.v ?? "")))) : undefined;
                  const rest: typeof changes0 = {};
                  for (const [a, cell] of Object.entries(changes0)) {
                    const m = a.match(/^([A-Z]+)(\d+)$/);
                    const s1 = m && m[1] === priceCol ? invoiceRows.get(Number(m[2])) : undefined;
                    const line = s1 != null ? invoicePrices.byRow.get(s1) : undefined;
                    const n = cell?.v != null && cell.v !== "" ? Number(String(cell.v).replace(/,/g, "")) : NaN;
                    if (!line || !Number.isFinite(n) || n <= 0) {
                      rest[a] = cell;
                      continue;
                    }
                    items = items.map((it) => (itemKey(it.description, it.length) === line.key ? { ...it, list_price: it.list_price ?? it.price, price: Math.round(n * 1e4) / 1e4, price_from: "typed" as const } : it));
                    if (line.key in line_pct) {
                      line_pct = { ...line_pct };
                      delete line_pct[line.key];
                    }
                  }
                  changes = rest;
                }
                let sheets = d.sheets;
                for (const [a, cell] of Object.entries(changes)) sheets = setCell(sheets, invoiceSheet.name, a, cell);
                sheets = growTableSheet(sheets, invoiceSheet.name, changes);
                return { ...d, sheets, items, line_pct };
              })
            }
            onChange={(change) => commit((d) => ({ ...d, sheets: change(d.sheets) }))}
            onWidths={(changed) =>
              commit((d) => ({
                ...d,
                sheets: {
                  ...d.sheets,
                  sheets: d.sheets.sheets.map((sh) => {
                    if (sh.name !== invoiceSheet.name) return sh;
                    const widths = [...sh.widths];
                    for (const [c, w] of Object.entries(changed)) {
                      while (widths.length <= Number(c)) widths.push(9.1);
                      widths[Number(c)] = w;
                    }
                    return { ...sh, widths };
                  }),
                },
              }))
            }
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
            note={sheet1Note}
            refCols={sheet1RefCols}
            onMoveRefCol={moveRefCol}
            onWidths={(changed) =>
              commit((d) => {
                const list = d.containers.length ? d.containers : [blankContainer(d.loading_date ?? "")];
                const now = list.find((c) => c.col_widths)?.col_widths;
                return { ...d, containers: list.map((c, i) => (i === 0 ? { ...c, col_widths: { ...now, ...changed } } : c)) };
              })
            }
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
