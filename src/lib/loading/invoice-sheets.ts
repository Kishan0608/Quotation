import { chargeLabel, chargePct, computeLoading, containersText } from "./calc";
import { itemKey } from "./prices";
import { sheet1Layout, sheet1Virtual } from "./sheet1";
import { shiftSheet } from "./sheet-ops";
import { TEMPLATE } from "./template";
import { type ChargeKind, type LoadingCharge, type LoadingDoc } from "./types";
import { display, evaluate, isErr, mapRefs, type CellStyle, type Value, type WbCell, type WbSheet, type Workbook } from "./workbook";

/**
 * The invoice sheets of a loading exactly as in the user's loading files: Performa, ACT INV (the
 * party invoice), INVOICE, Packing List and C.O, with their letterhead, fonts, colours and borders.
 * An old loading keeps its own file's sheets; a new loading copies its party's last loading (as the
 * user did with the files) or, for a new party, the FPP289 file's sheets (template.ts).
 * ACT INV holds the details; INVOICE and the Packing List take them by formula ('ACT INV'!D8). ACT
 * INV's items amount is Sheet1's total. The USD→RMB rate is typed into ACT INV's formulas as on
 * the user's files (freight =3300*2*6.8, USD amount =TEXT(ROUND(E40/6.8,0),"0")&" ONLY."): there is
 * no rate cell.
 */

export const INVOICE_SHEETS = ["Performa", "ACT INV", "INVOICE", "Packing List", "C.O"] as const;
export const ACT = "ACT INV";
export const MONEY = "#,##0.00";

const S = {
  label: { font: "Century Gothic", size: 10, h: "left" },
  amount: { font: "Century Gothic", size: 10, fmt: MONEY },
  round: { font: "Century Gothic", size: 10, fmt: "0.00_);[Red]\\(0.00\\)" },
} satisfies Record<string, CellStyle>;

const num6 = (x: number) => Math.round(x * 1e6) / 1e6;
const lines = (text: string, n: number) => {
  const out = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (out.length > n) out.splice(n - 1, out.length - n + 1, out.slice(n - 1).join(", "));
  return Array.from({ length: n }, (_, i) => out[i] ?? "");
};
const CONTAINER_NO = /^[A-Z]{4}\s?\d{6,7}$/;

/** Writes a cell keeping the style it has (or `style` when it has none); null/"" clears it. */
function put(sheet: WbSheet, a: string, cell: { v?: string | number | null; f?: string } | null, style?: CellStyle) {
  const s = sheet.cells[a]?.s ?? style;
  const empty = !cell || (cell.f == null && (cell.v == null || cell.v === ""));
  if (empty) {
    if (s) sheet.cells[a] = { s };
    else delete sheet.cells[a];
  } else sheet.cells[a] = { ...(cell.f != null ? { f: cell.f } : { v: cell.v }), ...(s ? { s } : {}) };
}
const sheetOf = (wb: Workbook, name: string) => wb.sheets.find((s) => s.name === name);
const vText = (sheet: WbSheet, a: string) => String(sheet.cells[a]?.v ?? "");

export function totalRowOf(act: WbSheet) {
  for (let r = 15; r <= 120; r++) {
    const t = vText(act, `B${r}`).toUpperCase();
    if (t.includes("TOTAL") && (t.includes("CNF") || t.includes("VALUE"))) return r;
  }
  return null;
}
/** The row whose column A starts with `label` ("USD Amount", "RMB Amount", "Total Cont"), after `from`. */
function rowOf(sheet: WbSheet, label: RegExp, from = 1) {
  for (let r = from; r <= 120; r++) if (label.test(vText(sheet, `A${r}`).trim())) return r;
  return null;
}
export const usdAmountCell = (act: WbSheet) => {
  const r = rowOf(act, /^USD\s*AMOUNT/i, 20);
  return r ? `B${r}` : null;
};

/** A freight line: =3300*2*6.8 (USD × containers × the rate; the rate may still be a cell from before). */
const FREIGHT = /^=\s*([\d.]+)\s*\*\s*(\d+)\s*\*\s*(\$?[A-Z]{1,3}\$?\d+|[\d.]+)\s*$/i;

/**
 * A freight formula's parts, written three ways on the user's files: USD a container × containers
 * × rate (=3900*2*6.8), the rate before the containers (=4600*6.9*2), or a USD sheet's =700*2.
 * The containers are the whole number of one or two digits; the rate is a number or a cell.
 */
export type FreightParts = { usd: string; n: number; rate: string | null; rateFirst: boolean; noCount?: boolean };
const FREIGHT3 = /^=\s*([\d.]+)\s*\*\s*([\d.]+|\$?[A-Z]{1,3}\$?\d+)\s*\*\s*([\d.]+|\$?[A-Z]{1,3}\$?\d+)\s*$/i;
const FREIGHT2 = /^=\s*([\d.]+)\s*\*\s*(\d{1,2})\s*$/;
const isCount = (t: string) => /^\d{1,2}$/.test(t);
export function freightParts(f: string | undefined): FreightParts | null {
  if (!f) return null;
  const m3 = f.match(FREIGHT3);
  if (m3) {
    if (isCount(m3[2])) return { usd: m3[1], n: Number(m3[2]), rate: m3[3], rateFirst: false };
    if (isCount(m3[3])) return { usd: m3[1], n: Number(m3[3]), rate: m3[2], rateFirst: true };
    return null;
  }
  const m2 = f.match(FREIGHT2);
  if (m2) return { usd: m2[1], n: Number(m2[2]), rate: null, rateFirst: false };
  // USD × rate with no count (=2600*6.9, as on some old files): its containers are not known.
  const mr = f.match(/^=\s*([\d.]+)\s*\*\s*(\d+\.\d+)\s*$/);
  return mr && Number(mr[1]) >= 100 && Number(mr[2]) > 1 && Number(mr[2]) < 20 ? { usd: mr[1], n: 1, rate: mr[2], rateFirst: false, noCount: true } : null;
}
/** The same freight with `n` containers, and `rate` in place of a typed rate when one is given. */
export function freightFormula(p: FreightParts, n: number, rate?: number | null): string {
  const r = p.rate != null && /^[\d.]+$/.test(p.rate) && rate != null && rate > 0 ? String(num6(rate)) : p.rate;
  if (r == null) return `=${p.usd}*${n}`;
  if (p.noCount) return `=${p.usd}*${r}`;
  return p.rateFirst ? `=${p.usd}*${r}*${n}` : `=${p.usd}*${n}*${r}`;
}
const withCount = (label: string, n: number) => label.replace(/X\s*\d+\s*CONT/i, `X ${n} CONT`);

