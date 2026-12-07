"use client";

import { loadCustomerPriceHistory } from "@/app/(app)/quotations/actions";
import { Container, FileSpreadsheet, Save, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { fetchLiveRate } from "@/components/quotation/exchange-rate";
import { newKey } from "@/components/quotation/line-utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { LoadingOverlay } from "@/components/ui/loading-overlay";
import type { PriceRefEntry } from "@/lib/data/quotations";
import { loadXlsx } from "@/lib/excel-load";
import { fmtMoney, fmtNumber, parseNumber } from "@/lib/format";
import { invoiceNoFor } from "@/lib/loading/calc";
import { codeInTitle, loadingCode, parseLoadingCode, titleWithCode } from "@/lib/loading/code";
import { blankContainer, lengthsFor, shipmentOrdinal, titleMarkWords, withPartyDetails } from "@/lib/loading/defaults";
import { ACT, buildInvoiceSheets, growTableSheet, lockedArea, nextInvoiceSheets, rateOf, readActInv, syncSheetLines, withContainers, withoutRateCell, withRate } from "@/lib/loading/invoice-sheets";
import { inrRateOf, inrSheetOf, syncInrSheet } from "@/lib/loading/sheet2";
import { applyClientPrices, clientLength, itemKey, keepsChinaLengths, priceBook, type PriceBook } from "@/lib/loading/prices";
import { buildSheet1, SHEET1_FIELDS, type ItemField } from "@/lib/loading/sheet1";
import { isBlankItem, needsPrice, priceFromText, type KeyedItem } from "@/lib/loading/sheet-lines";
import { fillThickness, findStockItem } from "@/lib/loading/thickness";
import type { CustomerPick } from "@/lib/customers/schema";
import type { PickerItem } from "@/lib/inventory/types";
import type { LoadingContainer, LoadingDoc, LoadingItem } from "@/lib/loading/types";
import { evaluate, evaluateFormula, parseAddr, resolveNames, unresolveNames, type VirtualSheet, type WbCell, type Workbook } from "@/lib/loading/workbook";
import { importOldLoadingsFromDisk, loadingStart, loadPartyDefaults, oldLoadingsOnDisk, quotationForLoading, saveLoading, type PartyDefaults, type QuotationPick } from "./actions";
import { QuotationPicker } from "./quotation-pick";
import { LoadingRibbonFields, type ConsigneeOption } from "./ribbon-fields";
import { ExcelTabs, WorkbookGrid, type MenuItem } from "./workbook-grid";

type Party = { party: string; title: string; customer_name: string; consignee: string };
type Props = { id: string | null; initial: LoadingDoc; parties: Party[]; stats?: { totalLoadings: number; totalContainers: number; partyNo?: number | null } };

/** The loading while it is edited: items keyed to their rows on Sheet1, and its invoice sheets. */
type Doc = Omit<LoadingDoc, "items" | "sheets"> & { items: KeyedItem[]; sheets: Workbook };
type Snapshot = Pick<Doc, "items" | "containers" | "sheets" | "title" | "client_info" | "client_info_2" | "shipping_line" | "container_type">;

const SHEET1 = "Sheet1";
/** The sheets of the user's loading files; any other sheet is one the user added with the + tab. */
const FILE_SHEETS = ["Performa", "ACT INV", "INVOICE", "Packing List", "C.O"];
const MAX_SHEETS = 20;
const BAD_NAME = /[:\\/?*[\]]/;
/** A sheet name as formulas write it: 'My sheet'!A1 when it has more than letters / digits. */
const refName = (name: string) => (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);
const withKeys = (items: LoadingItem[]): KeyedItem[] => items.map((i) => ({ ...i, key: newKey() }));
const stripKeys = (d: Doc): LoadingDoc => ({
  ...d,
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
const snapshot = (d: Doc): Snapshot => ({ items: d.items, containers: d.containers, sheets: d.sheets, title: d.title, client_info: d.client_info, client_info_2: d.client_info_2, shipping_line: d.shipping_line, container_type: d.container_type });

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
  return out;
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

export function LoadingEditor({ id, initial, parties, stats }: Props) {
  const router = useRouter();
  // A "1 USD = RMB" rate cell from before goes: its rate is typed into the formulas, as on the user's files.
  const [doc, setDoc] = useState<Doc>(() => ({ ...initial, items: withKeys(initial.items), sheets: withoutRateCell(initial.sheets ?? buildInvoiceSheets(initial), initial.usd_rate) }));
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
  /** The question asked when a file comes in and no loading is saved yet (the old loadings first?). */
  const [askImport, setAskImport] = useState<{ count: number; answer: (yes: boolean) => void } | null>(null);
  /** The saved loading coming back from the server after a save. */
  const [reloading, startReload] = useTransition();
  const [toDelete, setToDelete] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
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

  // Sheet1 from the lines, then the invoice sheets worked out with it (E16 = Sheet1's total ...).
  const plain = useMemo(() => stripKeys({ ...doc, items: lines }), [doc, lines]);
  const blNo = String(cellValue(doc.sheets, ACT, "D9") ?? "");
  const sheet1 = useMemo(() => buildSheet1({ ...doc, items: lines }), [doc, lines]);
  const sheet1Value = useMemo(() => evaluate({ sheets: [sheet1.sheet] }), [sheet1]);
  const virtual = useMemo<VirtualSheet[]>(() => [{ name: SHEET1, get: (a) => sheet1Value(SHEET1, a.replace(/\$/g, "").toUpperCase()), names: sheet1.names }], [sheet1Value, sheet1.names]);
  const value = useMemo(() => evaluate(doc.sheets, virtual), [doc.sheets, virtual]);
  const read = useMemo(() => readActInv(doc.sheets, value), [doc.sheets, value]);
  const itemByKey = useMemo(() => new Map(doc.items.map((i) => [i.key, i])), [doc.items]);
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
    return [
      { col: 8, label: "Prev. Quote", width: 150, headAt: (r: number) => heads.has(r), cell: (r: number) => lookup(priceHistory?.quotes, r) },
      { col: 9, label: "Prev. Loading", width: 150, headAt: (r: number) => heads.has(r), cell: (r: number) => lookup(priceHistory?.loadings, r) },
    ];
  }, [sheet1, itemByKey, priceHistory]);

  /** A change that Ctrl+Z can undo. */
  const commit = useCallback((change: (d: Doc) => Doc) => {
    setDoc((d) => {
      let next = change(d);
      if (next !== d) {
        if (next.items !== d.items || next.containers !== d.containers) {
          next = { ...next, sheets: syncInrSheet(syncSheetLines(next.sheets, next), next) };
        } else if (next.sheets !== d.sheets && rateOf(next.sheets) !== rateOf(d.sheets)) {
          // A new USD rate typed into ACT INV: the INVOICE's unit prices follow it.
          next = { ...next, sheets: syncSheetLines(next.sheets, next) };
        }
        setHistory((h) => ({ past: [...h.past.slice(-99), snapshot(d)], future: [] }));
      }
      return next;
    });
  }, []);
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
        setDoc((d) => (rateOf(d.sheets) != null ? d : { ...d, usd_rate: fx.rate, sheets: syncSheetLines(withRate(d.sheets, fx.rate), { ...d, usd_rate: fx.rate }) }));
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

  /** The party's price rule on the lines that follow it (or on the lines `only` names). */
  const price = <T extends LoadingItem>(items: T[], d: PartyDefaults | null, q: PriceBook | null, only?: Set<number>): T[] => {
    const ruled = applyClientPrices(items, { last: new Map(d?.prices ?? []), quotation: q ?? new Map() }, d?.chinaPrice ?? false);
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
    if (!skip?.has("length")) next.length = keepLen ? rawLen : clientLength(rawLen);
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

  /** Party -> quotation -> China price; manually typed/picked inventory items without a prior price take the inventory RMB price. */
  const priceWithStockFallback = <T extends LoadingItem>(list: T[], d: PartyDefaults | null, q: PriceBook | null, only: Set<number>, stockRows: Set<number>): T[] => {
    const priced = price(list, d, q, only);
    if (!stockRows.size) return priced;
    return priced.map((it, k) => (stockRows.has(k) && it.price == null && it.china_price != null ? { ...it, price: it.china_price, price_from: "china", price_ref: undefined } : it));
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

  const autoQuoteBook = useMemo<PriceBook | null>(() => {
    if (!priceHistory?.quotes.size) return null;
    const m: PriceBook = new Map();
    for (const [k, v] of priceHistory.quotes) m.set(k, { price: v.price, ref: v.ref });
    return m;
  }, [priceHistory]);

  /** A new loading's sheets: the party's last loading's (as the user copies the last file), else the template. */
  const sheetsFrom = (d: PartyDefaults | null, next: Doc): Workbook => {
    const r = rateOf(next.sheets);
    const base = { ...stripKeys(next), usd_rate: typeof r === "number" ? r : next.usd_rate, invoice_no: invoiceNoFor(next.loading_no, next.loading_date), bl_no: "", invoice_date: null };
    return d?.last ? nextInvoiceSheets(d.last.sheets ?? buildInvoiceSheets(d.last), base, d.last.containers.length) : buildInvoiceSheets(base);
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
        next = { ...withPartyDetails({ ...stripKeys(next), sheets: null }, d.last, d.partyNextNo), items: next.items, sheets: next.sheets };
        next.sheets = sheetsFrom(d, next);
      }
      return { ...next, items: price(next.items, d, quote?.book ?? autoQuoteBook) };
    });
    if (d?.last) toast.success(`Sheets, details and prices from ${d.last.title || loadingCode(d.last)}${d.chinaPrice ? " (this party is billed at the China price)" : ""}.`);
    else toast.message("New party: no earlier loading to copy.");
  };

  /** The China team's loading file: containers, items with their China prices, the client's details. */
  const onChinaFile = async (file: File) => {
    setBusy("file");
    try {
      const { default: ExcelJS } = await import("exceljs");
      const wb = await loadXlsx(ExcelJS, await file.arrayBuffer());
      const { readInvoiceWorkbookSheets, readLoadingWorkbook } = await import("@/lib/loading/read-workbook");
      const sheet = readLoadingWorkbook(wb);
      const rawFileSheets = readInvoiceWorkbookSheets(wb);
      const fileSheets = rawFileSheets?.sheets.some((s) => s.name === ACT) ? rawFileSheets : null;
      if (!sheet) {
        toast.error("No item table found in this file (ITEMS and QTY headings).");
        return;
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
      let fileQuoteBook = quote?.book ?? autoQuoteBook;
      if (histRes?.ok) {
        const quotes = new Map(histRes.data.quotes);
        const loadings = new Map(histRes.data.loadings);
        setPriceHistory({ quotes, loadings });
        if (!quote?.book && quotes.size) {
          const m: PriceBook = new Map();
          for (const [k, v] of quotes) m.set(k, { price: v.price, ref: v.ref });
          fileQuoteBook = m;
        }
      }
      const read: LoadingItem[] = lengthsFor(
        sheet.items.map((i) => ({ ...i, china_price: sheet.china ? i.price : (i.china_price ?? null), price: sheet.china ? null : i.price, price_from: sheet.china ? undefined : "file" })),
        d?.last?.items ?? null,
      );
      const items = withKeys(sheet.china ? price(read, d, fileQuoteBook) : read);
      const containers = sheet.containers.length ? sheet.containers : doc.containers;
      const custText = matchedCust ? customerConsigneeText(matchedCust) : "";
      const finalConsignee = d?.last?.consignee?.trim() || custText || fileConsignee || upperConsignee;
      // Sheet2 (Sheet1 in INR): its rate, else today's live RMB -> INR rate.
      const inr = inrRateOf(doc.sheets) ?? (await fetchLiveRate("CNY", "INR").then((fx) => fx.rate).catch(() => null));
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
          container_type: sheet.containerType || cur.container_type,
        };
        if (fileSheets) {
          next.sheets = withoutRateCell(fileSheets, next.usd_rate ?? doc.usd_rate);
          if (resolvedConsignee) next.sheets = applyConsigneeToSheets(next.sheets, resolvedConsignee, true);
          next.sheets = syncSheetLines(withContainers(next.sheets, next), next);
        } else if (!id) {
          if (d?.last) next = { ...withPartyDetails({ ...stripKeys(next), sheets: null }, d.last, d.partyNextNo), items, sheets: next.sheets };
          if (!next.consignee.trim() && resolvedConsignee) next.consignee = resolvedConsignee;
          next.sheets = sheetsFrom(d, next);
          if (next.consignee.trim()) next.sheets = applyConsigneeToSheets(next.sheets, next.consignee, true);
        } else {
          next.sheets = syncSheetLines(withContainers(next.sheets, next), next);
          if (resolvedConsignee) next.sheets = applyConsigneeToSheets(next.sheets, resolvedConsignee, true);
        }
        if (sheet.blNo && !cellValue(next.sheets, ACT, "D9")) next.sheets = setCell(next.sheets, ACT, "D9", { v: sheet.blNo });
        next.sheets = syncInrSheet(next.sheets, next, inr);
        return next;
      });
      setTab(sheet1Tab);
      const red = items.filter(needsPrice).length;
      const who = party || (matchedCust ? matchedCust.name : "") || (finalConsignee ? finalConsignee.split(/\r?\n/)[0] : "");
      toast.success(`${items.length} lines in ${containers.length} container${containers.length === 1 ? "" : "s"} read${who ? ` for ${who}` : ""}.${red ? ` ${red} without a price (red).` : ""}`);
      if (!party && !finalConsignee) toast.message("Type the party / consignee at the top to fill invoice details.");
    } catch (e) {
      console.error(e);
      toast.error("This Excel file could not be read.");
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  /** A quotation: its lines (when the loading has none yet) and its prices for items the party never had. */
  const onQuotation = async (pick: QuotationPick) => {
    setBusy("quote");
    const res = await quotationForLoading(pick.id);
    const d = defaults ?? (await defaultsFor(doc.party, id, doc.loading_no));
    setBusy(null);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    setDefaults(d);
    const book = priceBook([{ ref: res.data.quoteNo, items: res.data.lines.map((l) => ({ description: l.description, length: l.length, price: l.price })) }]);
    setQuote({ ref: res.data.quoteNo, book });
    const fresh = !doc.items.some((i) => !isBlankItem(i));
    commit((cur) => {
      const items = fresh
        ? withKeys(res.data.lines.map<LoadingItem>((l) => ({ description: l.description, weight_kg: l.weight_kg, price: null, qty: l.qty, length: clientLength(l.length), actual_weight: l.actual_weight, container: 0, china_price: l.china_price })))
        : cur.items;
      return { ...cur, quotation_id: res.data.id, items: price(items, d, book) };
    });
    setTab(sheet1Tab);
    toast.success(fresh ? `${res.data.lines.length} lines from ${res.data.quoteNo}.` : `${res.data.quoteNo}: its prices are used for items the party never had.`);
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
      const priced = ruleAt.size ? priceWithStockFallback(items, defaults, quote?.book ?? autoQuoteBook, ruleAt, stockRows) : items;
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
      return { ...cur, items: priceWithStockFallback(items, defaults, quote?.book ?? autoQuoteBook, idxSet, idxSet) };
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
  const sheet1Info = (a: string) => {
    const bind = sheet1.binds.get(a);
    if (bind?.k === "item") {
      const it = itemByKey.get(bind.key);
      if (!it) return null;
      if (bind.f === "price" || bind.f === "description") {
        const from = priceFromText(it);
        return [from, it.china_price != null ? `China ${fmtNumber(it.china_price, 0, 4)}` : ""].filter(Boolean).join(" · ") || null;
      }
    }
    if (bind?.k === "date") return "Date, container no. and mark: 2026-11-19 TGBU3536857 CA(TAPAN)";
    return null;
  };
  const sheet1Mark = (a: string) => {
    const bind = sheet1.binds.get(a);
    if (bind?.k !== "item" || (bind.f !== "price" && bind.f !== "description")) return false;
    const it = itemByKey.get(bind.key);
    return it ? needsPrice(it) : false;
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


  const total = read?.grand_total ?? 0;
  const currency = read?.currency ?? doc.currency;
  const tabsBar = (
    <ExcelTabs
      names={tabNames}
      active={activeTab}
      onSelect={setTab}
      onAdd={addSheet}
      onRename={renameTab}
      onDelete={deleteTab}
      right={
        <span>
          Total CNF{" "}
          <b className="text-[#185c37]">
            {currency} {fmtMoney(total)}
          </b>
        </span>
      }
    />
  );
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
            ? ["Reading the file", "The China team's loading file…"]
            : busy === "xlsx"
              ? ["Preparing Excel", "Performa, ACT INV, INVOICE, Packing List, C.O and Sheet1…"]
              : null;
  /**
   * The loading's USD -> RMB rate (the user types 6.66 once): ACT INV's freight and USD amount and the
   * INVOICE's unit prices all take it, as the rate is typed into their formulas.
   */
  const setUsdRate = (rate: number) => {
    if (!(rate > 0)) return toast.error("Type the USD → RMB rate (for example 6.66).");
    commit((d) => ({ ...d, usd_rate: rate, sheets: syncSheetLines(withRate(d.sheets, rate), { ...d, usd_rate: rate }) }));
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
  /** Sheet2 = Sheet1 in INR at this RMB -> INR rate (made after Sheet1 the first time). */
  const setInrRate = (rate: number) => {
    if (!(rate > 0)) return toast.error("Type the RMB → INR rate (for example 11.85).");
    const first = !inrSheetOf(doc.sheets);
    commit((d) => ({ ...d, sheets: syncInrSheet(d.sheets, d, rate) }));
    if (first) {
      setTab(sheet1Tab + 1);
      toast.success(`Sheet2: Sheet1's prices in INR at ₹${rate} a yuan.`);
    }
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
      inrRate={inrRateOf(doc.sheets)}
      onInrRate={setInrRate}
      onLiveInr={liveInr}
      liveInrBusy={busy === "inr"}
    >
      <QuotationPicker compact onPick={onQuotation} disabled={busy === "quote"} />
    </LoadingRibbonFields>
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
              <button type="button" onClick={() => setNaming(loadingCode(doc))} title="Click to rename: FPP300, or another series" className="-mx-1 rounded-md px-1 hover:bg-slate-100">
                {loadingCode(doc)}
              </button>
            )}
            {doc.party ? <span className="truncate text-base font-normal text-slate-500">· {doc.party}</span> : null}
            {doc.party && (id ? (shipmentOrdinal(doc.title) ?? stats?.partyNo) : defaults?.partyNextNo) ? (
              <Badge tone="brand" title="Party shipment counter">
                {doc.party} #{id ? (shipmentOrdinal(doc.title) ?? stats?.partyNo) : defaults?.partyNextNo}
              </Badge>
            ) : null}
            <Badge tone="slate" title="Total loading number and container count">
              Total #{doc.loading_no}
              {stats ? ` · ${(id ? stats.totalContainers : stats.totalContainers + doc.containers.length)} cont.` : ""}
            </Badge>
          </h1>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".xlsx,.xlsm,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.ms-excel"
          className="hidden"
          onChange={(e) => e.target.files?.[0] && onChinaFile(e.target.files[0])}
        />
        <Button variant="outline" onClick={() => fileRef.current?.click()} loading={busy === "file"} data-shortcut="c" aria-keyshortcuts="C" title="Read the China team's loading file (.xlsx / .xls) (C)">
          <Upload /> China loading file
        </Button>
        <Button variant="outline" onClick={addContainer} data-shortcut="a" aria-keyshortcuts="A" title="Add a container: a new block (date line, items, totals) at the end of Sheet1 (A)">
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