/** The containers ACT INV's freight line counts (=3900*2*6.8 -> 2), or null. */
function freightContainers(wb: Workbook): number | null {
  const act = sheetOf(wb, ACT);
  if (!act) return null;
  const total = totalRowOf(act) ?? 40;
  for (let r = 17; r < total; r++) {
    const p = freightAt(act, `E${r}`);
    if (p && !p.noCount) return p.n;
  }
  return null;
}

/** The containers the sheets were made for: the freight line's count, else "Total Cont: 2 X 20FT ...". */
function sheetContainers(wb: Workbook): number | null {
  const fromFreight = freightContainers(wb);
  if (fromFreight) return fromFreight;
  for (const name of ["INVOICE", "Packing List"]) {
    const s = sheetOf(wb, name);
    const r = s ? rowOf(s, /^Total\s*Cont/i) : null;
    const m = s && r ? vText(s, `B${r}`).match(/^\s*(\d{1,2})\s*X/i) : null;
    if (m && Number(m[1]) > 0) return Number(m[1]);
  }
  return null;
}

/**
 * Inland and loading charges go by the containers (the user's rule): 9000 / 1800 for 2 containers
 * are 4500 / 900 for 1. A typed amount is scaled; "=4500*2" counts the containers. Other charges
 * (CO, insurance, commission, tax) don't depend on the containers and stay.
 */
function scalePerContainer(act: WbSheet, from: number, to: number) {
  if (!(from > 0) || !(to > 0) || from === to) return;
  const total = totalRowOf(act) ?? 40;
  for (let r = 17; r < total; r++) {
    const kind = chargeKind(vText(act, `B${r}`));
    if (kind !== "inland" && kind !== "loading") continue;
    const e = act.cells[`E${r}`];
    if (!e) continue;
    if (!e.f && typeof e.v === "number") act.cells[`E${r}`] = { ...e, v: Math.round(((e.v * to) / from) * 100) / 100 };
    else {
      const m = e.f?.match(/^=\s*([\d.]+)\s*\*\s*(\d{1,2})\s*$/);
      if (m && Number(m[2]) === from) act.cells[`E${r}`] = { ...e, f: `=${m[1]}*${to}` };
    }
  }
}
/** A freight formula on a freight line (`B` of the row says FREIGHT / FRT), or of the usual shape anywhere. */
const freightAt = (sheet: WbSheet, a: string): FreightParts | null => {
  const f = sheet.cells[a]?.f;
  const p = freightParts(f);
  if (!p) return null;
  return FREIGHT.test(f ?? "") || chargeKind(vText(sheet, `B${a.replace(/^[A-Z]+/, "")}`)) === "freight" ? p : null;
};
/** The USD amount's division by the rate: E40/6.8. */
const BY_RATE = /(E\$?\d+\s*\/\s*)([\d.]+)/i;
const usdWords = (total: number, rate: number) => `=TEXT(ROUND(E${total}/${num6(rate)},0),"0")&" ONLY."`;
/** A USD party's ACT INV is in USD (its total says so): no RMB rate on it. */
const isUsdAct = (act: WbSheet) => /USD/i.test(vText(act, `B${totalRowOf(act) ?? 40}`));

/** A "1 USD = RMB" rate cell from before (the label in G, the rate in H), or null. */
function oldRateCell(act: WbSheet): string | null {
  for (let r = 1; r <= 200; r++) if (/USD\s*=\s*RMB/i.test(vText(act, `G${r}`))) return `H${r}`;
  return null;
}

/** The USD→RMB rate typed in ACT INV's formulas: the freight's (=3300*2*6.8), else the USD amount's (…/6.8). */
export function rateOf(wb: Workbook): number | null {
  const act = sheetOf(wb, ACT);
  if (!act) return null;
  const old = oldRateCell(act);
  const kept = old ? act.cells[old]?.v : null;
  if (typeof kept === "number" && kept > 0) return kept;
  const total = totalRowOf(act) ?? 40;
  for (let r = 17; r < total; r++) {
    const p = freightAt(act, `E${r}`);
    if (p?.rate != null && /^[\d.]+$/.test(p.rate)) return Number(p.rate) > 0 ? Number(p.rate) : null;
  }
  const at = usdAmountCell(act);
  const d = at ? act.cells[at]?.f?.match(BY_RATE) : null;
  return d && Number(d[2]) > 0 ? Number(d[2]) : null;
}

/**
 * Sheets that still have a "1 USD = RMB" rate cell (from before): its rate typed into every formula
 * that used it, and the two cells gone. They stay as they are when a formula uses it and there is
 * no rate to put in (the cell empty and no `fallback`).
 */
export function withoutRateCell(wb: Workbook, fallback: number | null): Workbook {
  const act = sheetOf(wb, ACT);
  const at = act ? oldRateCell(act) : null;
  if (!act || !at) return wb;
  const kept = act.cells[at]?.v;
  const rate = typeof kept === "number" && kept > 0 ? kept : fallback;
  const isRate = (home: string, sheet: string | null, ref: string) => (sheet ?? home).toLowerCase() === ACT.toLowerCase() && ref.replace(/\$/g, "").toUpperCase() === at;
  let used = false;
  for (const s of wb.sheets)
    for (const c of Object.values(s.cells))
      if (c.f)
        mapRefs(c.f, (sheet, ref) => {
          if (isRate(s.name, sheet, ref)) used = true;
          return ref;
        });
  if (used && rate == null) return wb;
  const label = `G${at.slice(1)}`;
  const MARK = "\u0000RATE\u0000";
  return {
    sheets: wb.sheets.map((s) => {
      const cells: Record<string, WbCell> = {};
      for (const [a, c] of Object.entries(s.cells)) {
        if (s.name === ACT && (a === at || a === label)) continue;
        if (!c.f || rate == null) {
          cells[a] = c;
          continue;
        }
        const f = mapRefs(c.f, (sheet, ref) => (isRate(s.name, sheet, ref) ? MARK : ref))
          // 'ACT INV'!$H$20 -> 6.8 (the sheet name goes with the reference).
          .replace(/(?:'(?:[^']|'')+'!|[A-Za-z_][A-Za-z0-9_.]*!)?\u0000RATE\u0000/g, String(num6(rate)))
          // =IF(6.8="","",TEXT(…)) -> =TEXT(…): the rate is there now.
          .replace(/^=\s*IF\(\s*[\d.]+\s*=\s*""\s*,\s*""\s*,\s*(TEXT\(ROUND\([^()]*\),\s*"0"\)\s*&\s*" ONLY\.")\s*\)$/i, "=$1");
        cells[a] = { ...c, f };
      }
      return { ...s, cells };
    }),
  };
}

/**
 * The sheets with this USD→RMB rate typed into ACT INV's formulas, as the user's files have it: the
 * freight (=3300*2*rate) and the USD amount (=TEXT(ROUND(E40/rate,0),"0")&" ONLY."). A USD party's
 * ACT INV is in USD and keeps its own.
 */
export function withRate(wb0: Workbook, rate: number | null): Workbook {
  const wb = withoutRateCell(wb0, rate);
  const found = sheetOf(wb, ACT);
  if (!found || rate == null || !(rate > 0) || isUsdAct(found)) return wb;
  const act: WbSheet = { ...found, cells: { ...found.cells } };
  const total = totalRowOf(act) ?? 40;
  for (let r = 17; r < total; r++) {
    const c = act.cells[`E${r}`];
    const p = freightAt(act, `E${r}`);
    if (c && p?.rate != null && /^[\d.]+$/.test(p.rate)) act.cells[`E${r}`] = { ...c, f: freightFormula(p, p.n, rate) };
  }
  const at = usdAmountCell(act);
  if (at) {
    const c = act.cells[at];
    if (c?.f && BY_RATE.test(c.f)) act.cells[at] = { ...c, f: c.f.replace(BY_RATE, `$1${num6(rate)}`) };
    else if (!c?.f && (c?.v == null || c.v === "")) put(act, at, { f: usdWords(total, rate) }, S.label);
  }
  return { sheets: wb.sheets.map((s) => (s.name === ACT ? act : s)) };
}

/**
 * Rows / columns the app reads or writes by position, so they can't be inserted or deleted there:
 * ACT INV's details (rows 1-16, columns A-E); the details INVOICE and the Packing List take from
 * ACT INV (rows 1-13, columns A-D).
 */
export function lockedArea(sheetName: string): { rows: number; cols: number; why: string } | null {
  if (sheetName === ACT)
    return { rows: 16, cols: 5, why: "ACT INV rows 1-16 and columns A-E hold what the app reads (invoice no., consignee, items amount, charges). Add lines below row 16." };
  if (sheetName === "INVOICE" || sheetName === "Packing List")
    return { rows: 13, cols: 4, why: `${sheetName} rows 1-13 and columns A-D take the details from ACT INV. Add lines below row 13.` };
  return null;
}

/** The commission / tax / freight / other line of ACT INV as a cell: a formula where the file had one. */
function chargeCell(c: LoadingCharge, rate: number | null): { v?: number | null; f?: string } {
  if (c.kind === "commission" || c.kind === "tax") {
    const pct = chargePct(c);
    return pct != null ? { f: `=E16*${num6(pct / 100)}` } : { v: c.value ?? null };
  }
  // The rate typed in, as on the user's files (0 until today's rate is known).
  if (c.kind === "freight" && c.usd != null) return { f: `=${num6(c.usd)}*${c.containers ?? 1}*${num6(c.rate ?? rate ?? 0)}` };
  return { v: c.value ?? null };
}

/** The RMB / USD amount in words follow the total; the USD amount divides by `rate` (typed in, as on the files). */
function words(act: WbSheet, total: number, doc: Pick<LoadingDoc, "currency" | "usd_amount">, rate: number | null) {
  const rmb = rowOf(act, /^RMB\s*AMOUNT/i, total);
  if (rmb && doc.currency === "RMB") put(act, `B${rmb}`, { f: `=TEXT(ROUND(E${total},0),"0")&" ONLY."` }, S.label);
  const usd = rowOf(act, /^USD\s*AMOUNT/i, total);
  if (!usd) return;
  if (doc.usd_amount != null) put(act, `B${usd}`, { v: `${Math.round(doc.usd_amount)} ONLY.` }, S.label);
  else if (doc.currency === "USD") put(act, `B${usd}`, { f: `=TEXT(ROUND(E${total},0),"0")&" ONLY."` }, S.label);
  else put(act, `B${usd}`, rate != null && rate > 0 ? { f: usdWords(total, rate) } : null, S.label);
}

/** A new party's sheets: the template with this loading's details and charges on ACT INV. */
export function buildInvoiceSheets(doc: LoadingDoc): Workbook {
  let wb: Workbook = structuredClone(TEMPLATE);
  let act = sheetOf(wb, ACT)!;
  let total = totalRowOf(act) ?? 30;
  const need = 18 + Math.max(1, doc.charges.length) + 1;
  if (need > total) {
    wb = shiftSheet(wb, ACT, { axis: "r", at: total, count: need - total });
    act = sheetOf(wb, ACT)!;
    total = totalRowOf(act) ?? need;
  }
  const usd = doc.currency === "USD";
  const [c1, c2, c3] = lines(doc.consignee, 3);
  const [s1, s2] = lines(doc.shipped_per, 2);
  put(act, "D7", { v: doc.invoice_date });
  put(act, "A8", { v: c1 });
  put(act, "A9", { v: c2 });
  put(act, "A10", { v: c3 });
  const perf = sheetOf(wb, "Performa");
  if (perf && !perf.cells.A8?.f) {
    put(perf, "A8", { v: c1 });
    put(perf, "A9", { v: c2 });
    put(perf, "A10", { v: c3 });
  }
  put(act, "D8", { v: doc.invoice_no });
  put(act, "D9", { v: doc.bl_no });
  put(act, "D10", { v: doc.payment_term });
  put(act, "D11", { v: doc.terms });
  put(act, "D12", { v: s1 });
  put(act, "D13", { v: s2 });
  put(act, "A12", { v: doc.notify || "AS ABOVE" });
  if (doc.description) put(act, "B16", { v: doc.description });
  if (doc.items_total_override != null) put(act, "E16", usd && doc.items_total_override === 0 ? null : { v: doc.items_total_override }, S.amount);
  else put(act, "E16", { f: "=Sheet1!@AMOUNT" }, S.amount);
  if (usd) {
    put(act, "E14", { v: "AMT IN USD" });
    put(act, `B${total}`, { v: "Total CNF Value in USD:" });
  }
  for (let r = 17; r < total; r++) {
    put(act, `B${r}`, null);
    put(act, `E${r}`, null);
  }
  doc.charges.slice(0, total - 18).forEach((c, i) => {
    const r = 18 + i;
    const label = chargeLabel(c);
    put(act, `B${r}`, label ? { v: label } : null, c.kind === "tax" ? { ...S.label, b: true } : S.label);
    put(act, `E${r}`, chargeCell(c, usd ? 1 : doc.usd_rate), c.kind === "round" ? S.round : c.kind === "tax" ? { ...S.amount, b: true } : S.amount);
  });
  put(act, `E${total}`, { f: `=SUM(E16:E${total - 1})` });
  words(act, total, doc, usd ? 1 : doc.usd_rate);
  const usdAt = usdAmountCell(act);
  const inv = sheetOf(wb, "INVOICE");
  if (inv) {
    const cont = rowOf(inv, /^Total\s*Cont/i);
    if (cont) put(inv, `B${cont}`, { v: containersText(doc.container_type, doc.containers) });
    const u = rowOf(inv, /^USD\s*AMOUNT/i);
    if (u && usdAt) put(inv, `B${u}`, { f: `='${ACT}'!${usdAt}` });
  }
  return syncSheetLines(withContainers(wb, doc), doc);
}

/** Percent of a commission / tax line kept as a number on an old file: from its text, else from E16. */
function pctOf(label: string, amount: number, e16: unknown): number | null {
  const m = label.match(/(\d+(?:\.\d+)?)\s*%/);
  if (m) return Number(m[1]);
  if (typeof e16 === "number" && e16 > 0) {
    const p = (amount / e16) * 100;
    if (Math.abs(Math.round(p * 100) / 100 - p) < 0.0005) return Math.round(p * 100) / 100;
  }
  return null;
}

const LINKED = ["D7", "A8", "A9", "A10", "D8", "D9", "D10", "D11", "D12", "D13"];

/**
 * A new loading's sheets from the party's last loading (the user's way: copy the last file).
 * All five sheets as they were, with ACT INV for this loading: its invoice no., no date / B/L yet,
 * the items amount from Sheet1, commission and tax as formulas of it, the freight as USD 3,300 ×
 * containers × today's rate, no round-off, the amounts in words following the total. INVOICE and
 * the Packing List take ACT INV's details by formula, as in the user's .xlsx files.
 */
export function nextInvoiceSheets(prev: Workbook, doc: LoadingDoc, lastContainers?: number): Workbook {
  const wb: Workbook = structuredClone(withoutRateCell(prev, doc.usd_rate));
  const act = sheetOf(wb, ACT);
  if (!act) return buildInvoiceSheets(doc);
  // The last loading's inland and loading charges for this loading's containers (per container).
  scalePerContainer(act, sheetContainers(prev) ?? lastContainers ?? 0, Math.max(1, doc.containers.length));
  const total = totalRowOf(act) ?? 40;
  const oldE16 = act.cells.E16?.v;
  // This loading's rate, typed into the freight and the USD amount (a USD party's freight is in USD: 1).
  const rate = num6((doc.currency === "USD" ? 1 : doc.usd_rate) ?? 0);
  put(act, "D7", { v: doc.invoice_date });
  put(act, "D8", { v: doc.invoice_no });
  put(act, "D9", { v: doc.bl_no });
  // The items line; a USD party's ACT INV has none (commission and freight in USD only), as on its files.
  if (!isUsdAct(act)) put(act, "E16", { f: "=Sheet1!@AMOUNT" }, S.amount);
  if (!vText(act, "A8").trim() && doc.consignee.trim()) {
    const [c1, c2, c3] = lines(doc.consignee, 3);
    put(act, "A8", { v: c1 });
    put(act, "A9", { v: c2 });
    put(act, "A10", { v: c3 });
    const perf = sheetOf(wb, "Performa");
    if (perf && !perf.cells.A8?.f && !vText(perf, "A8").trim()) {
      put(perf, "A8", { v: c1 });
      put(perf, "A9", { v: c2 });
      put(perf, "A10", { v: c3 });
    }
  }
  const n = Math.max(1, doc.containers.length);
  for (let r = 17; r < total; r++) {
    const label = vText(act, `B${r}`);
    const e = act.cells[`E${r}`];
    const kind = chargeKind(label);
    if (kind === "freight") {
      // The party's own freight, as on its last file (its USD a container and its words; a fixed
      // amount stays as typed): only the containers and this loading's rate are brought up to date.
      const p = freightParts(e?.f);
      if (p) {
        put(act, `E${r}`, { f: freightFormula(p, n, rate || null) });
        if (/X\s*\d+\s*CONT/i.test(label)) put(act, `B${r}`, { v: withCount(label, n) });
      }
    } else if ((kind === "commission" || kind === "tax") && e && !e.f && typeof e.v === "number") {
      const pct = pctOf(label, e.v, oldE16);
      if (pct != null) put(act, `E${r}`, { f: `=E16*${num6(pct / 100)}` });
    } else if (kind === "round" && e && !e.f && typeof e.v === "number" && Math.abs(e.v) < 100) put(act, `E${r}`, null);
  }
  put(act, `E${total}`, { f: `=SUM(E16:E${total - 1})` });
  words(act, total, { currency: doc.currency, usd_amount: null }, rate || null);
  // INVOICE and the Packing List: ACT INV's details by formula (old .xls files kept only the values).
  for (const name of ["INVOICE", "Packing List"]) {
    const s = sheetOf(wb, name);
    if (!s) continue;
    for (const a of LINKED) if (!s.cells[a]?.f) put(s, a, { f: `='${ACT}'!${a}` });
  }
  return syncSheetLines(withContainers(wb, doc), doc);
}

/** A Packing List cell that only shows Sheet1 (one cell, or several added up): a line the panel made. */
const PL_LINK_RE = /^=\s*Sheet1![A-H]\d+(?:\s*\+\s*Sheet1![A-H]\d+)*\s*$/i;
/** The rows under the Packing List's lines: packing, containers, quantity, amounts, E.&.O.E. */
const PL_END_A = /^(?:Packing|Total\s*Cont|Quantity|USD\s*Amount|RMB\s*Amount|E\.?\s*&\.?\s*O\.?\s*E)/i;
const PL_COLS = ["B", "C", "D", "E", "F", "G", "H"];

/**
 * The Packing List's lines from Sheet1, by formula so they follow Sheet1: the item, its total KG
 * and its pieces. Each party's own layout stays as on its files: the product heading under
 * PRODUCT DESCRIPTION ("M.S B/W PIPE FITTINGS"), the N/M row the lines start on, the sums row,
 * "Packing: IN BULK". A TOT PCS layout gets a line per Sheet1 line; a QTY/CONT layout (a column per
 * container) a line per item with each container's pieces in its column. The quantity line takes
 * this loading's pieces. Lines typed on the sheet itself are never replaced.
 */
export function syncPackingList(wb: Workbook, doc: Pick<LoadingDoc, "containers" | "items" | "loading_date">): Workbook {
  const pl0 = sheetOf(wb, "Packing List");
  if (!pl0) return wb;

  // The heading row (MARKS & No's | PRODUCT DESCRIPTION | QNTY IN KGS | TOT PCS or QTY/CONT ...).
  let hr = 14;
  for (let r = 8; r <= 20; r++) {
    if (/PRODUCT\s*DESCRIPTION/i.test(vText(pl0, `B${r}`)) || /^MARKS/i.test(vText(pl0, `A${r}`).trim())) {
      hr = r;
      break;
    }
  }
  const heads = ["C", "D", "E", "F", "G", "H"].map((col) => ({ col, text: vText(pl0, `${col}${hr}`).toUpperCase() }));
  const kgCol = heads.find((h) => /KG|WEIGHT/.test(h.text))?.col ?? "C";
  const perCont = heads.filter((h) => /QTY\s*\/\s*CONT/.test(h.text)).map((h) => h.col);
  const pcsCol = perCont.length ? null : (heads.find((h) => /PCS|PIECES/.test(h.text))?.col ?? "D");

  // The first line: the N/M row just under the heading (a product heading may sit above it).
  let start = hr + 1;
  for (let r = hr + 1; r <= hr + 3; r++) {
    if (vText(pl0, `A${r}`).trim().toUpperCase() === "N/M") {
      start = r;
      break;
    }
  }
  // The row under the lines: the sums (TOTAL) row, or else packing / containers / quantity.
  let stop: number | null = null;
  for (let r = start; r <= start + 150 && stop == null; r++) {
    const sums = PL_COLS.some((col) => /^=\s*SUM\(/i.test(pl0.cells[`${col}${r}`]?.f ?? ""));
    if (sums || vText(pl0, `B${r}`).toUpperCase().includes("TOTAL") || PL_END_A.test(vText(pl0, `A${r}`).trim())) stop = r;
  }
  if (stop == null || stop <= start) return wb;

  // Lines typed on the sheet stay: only blank rows, N/M and the panel's own Sheet1 lines are redone.
  let hadLinks = false;
  for (let r = start; r < stop; r++) {
    for (const col of ["A", ...PL_COLS]) {
      const c = pl0.cells[`${col}${r}`];
      if (!c || (c.f == null && (c.v == null || c.v === ""))) continue;
      if (col === "A" && !c.f && String(c.v).trim().toUpperCase() === "N/M") continue;
      if (c.f && PL_LINK_RE.test(c.f)) {
        hadLinks = true;
        continue;
      }
      return wb;
    }
  }

  // Sheet1's lines (empty lines left out); on a QTY/CONT layout one line per item over the containers.
  type Line = { name: number; kg: number[]; pcs: Map<string, number[]> };
  const lines: Line[] = [];
  const byItem = new Map<string, Line>();
  sheet1Layout(doc).blocks.forEach((block, ci) =>
    block.entries.forEach((e, k) => {
      if (!e.item.description.trim()) return;
      const r1 = block.first + k;
      const col = perCont.length ? perCont[Math.min(ci, perCont.length - 1)] : pcsCol!;
      // One line per size (and length) over all the containers, as the user wants it: the Packing
      // List shows no thickness or weight a piece, so those never split a line (its KGS adds up
      // each container's own TOTAL KG, so it stays exact).
      const key = perCont.length ? `${itemKey(e.item.description, e.item.length)}|${e.item.length.trim().toUpperCase()}` : `${ci}:${k}`;
      let line = byItem.get(key);
      if (!line) {
        line = { name: r1, kg: [], pcs: new Map() };
        byItem.set(key, line);
        lines.push(line);
      }
      line.kg.push(r1);
      line.pcs.set(col, [...(line.pcs.get(col) ?? []), r1]);
    }),
  );
  if (!lines.length && !hadLinks) return wb;

  // Room for the lines (one blank line under the last), added inside the table so its sums grow.
  let out = wb;
  const room = stop - start;
  const need = lines.length < room ? room : lines.length + 1;
  if (need > room) out = shiftSheet(out, "Packing List", { axis: "r", at: stop - 1, count: need - room });
  const end = stop + (need - room);
  const pl = sheetOf(out, "Packing List")!;
  const sheet: WbSheet = { ...pl, cells: { ...pl.cells } };

  const left: CellStyle = { font: "Century Gothic", size: 10, h: "left" };
  const qtyCols = perCont.length ? perCont : [pcsCol!];
  for (let r = start; r < end; r++) for (const col of ["B", kgCol, ...qtyCols]) put(sheet, `${col}${r}`, null);
  lines.forEach((line, i) => {
    const r = start + i;
    if (i === 0) put(sheet, `A${r}`, { v: "N/M" }, left);
    put(sheet, `B${r}`, { f: `=Sheet1!A${line.name}` }, left);
    put(sheet, `${kgCol}${r}`, { f: `=${line.kg.map((x) => `Sheet1!E${x}`).join("+")}` }, { font: "Century Gothic", size: 10, h: "right", fmt: "#,##0.00" });
    for (const [col, rows] of line.pcs) put(sheet, `${col}${r}`, { f: `=${rows.map((x) => `Sheet1!D${x}`).join("+")}` }, { font: "Century Gothic", size: 10, h: "right", fmt: "#,##0" });
  });

  // A "Total:" row adds up every column of the lines (the template's); a sums row keeps its own sums.
  if (vText(sheet, `B${end}`).toUpperCase().includes("TOTAL")) {
    for (const col of [...new Set([kgCol, ...qtyCols, "C", "D", "E"])]) put(sheet, `${col}${end}`, { f: `=SUM(${col}${start}:${col}${end - 1})` });
  }
  // Quantity: this loading's pieces (an old figure such as "34064PCS ONLY." was the last shipment's).
  const qtyRow = rowOf(sheet, /^Quantity/i, end);
  if (qtyRow && lines.length && !sheet.cells[`B${qtyRow}`]?.f) {
    const was = vText(sheet, `B${qtyRow}`).trim();
    const pcs = qtyCols.map((col) => `SUM(${col}${start}:${col}${end - 1})`).join("+");
    if (/\d[\d,]*\s*PCS/i.test(was)) put(sheet, `B${qtyRow}`, { f: `=TEXT(${pcs},"0")&"PCS ONLY."` });
    else if (!was) put(sheet, `B${qtyRow}`, { v: "AS ABOVE" }, { font: "Century Gothic", size: 10, b: true });
  }

  return { sheets: out.sheets.map((sh) => (sh.name === "Packing List" ? sheet : sh)) };
}

/** An INVOICE cell the panel made from Sheet1 (or its own QNTY × UNIT PRICE). */
const INV_OWN = (f: string) => /^=[\s()+\-*/.,\d]*(?:Sheet1![A-H]\d+[\s()+\-*/.,\d]*)+$/i.test(f) || (/^=\s*(?:IF|ROUND)\(/i.test(f) && /Sheet1!/i.test(f)) || /^=\s*[C-H]\d+\s*\*\s*[C-H]\d+\s*$/i.test(f);

/**
 * The INVOICE's lines from Sheet1 (the user, 2026-12-07), in the file's own layout: the product
 * heading, the N/M row, "Total Value in USD", Total Cont / Quantity / USD Amount stay. QNTY IN PCS
 * = Sheet1 QTY (QNTY IN KGS: its TOTAL KG); UNIT PRICE = RMB/PCS ÷ the loading's USD rate (the
 * rate typed into ACT INV); AMT IN USD = QNTY × UNIT PRICE. One line per size and price over the
 * containers. Lines typed on the INVOICE itself are never replaced; no USD rate: left as it is.
 */
export function syncInvoiceLines(wb: Workbook, doc: Pick<LoadingDoc, "containers" | "items" | "loading_date" | "usd_rate">): Workbook {
  const inv0 = sheetOf(wb, "INVOICE");
  if (!inv0) return wb;
  const rate = rateOf(wb) ?? doc.usd_rate;
  if (rate == null || !(rate > 1)) return wb;
  const r6 = String(num6(rate));

  let hr = 14;
  for (let r = 8; r <= 20; r++) {
    if (/PRODUCT\s*DESCRIPTION/i.test(vText(inv0, `B${r}`)) || /^MARKS/i.test(vText(inv0, `A${r}`).trim())) {
      hr = r;
      break;
    }
  }
  const head = (col: string) => vText(inv0, `${col}${hr}`).toUpperCase();
  const cols = ["C", "D", "E", "F", "G", "H"];
  const qtyCol = cols.find((c) => /QNTY|QTY|QUANTITY/.test(head(c))) ?? "C";
  const byKg = /KG/.test(head(qtyCol));
  const priceCol = cols.find((c) => /PRICE|RATE/.test(head(c))) ?? "D";
  const amtCol = cols.find((c) => /AMT|AMOUNT|VALUE/.test(head(c))) ?? "E";

  let start = hr + 1;
  for (let r = hr + 1; r <= hr + 3; r++) {
    if (vText(inv0, `A${r}`).trim().toUpperCase() === "N/M") {
      start = r;
      break;
    }
  }
  let stop: number | null = null;
  for (let r = start; r <= start + 150 && stop == null; r++) {
    const sums = PL_COLS.some((col) => /^=\s*SUM\(/i.test(inv0.cells[`${col}${r}`]?.f ?? ""));
    if (sums || /TOTAL/i.test(vText(inv0, `B${r}`)) || PL_END_A.test(vText(inv0, `A${r}`).trim())) stop = r;
  }
  if (stop == null || stop <= start) return wb;

  let hadOwn = false;
  for (let r = start; r < stop; r++) {
    for (const col of ["A", ...PL_COLS]) {
      const c = inv0.cells[`${col}${r}`];
      if (!c || (c.f == null && (c.v == null || c.v === ""))) continue;
      if (col === "A" && !c.f && String(c.v).trim().toUpperCase() === "N/M") continue;
      if (c.f && INV_OWN(c.f)) {
        hadOwn = true;
        continue;
      }
      return wb;
    }
  }

  // Sheet1's lines, one per size and price over the containers (empty lines and unpriced ones left out).
  type Line = { name: number; rows: number[] };
  const lines: Line[] = [];
  const byKey = new Map<string, Line>();
  sheet1Layout(doc).blocks.forEach((block) =>
    block.entries.forEach((e, k) => {
      if (!e.item.description.trim() || e.item.price == null) return;
      const r1 = block.first + k;
      const key = `${itemKey(e.item.description, e.item.length)}|${e.item.length.trim().toUpperCase()}|${e.item.price}`;
      const line = byKey.get(key);
      if (line) line.rows.push(r1);
      else {
        const next = { name: r1, rows: [r1] };
        byKey.set(key, next);
        lines.push(next);
      }
    }),
  );
  if (!lines.length && !hadOwn) return wb;

  let out = wb;
  const room = stop - start;
  const need = lines.length < room ? room : lines.length + 1;
  if (need > room) out = shiftSheet(out, "INVOICE", { axis: "r", at: stop - 1, count: need - room });
  const end = stop + (need - room);
  const inv = sheetOf(out, "INVOICE")!;
  const sheet: WbSheet = { ...inv, cells: { ...inv.cells } };

  const left: CellStyle = { font: "Century Gothic", size: 10, h: "left" };
  const num = (fmt: string): CellStyle => ({ font: "Century Gothic", size: 10, h: "right", fmt });
  for (let r = start; r < end; r++) for (const col of ["B", qtyCol, priceCol, amtCol]) put(sheet, `${col}${r}`, null);
  const add = (col: string, rows: number[]) => rows.map((x) => `Sheet1!${col}${x}`).join("+");
  lines.forEach((line, i) => {
    const r = start + i;
    if (i === 0) put(sheet, `A${r}`, { v: "N/M" }, left);
    put(sheet, `B${r}`, { f: `=Sheet1!A${line.name}` }, left);
    if (byKg) {
      const kg = add("E", line.rows);
      put(sheet, `${qtyCol}${r}`, { f: `=${kg}` }, num("#,##0.00"));
      put(sheet, `${priceCol}${r}`, { f: `=IF((${kg})=0,0,ROUND((${add("F", line.rows)})/${r6}/(${kg}),4))` }, num("0.0000"));
    } else {
      put(sheet, `${qtyCol}${r}`, { f: `=${add("D", line.rows)}` }, num("#,##0"));
      put(sheet, `${priceCol}${r}`, { f: `=ROUND(Sheet1!C${line.name}/${r6},4)` }, num("0.0000"));
    }
    put(sheet, `${amtCol}${r}`, { f: `=${qtyCol}${r}*${priceCol}${r}` }, num("#,##0.00"));
  });

  // The total: its SUM grows with the rows added inside the table; a "Total" row without one gets it.
  if (!sheet.cells[`${amtCol}${end}`]?.f && /TOTAL/i.test(vText(sheet, `B${end}`))) put(sheet, `${amtCol}${end}`, { f: `=SUM(${amtCol}${start}:${amtCol}${end - 1})` });
  // USD Amount: the total in words, as ACT INV writes it ("26340 ONLY."), when the file left it empty.
  const usdRow = rowOf(sheet, /^USD\s*AMOUNT/i, end);
  if (usdRow && lines.length && sheet.cells[`${amtCol}${end}`]?.f && !vText(sheet, `B${usdRow}`).trim() && !sheet.cells[`B${usdRow}`]?.f) {
    put(sheet, `B${usdRow}`, { f: `=TEXT(ROUND(${amtCol}${end},0),"0")&" ONLY."` }, { font: "Century Gothic", size: 10, b: true });
  }
  return { sheets: out.sheets.map((sh) => (sh.name === "INVOICE" ? sheet : sh)) };
}

/** The Packing List's and the INVOICE's lines from Sheet1 (after Sheet1, the containers or the rate changed). */
export function syncSheetLines(wb: Workbook, doc: Pick<LoadingDoc, "containers" | "items" | "loading_date" | "usd_rate">): Workbook {
  return syncInvoiceLines(syncPackingList(wb, doc), doc);
}

/**
 * The sheets after the containers changed: the freight line counts them (=3300*2*6.8), "Total
 * Cont" says how many, and the container numbers on the Packing List are this loading's.
 */
export function withContainers(wb: Workbook, doc: Pick<LoadingDoc, "containers" | "container_type">): Workbook {
  const n = Math.max(1, doc.containers.length);
  const numbers = doc.containers.map((c) => c.number.trim());
  // The containers before this change, as the freight line counts them (inland / loading go by them).
  const before = freightContainers(wb);
  return {
    sheets: wb.sheets.map((s) => {
      const sheet: WbSheet = { ...s, cells: { ...s.cells } };
      if (s.name === ACT) {
        if (before) scalePerContainer(sheet, before, n);
        for (const [a, c] of Object.entries(sheet.cells)) {
          const p = freightAt(sheet, a);
          if (!p || p.noCount || p.n === n) continue;
          sheet.cells[a] = { ...c, f: freightFormula(p, n) };
          const label = `B${a.replace(/^[A-Z]+/, "")}`;
          const text = vText(sheet, label);
          if (/X\s*\d+\s*CONT/i.test(text)) sheet.cells[label] = { ...sheet.cells[label], v: withCount(text, n) };
        }
      }
      if (s.name === "INVOICE" || s.name === "Packing List") {
        const r = rowOf(sheet, /^Total\s*Cont/i);
        const b = r ? sheet.cells[`B${r}`] : undefined;
        if (r && !b?.f && (b?.v == null || /CONT/i.test(String(b.v)))) put(sheet, `B${r}`, { v: containersText(doc.container_type, doc.containers) });
      }
      if (s.name === "Packing List") {
        // The container numbers over the quantity columns (row 15 on the user's files).
        let k = 0;
        for (let r = 14; r <= 16; r++)
          for (const col of "CDEFGH") {
            const a = `${col}${r}`;
            if (CONTAINER_NO.test(vText(sheet, a))) put(sheet, a, { v: numbers[k++] ?? "" });
          }
      }
      return sheet;
    }),
  };
}

/** A charge line's kind from its text (as on the old files). */
export function chargeKind(label: string): ChargeKind {
  const u = label.toUpperCase();
  if (/CMSN|COMMISSION|\bCOMM\b/.test(u)) return "commission";
  if (/\bTAX|GST|VAT/.test(u)) return "tax";
  if (/FRT|FREIGHT/.test(u)) return "freight";
  if (u.includes("INLAND")) return "inland";
  if (u.includes("LOADING")) return "loading";
  if (!u.trim()) return "round";
  return "other";
}

const text = (v: Value) => (v == null || isErr(v) ? "" : display(v)).trim();
const numberOf = (v: Value) => (typeof v === "number" ? v : null);

/** The loading's fields read back from ACT INV as the user left it (list, search, the party's next loading). */
export function readActInv(wb: Workbook, value: (sheet: string, a: string) => Value) {
  const act = sheetOf(wb, ACT);
  if (!act) return null;
  const v = (a: string) => value(ACT, a);
  const total = totalRowOf(act) ?? 40;
  const charges: LoadingCharge[] = [];
  for (let r = 17; r < total; r++) {
    const label = text(v(`B${r}`));
    const amount = numberOf(v(`E${r}`));
    if (!label && amount == null) continue;
    charges.push({ kind: chargeKind(label), label, mode: "amount", value: amount });
  }
  const usdAt = usdAmountCell(act);
  const usdText = usdAt ? text(v(usdAt)) : "";
  const usd = /USD/i.test(vText(act, `B${total}`));
  const date = v("D7");
  const rate = rateOf(wb);
  return {
    consignee: [text(v("A8")), text(v("A9")), text(v("A10"))].filter(Boolean).join("\n"),
    invoice_no: text(v("D8")),
    invoice_date: typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    bl_no: text(v("D9")),
    payment_term: text(v("D10")),
    terms: text(v("D11")),
    shipped_per: [text(v("D12")), text(v("D13"))].filter(Boolean).join("\n"),
    notify: text(v("A12")) || "AS ABOVE",
    description: text(v("B16")),
    currency: (usd ? "USD" : "RMB") as "USD" | "RMB",
    items_total: numberOf(v("E16")) ?? 0,
    charges,
    grand_total: numberOf(v(`E${total}`)) ?? 0,
    usd_rate: rate != null && rate > 0 ? rate : null,
    usd_amount: /^[\d,]+(\.\d+)?/.test(usdText) ? Number(usdText.match(/^[\d,]+(\.\d+)?/)![0].replace(/,/g, "")) : null,
  };
}

/**
 * The loading with its fields taken from the invoice sheets (invoice no., consignee, terms, the
 * charges, the totals), for the list, the search, the party's next loading and Sheet1's B/L line.
 * A loading without sheets keeps its fields and its totals are worked out from them.
 */
export function syncFromSheets(doc: LoadingDoc): { doc: LoadingDoc; itemsTotal: number; grandTotal: number } {
  const read = doc.sheets ? readActInv(doc.sheets, evaluate(doc.sheets, [sheet1Virtual(doc)])) : null;
  if (!read) {
    const t = computeLoading(doc);
    return { doc, itemsTotal: t.itemsTotal, grandTotal: t.grandTotal };
  }
  const { items_total, grand_total, ...fields } = read;
  return { doc: { ...doc, ...fields, items_total_override: null }, itemsTotal: items_total, grandTotal: grand_total };
}

export function tableTotalRow(sheet: WbSheet): number | null {
  if (sheet.name === ACT) return totalRowOf(sheet);
  if (sheet.name !== "Performa" && sheet.name !== "INVOICE" && sheet.name !== "Packing List") return null;
  for (let r = 15; r <= 120; r++) {
    const b = vText(sheet, `B${r}`).trim().toUpperCase();
    if (b.includes("TOTAL")) return r;
    const a = vText(sheet, `A${r}`).trim();
    if (/^(?:Total\s*Cont|Quantity|USD\s*Amount|RMB\s*Amount)\b/i.test(a)) return r;
  }
  return null;
}

const ROW_AMT_RE = /^=\s*IF\(\s*OR\(/i;
const rowAmtFormula = (r: number) => `=IF(OR(C${r}="",D${r}=""),"",C${r}*D${r})`;

/**
 * When editing Performa, ACT INV, INVOICE, or Packing List:
 * - On Performa / INVOICE, fills `=IF(OR(C="",D=""),"",C*D)` in column E when QNTY or UNIT PRICE is entered.
 * - When data is entered in the last line right above Total/footer, inserts one blank line below it and shifts Totals down.
 */
export function growTableSheet(wb: Workbook, sheetName: string, changes: Record<string, WbCell | null>): Workbook {
  const sheet0 = sheetOf(wb, sheetName);
  if (!sheet0) return wb;
  const total = tableTotalRow(sheet0);
  if (total == null || total <= 15) return wb;

  let out = wb;
  const calcAmt = sheetName === "Performa" || sheetName === "INVOICE";
  const changedRows = new Set<number>();
  for (const a of Object.keys(changes)) {
    const m = a.match(/^[A-Z]+(\d+)$/);
    if (m) changedRows.add(Number(m[1]));
  }

  if (calcAmt) {
    let updated: WbSheet | null = null;
    for (const r of changedRows) {
      if (r < 15 || r >= total || `E${r}` in changes) continue;
      const eCell = sheet0.cells[`E${r}`];
      if (eCell?.f || (eCell?.v != null && eCell.v !== "")) continue;
      const hasInputs = (sheet0.cells[`C${r}`]?.v != null && sheet0.cells[`C${r}`]?.v !== "") || (sheet0.cells[`D${r}`]?.v != null && sheet0.cells[`D${r}`]?.v !== "");
      if (!hasInputs) continue;
      updated ??= { ...sheet0, cells: { ...sheet0.cells } };
      updated.cells[`E${r}`] = { ...eCell, f: rowAmtFormula(r) };
    }
    if (updated) out = { sheets: out.sheets.map((s) => (s.name === sheetName ? updated! : s)) };
  }

  const lastLine = total - 1;
  const minLine = sheetName === ACT ? 17 : 15;
  if (lastLine < minLine || !changedRows.has(lastLine)) return out;
  const cur = sheetOf(out, sheetName)!;
  const hasContent = ["A", "B", "C", "D", "E"].some((col) => {
    const c = cur.cells[`${col}${lastLine}`];
    if (!c) return false;
    if (col === "E" && c.f && ROW_AMT_RE.test(c.f)) return false;
    return Boolean(c.f || (c.v != null && c.v !== ""));
  });
  if (!hasContent) return out;

  out = shiftSheet(out, sheetName, { axis: "r", at: total, count: 1 });
  const shifted = sheetOf(out, sheetName)!;
  const cells = { ...shifted.cells };
  const newTotal = total + 1;
  const sumEndRe = new RegExp(`(:\\$?[A-Z]{1,3}\\$?)${lastLine}(?=\\D|$)`, "gi");
  for (const col of ["C", "D", "E"]) {
    const tCell = cells[`${col}${newTotal}`];
    if (tCell?.f && /SUM\(/i.test(tCell.f)) cells[`${col}${newTotal}`] = { ...tCell, f: tCell.f.replace(sumEndRe, `$1${total}`) };
  }
  if (calcAmt) {
    const eBlank = cells[`E${total}`];
    cells[`E${total}`] = { ...eBlank, f: rowAmtFormula(total) };
  }
  return { sheets: out.sheets.map((s) => (s.name === sheetName ? { ...shifted, cells } : s)) };
}

export type { WbCell };
