import { chargeLabel, chargePct, computeLoading, containersText } from "./calc";
import { invoiceLines, packingBlocks, type InvoiceLine, type PriceRefs } from "./invoice-lines";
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
 * An ACT INV charge that goes by the containers (the user, 2026-12-18: "inland charges, loading,
 * insurance and others charge half if the container is one"): every charge line (INLAND, LOADING
 * & CO, CO, INSURANCE, EXPORT / LOCAL CHARGES, GYPSUM BOARD, a typed "FRT & OTHER" ...) but the
 * commission, the tax and the round-off; never an advance, discount or payment taken off.
 */
export function perContainerCharge(label: string): boolean {
  const kind = chargeKind(label);
  if (kind === "commission" || kind === "tax" || kind === "round") return false;
  // CO charges are one certificate per shipment: fixed, whatever the containers (the user, 2026-12-19).
  if (kind === "other" && /\bC\.?\s*O\.?\b|CERTIFICATE|ORIGIN/i.test(label)) return false;
  return !/ADVANCE|\bLESS\b|DISCOUNT|\bPAID\b|BALANCE|DEDUCT|REFUND|RECEIVED/i.test(label);
}

/**
 * A charge line that the containers change (the halving, and the card that shows it on ACT INV): its
 * name goes by them, and it is not a freight formula (that one counts its containers itself:
 * =3300*2*6.8). A typed freight ("ADD: FRT & OTHER 19000") is one.
 */
export function containerCharge(label: string, amount: WbCell | undefined): boolean {
  if (!amount || !perContainerCharge(label)) return false;
  return !(amount.f && chargeKind(label) === "freight");
}

/**
 * The charges for another number of containers: 9000 / 1800 / 400 for 2 containers are 4500 / 900 /
 * 200 for 1. A typed amount is scaled; "=4500*2" counts the containers. A freight formula is left to
 * the freight line's own count (=3300*2*6.8); commission and tax follow the goods, not the containers.
 */
function scalePerContainer(act: WbSheet, from: number, to: number) {
  if (!(from > 0) || !(to > 0) || from === to) return;
  const total = totalRowOf(act) ?? 40;
  for (let r = 17; r < total; r++) {
    const label = vText(act, `B${r}`);
    const e = act.cells[`E${r}`];
    if (!e || !containerCharge(label, e)) continue;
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

/** ACT INV's USD Amount when it is a fixed figure ("45646 ONLY.", no formula), else null. */
export function fixedUsdAmount(wb: Workbook | null | undefined): number | null {
  const act = wb ? sheetOf(wb, ACT) : undefined;
  const at = act ? usdAmountCell(act) : null;
  const c = act && at ? act.cells[at] : undefined;
  if (!c || c.f != null) return null;
  const m = String(c.v ?? "").trim().match(/^([\d,]+(?:\.\d+)?)\s*ONLY\.?$/i);
  return m ? Number(m[1].replace(/,/g, "")) : null;
}

/**
 * The China file's goods value (总货值) as the loading's USD Amount, a fixed figure as on the user's
 * files (the user, 2026-12-08; 145 of the 156 saved loadings with a China file have ACT INV's USD
 * Amount = its 总货值): it doesn't follow the rate or the total. INVOICE's USD Amount shows ACT
 * INV's. A USD party's ACT INV is in USD and its USD Amount is its own total (all 31 saved): it stays.
 */
export function withGoodsValue(wb: Workbook, usd: number): Workbook {
  const found = sheetOf(wb, ACT);
  const at = found ? usdAmountCell(found) : null;
  if (!found || !at || isUsdAct(found) || !(usd > 0)) return wb;
  const act: WbSheet = { ...found, cells: { ...found.cells } };
  put(act, at, { v: `${Math.round(usd)} ONLY.` }, S.label);
  return {
    sheets: wb.sheets.map((s) => {
      if (s.name === ACT) return act;
      const u = s.name === "INVOICE" ? rowOf(s, /^USD\s*AMOUNT/i) : null;
      if (!u) return s;
      const inv: WbSheet = { ...s, cells: { ...s.cells } };
      put(inv, `B${u}`, { f: `='${ACT}'!${at}` }, { font: "Century Gothic", size: 10, b: true });
      return inv;
    }),
  };
}
/** Whether the goods value can go in: ACT INV has a USD Amount row and is not a USD party's. */
export const takesGoodsValue = (wb: Workbook | null | undefined) => {
  const act = wb ? sheetOf(wb, ACT) : undefined;
  return Boolean(act && usdAmountCell(act) && !isUsdAct(act));
};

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
/** A container's heading the panel wrote on the Packing List (Sheet1's date line: ="" & Sheet1!A2). */
const PL_HEAD_RE = /^=\s*""\s*&\s*Sheet1!A\d+\s*$/i;
/** The rows under the Packing List's lines: packing, containers, quantity, amounts, E.&.O.E. */
const PL_END_A = /^(?:Packing|Total\s*Cont|Quantity|USD\s*Amount|RMB\s*Amount|E\.?\s*&\.?\s*O\.?\s*E)/i;
const PL_COLS = ["B", "C", "D", "E", "F", "G", "H"];

/** The table under the heading (MARKS & No's | PRODUCT DESCRIPTION ...): its first line row and the row under its lines. */
function tableRows(sheet: WbSheet): { hr: number; start: number; stop: number } | null {
  let hr = 14;
  for (let r = 8; r <= 20; r++) {
    if (/PRODUCT\s*DESCRIPTION/i.test(vText(sheet, `B${r}`)) || /^MARKS/i.test(vText(sheet, `A${r}`).trim())) {
      hr = r;
      break;
    }
  }
  // The first line: the N/M row just under the heading (a product heading may sit above it).
  let start = hr + 1;
  for (let r = hr + 1; r <= hr + 3; r++) {
    if (vText(sheet, `A${r}`).trim().toUpperCase() === "N/M") {
      start = r;
      break;
    }
  }
  // The row under the lines: the sums (TOTAL) row, or else packing / containers / quantity.
  for (let r = start; r <= start + 150; r++) {
    const sums = PL_COLS.some((col) => /^=\s*SUM\(/i.test(sheet.cells[`${col}${r}`]?.f ?? ""));
    if (sums || /TOTAL/i.test(vText(sheet, `B${r}`)) || PL_END_A.test(vText(sheet, `A${r}`).trim())) return r > start ? { hr, start, stop: r } : null;
  }
  return null;
}

/** Rows of the INVOICE / Packing List table from the N/M row, as on a new loading's sheets. */
const TABLE_ROWS = 7;
/** The template's amount of an empty row (=IF(OR(C15="",D15=""),"",C15*D15)): blank while the row is. */
const BLANK_AMT = /^=\s*IF\(\s*OR\(/i;

/**
 * The INVOICE / Packing List / Performa table as on a new loading's sheets (the user, 2026-12-08:
 * "just 7 rows then the total"; 2026-12-10: "Performa the same 7 rows in the middle"): 7 rows from
 * the N/M row (the Performa has none: from the row under the heading), or the lines typed in and one
 * blank row under them. The empty rows beyond are taken out as Excel's Delete Row does: the totals
 * move up, their sums follow. All 190 saved Performa sheets had rows 15-38 empty and the total on 39;
 * the template's has 15-21 and 22.
 */
function compactTable(wb: Workbook, name: "INVOICE" | "Packing List" | "Performa"): Workbook {
  const s = sheetOf(wb, name);
  const t = s ? tableRows(s) : null;
  if (!s || !t) return wb;
  let last = t.start - 1;
  for (let r = t.start; r < t.stop; r++) {
    const used = ["A", ...PL_COLS].some((col) => {
      const c = s.cells[`${col}${r}`];
      if (!c) return false;
      if (c.f != null) return !BLANK_AMT.test(c.f);
      if (c.v == null || String(c.v).trim() === "") return false;
      return !(col === "A" && r === t.start && String(c.v).trim().toUpperCase() === "N/M");
    });
    if (used) last = r;
  }
  const keep = Math.max(TABLE_ROWS, last - t.start + 2);
  const extra = t.stop - t.start - keep;
  return extra > 0 ? shiftSheet(wb, name, { axis: "r", at: t.start + keep, count: -extra }) : wb;
}

/** The Packing List without the lines the panel wrote there before (cells showing Sheet1), its table 7 rows. */
function clearPackingLines(wb: Workbook): Workbook {
  const pl0 = sheetOf(wb, "Packing List");
  const t = pl0 ? tableRows(pl0) : null;
  if (!pl0 || !t) return wb;
  const sheet: WbSheet = { ...pl0, cells: { ...pl0.cells } };
  for (let r = t.start; r < t.stop; r++)
    for (const col of PL_COLS) {
      const c = sheet.cells[`${col}${r}`];
      if (PL_LINK_RE.test(c?.f ?? "")) put(sheet, `${col}${r}`, null);
      else if (PL_HEAD_RE.test(c?.f ?? "")) {
        const s = { ...c!.s };
        delete s.b;
        sheet.cells[`${col}${r}`] = { s };
      }
    }
  return compactTable({ sheets: wb.sheets.map((sh) => (sh.name === "Packing List" ? sheet : sh)) }, "Packing List");
}

/**
 * A saved loading as it opens: no item lines on the INVOICE / Packing List (the panel's earlier ones
 * cleared) and the INVOICE's USD Amount showing ACT INV's. The Packing List's quantity stays as saved
 * (FPP290's file says 34064PCS where its lines add up to 34452): it follows Sheet1 once a line changes.
 */
export const withoutPanelLines = (wb: Workbook): Workbook => withLooks(compactTable(syncInvoiceLines(clearPackingLines(wb)), "Performa"));

/**
 * The Packing List's weight under its quantity (the user, 2026-12-18): "Weight:" with Sheet1's total
 * kg ("28,661.73 KGS"), one empty line between them; rows go in when the lines there are used.
 */
function withWeightLine(wb: Workbook, qtyRow: number, grandRow: number): Workbook {
  let pl = sheetOf(wb, "Packing List")!;
  const used = (r: number) => Boolean(vText(pl, `A${r}`).trim() || vText(pl, `B${r}`).trim() || pl.cells[`B${r}`]?.f);
  let out = wb;
  // A weight line right under the quantity (the panel's first way): it moves down one.
  const old = rowOf(pl, /^Weight/i, qtyRow);
  if (old === qtyRow + 1) {
    const cells = { ...pl.cells };
    for (const col of ["A", "B"]) cells[`${col}${old}`] = cells[`${col}${old}`]?.s ? { s: cells[`${col}${old}`]!.s } : {};
    pl = { ...pl, cells };
    out = { sheets: out.sheets.map((sh) => (sh.name === "Packing List" ? pl : sh)) };
  }
  const target = qtyRow + 2;
  if (!/^Weight/i.test(vText(pl, `A${target}`))) {
    const add = used(qtyRow + 1) ? 2 : used(target) ? 1 : 0;
    if (add) {
      out = shiftSheet(out, "Packing List", { axis: "r", at: add === 2 ? qtyRow + 1 : target, count: add });
      pl = sheetOf(out, "Packing List")!;
    }
  }
  const cells = { ...pl.cells };
  const labelStyle = cells[`A${qtyRow}`]?.s;
  const valueStyle = cells[`B${qtyRow}`]?.s;
  for (const col of ["A", "B"]) if (cells[`${col}${qtyRow + 1}`]) cells[`${col}${qtyRow + 1}`] = cells[`${col}${qtyRow + 1}`].s ? { s: cells[`${col}${qtyRow + 1}`].s } : {};
  cells[`A${target}`] = { v: "Weight:", ...(labelStyle ? { s: labelStyle } : {}) };
  cells[`B${target}`] = { f: `=TEXT(Sheet1!E${grandRow},"#,##0.00")&" KGS"`, ...(valueStyle ? { s: valueStyle } : {}) };
  return { sheets: out.sheets.map((sh) => (sh.name === "Packing List" ? { ...pl, cells } : sh)) };
}

/**
 * No sums row under the Packing List's lines (the user, 2026-12-19: "remove it, the total shows
 * below"): Quantity and Weight under the table give the pieces and the kg. The row of =SUM(...)
 * cells (with "Total:" or nothing beside them) goes, as Excel's Delete Row.
 */
function withoutPackingSums(wb: Workbook): Workbook {
  const pl = sheetOf(wb, "Packing List");
  const t = pl ? tableRows(pl) : null;
  if (!pl || !t) return wb;
  const r = t.stop;
  const sums = PL_COLS.some((c) => /^=\s*SUM\(/i.test(pl.cells[`${c}${r}`]?.f ?? ""));
  const label = ["A", "B"].map((c) => vText(pl, `${c}${r}`).trim()).join(" ").trim();
  if (!sums || (label && !/^Total\s*:?$/i.test(label))) return wb;
  return shiftSheet(wb, "Packing List", { axis: "r", at: r, count: -1 });
}

/**
 * One line over "E.&.O.E" across the page (the user, 2026-12-19: "why two dark lines, keep the
 * lower one"): the rows under the quantity lose their borders; the row just above E.&.O.E has a
 * thin bottom line from A to E, and E.&.O.E none of its own on top.
 */
function withOneEndLine(wb: Workbook): Workbook {
  const pl = sheetOf(wb, "Packing List");
  const e = pl ? rowOf(pl, /^E\.?\s*&\.?\s*O\.?\s*E/i) : null;
  const q = pl ? rowOf(pl, /^Quantity/i) : null;
  if (!pl || !e || !q || e <= q + 1) return wb;
  const cells = { ...pl.cells };
  const restyle = (a: string, change: (s: CellStyle) => CellStyle) => {
    const c = cells[a];
    const s = change({ ...(c?.s ?? {}) });
    cells[a] = { ...(c ?? {}), s };
  };
  for (let r = q; r < e; r++)
    for (const col of ["A", "B", "C", "D", "E"])
      restyle(`${col}${r}`, (s) => {
        delete s.bt;
        if (r === e - 1) s.bb = "thin";
        else delete s.bb;
        return s;
      });
  for (const col of ["A", "B", "C", "D", "E"]) if (cells[`${col}${e}`]?.s?.bt) restyle(`${col}${e}`, (s) => (delete s.bt, s));
  return { sheets: wb.sheets.map((sh) => (sh.name === "Packing List" ? { ...pl, cells } : sh)) };
}

/**
 * One empty line between the details (Shipped Per's two lines) and the table heading on the
 * Performa, the INVOICE and the Packing List (the user, 2026-12-19): a row goes in over the heading
 * when the row above it is used.
 */
export function withGapAboveTable(wb: Workbook): Workbook {
  let out = wb;
  for (const name of ["Performa", "INVOICE", "Packing List"]) {
    const sh = sheetOf(out, name);
    const t = sh ? tableRows(sh) : null;
    if (!sh || !t || t.hr < 3) continue;
    const r = t.hr - 1;
    const used = ["A", "B", "C", "D", "E"].some((c) => sh.cells[`${c}${r}`]?.f || String(sh.cells[`${c}${r}`]?.v ?? "").trim());
    if (used) out = shiftSheet(out, name, { axis: "r", at: t.hr, count: 1 });
  }
  return out;
}

/**
 * The Performa's Quantity and USD Amount under its table (the user, 2026-12-19): this loading's
 * pieces from Sheet1 ("9900 PCS") and ACT INV's USD amount, when empty or the file's own words.
 * "Total Value in USD" (the user, 2026-12-25: "the value doesn't come here"; it was "$ -" over an
 * empty table): the lines typed on the Performa added up, or while there are none ACT INV's USD amount.
 */
function withPerformaTotals(wb: Workbook, grandRow: number): Workbook {
  const perf = sheetOf(wb, "Performa");
  const act = sheetOf(wb, ACT);
  if (!perf || !act) return wb;
  const cells = { ...perf.cells };
  let changed = false;
  const fill = (re: RegExp, f: string) => {
    const r = rowOf(perf, re);
    if (!r) return;
    const c = cells[`B${r}`];
    const own = !c || (!c.f && !String(c.v ?? "").trim()) || /^=\s*TEXT\(\s*(?:ROUND\(E|Sheet1!D)/i.test(c.f ?? "");
    if (!own || c?.f === f) return;
    cells[`B${r}`] = { f, s: c?.s ?? { font: "Century Gothic", size: 10, b: true } };
    changed = true;
  };
  fill(/^Quantity/i, `=TEXT(Sheet1!D${grandRow},"0")&" PCS"`);
  const usd = usdAmountCell(act);
  if (usd) fill(/^USD\s*Amount/i, `='${ACT}'!${usd}`);
  const stop = tableRows(perf)?.stop;
  const sum = stop ? cells[`E${stop}`]?.f?.match(/^=\s*(SUM\([A-Z]+\d+:[A-Z]+\d+\))\s*$/i)?.[1] : null;
  // Only an amount in the panel's words ("45646 ONLY."): any other text can't be a number.
  const words = usd ? act.cells[usd] : undefined;
  const readable = words?.f ? /^=\s*TEXT\(.*&\s*" ONLY\."\s*$/i.test(words.f) : /^\s*[\d,]+\s*ONLY\.?\s*$/.test(String(words?.v ?? ""));
  if (stop && sum && readable && /USD/i.test(vText(perf, `B${stop}`))) {
    const amount = `("0"&SUBSTITUTE(SUBSTITUTE(SUBSTITUTE('${ACT}'!${usd},".",""),"ONLY",""),",",""))*1`;
    cells[`E${stop}`] = { ...cells[`E${stop}`], f: `=IF(${sum}=0,${amount},${sum})` };
    changed = true;
  }
  return changed ? { sheets: wb.sheets.map((sh) => (sh.name === "Performa" ? { ...perf, cells } : sh)) } : wb;
}

/** A free row of the table: nothing in B..H but the template's blank amount. */
const isFreeRow = (sheet: WbSheet, r: number) =>
  PL_COLS.every((col) => {
    const c = sheet.cells[`${col}${r}`];
    if (!c) return true;
    if (c.f != null) return BLANK_AMT.test(c.f);
    return c.v == null || String(c.v).trim() === "";
  });

type TableLine = { cells: Record<string, { v?: string | number | null; f?: string }>; bold?: boolean };

/**
 * Lines written into the free rows of a sheet's table, top down (rows typed on the sheet stay where
 * they are). Too few free rows: rows go in above the table's last row, as Excel's Insert Row, so the
 * sums under it take them in.
 */
function writeTableLines(wb0: Workbook, name: string, lines: TableLine[]): Workbook {
  let wb = wb0;
  let sheet0 = sheetOf(wb, name);
  let t = sheet0 ? tableRows(sheet0) : null;
  if (!sheet0 || !t || !lines.length) return wb;
  const freeRows = (sh: WbSheet, tt: { start: number; stop: number }) => {
    const out: number[] = [];
    for (let r = tt.start; r < tt.stop; r++) if (isFreeRow(sh, r)) out.push(r);
    return out;
  };
  let free = freeRows(sheet0, t);
  // One empty line between the last line and the total (the user, 2026-12-19): one free row more.
  if (free.length < lines.length + 1) {
    wb = shiftSheet(wb, name, { axis: "r", at: t.stop - 1, count: lines.length + 1 - free.length });
    sheet0 = sheetOf(wb, name)!;
    t = tableRows(sheet0);
    if (!t) return wb0;
    free = freeRows(sheet0, t);
  }
  const sheet: WbSheet = { ...sheet0, cells: { ...sheet0.cells } };
  lines.forEach((line, i) => {
    const r = free[i];
    if (r == null) return;
    for (const [col, cell] of Object.entries(line.cells)) {
      const a = `${col}${r}`;
      const base: CellStyle = sheet.cells[a]?.s ?? (col === "B" || col === "A" ? S.label : S.amount);
      const s = line.bold ? { ...base, b: true } : base;
      if (cell.f == null && (cell.v == null || cell.v === "")) sheet.cells[a] = { s };
      else sheet.cells[a] = { ...(cell.f != null ? { f: cell.f } : { v: cell.v }), s };
    }
  });
  return { sheets: wb.sheets.map((sh) => (sh.name === name ? sheet : sh)) };
}

/** The table's column whose heading says `re` (C..H), or null. */
function headCol(sheet: WbSheet, hr: number, re: RegExp): string | null {
  return ["C", "D", "E", "F", "G", "H"].find((c) => re.test(vText(sheet, `${c}${hr}`))) ?? null;
}
const sumOf = (col: string, rows: number[]) => `=${rows.map((r) => `Sheet1!${col}${r}`).join("+")}`;

/**
 * The Packing List's lines from Sheet1, container by container (the user, 2026-12-18; this replaces
 * "no item lines" of 2026-12-08): with more than one container, each starts with its Sheet1 date
 * line in bold; under it each item of that container once, in the standard quotation order, with its
 * kg and pieces added up from Sheet1. Lines the panel wrote before are cleared first; anything typed
 * on the sheet stays, and so do the product heading, N/M, the sums row and "Packing: IN BULK". The
 * quantity line takes this loading's pieces from Sheet1's total.
 */
export function syncPackingList(wb: Workbook, doc: Pick<LoadingDoc, "containers" | "items" | "loading_date">): Workbook {
  const pl0 = sheetOf(clearPackingLines(wb), "Packing List");
  if (!pl0) return wb;
  const t = tableRows(pl0);
  const sheet: WbSheet = { ...pl0, cells: { ...pl0.cells } };

  // Quantity: "NNNNPCS ONLY." (the last shipment's, or the panel's sum of its old lines) -> this loading's.
  const layout = sheet1Layout(doc);
  const qtyRow = rowOf(sheet, /^Quantity/i, t?.stop ?? 1);
  const q = qtyRow ? sheet.cells[`B${qtyRow}`] : undefined;
  const oldPcs = q?.f ? /^=\s*TEXT\(\s*(?:SUM\(.*|Sheet1!D\d+\s*,.*)PCS(?: ONLY\.)?"\s*$/i.test(q.f) : /^\s*\d[\d,]*\s*PCS/i.test(vText(sheet, `B${qtyRow}`));
  const hasItems = doc.items.some((i) => i.description.trim());
  // Empty too (the user, 2026-12-18: "the total quantity does not come").
  const qtyEmpty = qtyRow != null && !q?.f && !vText(sheet, `B${qtyRow}`).trim();
  if (qtyRow && (oldPcs || qtyEmpty) && hasItems) put(sheet, `B${qtyRow}`, { f: `=TEXT(Sheet1!D${layout.grandRow},"0")&" PCS"` });
  let out: Workbook = { sheets: wb.sheets.map((sh) => (sh.name === "Packing List" ? sheet : sh)) };
  if (qtyRow && hasItems) out = withWeightLine(out, qtyRow, layout.grandRow);
  if (!t) return out;

  const kgCol = headCol(sheet, t.hr, /KG/i);
  // TOT PCS (or a quantity column that is not the kg one).
  const pcsCol =
    headCol(sheet, t.hr, /PCS|PIECE/i) ??
    ["C", "D", "E", "F", "G", "H"].find((c) => c !== kgCol && /QN?TY|QUANTITY/i.test(vText(sheet, `${c}${t.hr}`))) ??
    (kgCol === "C" ? "D" : "C");
  const blocks = packingBlocks(layout);
  const many = blocks.length > 1;
  const lines: TableLine[] = [];
  blocks.forEach((b, i) => {
    // One empty line between two containers (the user, 2026-12-19).
    if (i > 0) lines.push({ cells: {} });
    if (many) lines.push({ cells: { B: { f: `=""&Sheet1!A${b.dateRow}` } }, bold: true });
    for (const l of b.lines) {
      const cells: TableLine["cells"] = { B: { f: `=Sheet1!A${l.rows[0]}` }, [pcsCol]: { f: sumOf("D", l.rows) } };
      if (kgCol && kgCol !== pcsCol) cells[kgCol] = { f: sumOf("E", l.rows) };
      lines.push({ cells });
    }
  });
  return withOneEndLine(withoutPackingSums(writeTableLines(out, "Packing List", lines)));
}

/** The INVOICE unit price the panel writes: the final RMB price in USD, =ROUND(12.5/6.8,4). */
const OWN_PRICE = /^=\s*ROUND\(\s*-?[\d.]+\s*\/\s*[\d.]+\s*,\s*\d+\s*\)\s*$/i;

/**
 * An INVOICE cell the panel made from Sheet1 (or its own QNTY × UNIT PRICE), or the template's
 * empty-row amount (=IF(OR(C15="",D15=""),"",C15*D15), blank while the row is).
 */
const INV_OWN = (f: string) =>
  /^=[\s()+\-*/.,\d]*(?:Sheet1![A-H]\d+[\s()+\-*/.,\d]*)+$/i.test(f) ||
  OWN_PRICE.test(f) ||
  (/^=\s*(?:IF|ROUND)\(/i.test(f) && /Sheet1!/i.test(f)) ||
  /^=\s*[C-H]\d+\s*\*\s*[C-H]\d+\s*$/i.test(f) ||
  /^=\s*IF\(\s*OR\(\s*[C-H]\d+\s*=\s*""\s*,\s*[C-H]\d+\s*=\s*""\s*\)\s*,\s*""\s*,\s*[C-H]\d+\s*\*\s*[C-H]\d+\s*\)\s*$/i.test(f);

/**
 * The INVOICE's lines (the user, 2026-12-18; this replaces "no item lines" of 2026-12-08): each item
 * of Sheet1 once (all containers added up), in the standard quotation order, at its FINAL price
 * (invoice-lines.ts) in USD: the description shows Sheet1's, the quantity adds up Sheet1's pieces (or
 * kg when the column says QNTY IN KGS, the price then per kg), the amount is QNTY × UNIT PRICE. Lines
 * the panel wrote before are cleared first; rows typed on the INVOICE stay. Without `fill` (a saved
 * loading as it opens) only the old lines are cleared. Its USD Amount, when empty or the panel's words
 * of its own total, shows ACT INV's: the China file's 总货值 once a China file is uploaded.
 */
export function syncInvoiceLines(wb0: Workbook, fill?: { lines: InvoiceLine[] }): Workbook {
  const old = sheetOf(wb0, "INVOICE");
  if (!old) return wb0;
  const t0 = tableRows(old);
  const cleared: WbSheet = { ...old, cells: { ...old.cells } };
  if (t0) {
    for (let r = t0.start; r < t0.stop; r++) {
      if (!PL_COLS.some((col) => /Sheet1!/i.test(cleared.cells[`${col}${r}`]?.f ?? ""))) continue;
      // The panel's cells of the row: its formulas, and the unit price it writes as a number.
      for (const col of PL_COLS) {
        const c = cleared.cells[`${col}${r}`];
        if (INV_OWN(c?.f ?? "") || (col !== "B" && c?.f == null && typeof c?.v === "number")) put(cleared, `${col}${r}`, null);
      }
    }
  }
  // Its table 7 rows (the totals and the words under it move up with it).
  const wb = compactTable({ sheets: wb0.sheets.map((sh) => (sh.name === "INVOICE" ? cleared : sh)) }, "INVOICE");
  const inv0 = sheetOf(wb, "INVOICE")!;
  const t = tableRows(inv0);
  const sheet: WbSheet = { ...inv0, cells: { ...inv0.cells } };
  const amtCol = (t && ["C", "D", "E", "F", "G", "H"].find((c) => /AMT|AMOUNT|VALUE/.test(vText(inv0, `${c}${t.hr}`).toUpperCase()))) || "E";
  const usdRow = rowOf(sheet, /^USD\s*AMOUNT/i, t?.stop ?? 1);
  const usdCell = usdRow ? sheet.cells[`B${usdRow}`] : undefined;
  const ownWords = t ? `=TEXT(ROUND(${amtCol}${t.stop},0),"0")&" ONLY."` : null;
  const actSheet = sheetOf(wb, ACT);
  const actUsd = actSheet ? usdAmountCell(actSheet) : null;
  if (usdRow && actUsd && ((!vText(sheet, `B${usdRow}`).trim() && !usdCell?.f) || (ownWords != null && usdCell?.f === ownWords))) {
    put(sheet, `B${usdRow}`, { f: `='${ACT}'!${actUsd}` }, { font: "Century Gothic", size: 10, b: true });
  }
  const out: Workbook = { sheets: wb.sheets.map((sh) => (sh.name === "INVOICE" ? sheet : sh)) };
  if (!fill?.lines.length || !t) return out;
  const qtyCol = headCol(sheet, t.hr, /QN?TY|QUANTITY/i) ?? "C";
  const priceCol = headCol(sheet, t.hr, /PRICE|RATE/i) ?? "D";
  // All in RMB (the user, 2026-12-18): the unit price is the final RMB price per piece as it is, so
  // the quantity is pieces and the amount RMB. The headings say so (QNTY IN KGS -> QNTY IN PCS, AMT
  // IN USD -> AMT IN RMB, Total Value in USD -> in RMB).
  const heading = (a: string, text: string) => {
    if (text !== vText(sheet, a)) put(sheet, a, { v: text });
  };
  heading(`${qtyCol}${t.hr}`, vText(sheet, `${qtyCol}${t.hr}`).replace(/\bKGS?\b|\bKILOS?\b/i, "PCS") || "QNTY IN PCS");
  heading(`${amtCol}${t.hr}`, vText(sheet, `${amtCol}${t.hr}`).replace(/\bUSD\b|US\$|\$/i, "RMB") || "AMT IN RMB");
  const lines: TableLine[] = fill.lines.map((l) => ({
    cells: {
      B: { f: `=Sheet1!A${l.rows[0]}` },
      [qtyCol]: { f: sumOf("D", l.rows) },
      [priceCol]: { v: l.final == null ? null : Math.round(l.final * 1e4) / 1e4 },
      [amtCol]: { f: "" },
    },
  }));
  // The amount: QNTY × UNIT PRICE (blank while either is), on the row each line lands on.
  const written = writeTableLines({ sheets: out.sheets.map((sh) => (sh.name === "INVOICE" ? sheet : sh)) }, "INVOICE", lines);
  const inv = sheetOf(written, "INVOICE")!;
  const tt = tableRows(inv);
  if (!tt) return written;
  const cells = { ...inv.cells };
  const noDollar = (a: string) => {
    const c = cells[a];
    if (c?.s?.fmt && DOLLAR.test(c.s.fmt)) cells[a] = { ...c, s: { ...c.s, fmt: c.s.fmt.replace(DOLLAR, "") } };
    DOLLAR.lastIndex = 0;
  };
  for (let r = tt.start; r < tt.stop; r++) {
    if (cells[`${amtCol}${r}`]?.f === "") cells[`${amtCol}${r}`] = { ...cells[`${amtCol}${r}`], f: `=IF(OR(${qtyCol}${r}="",${priceCol}${r}=""),"",${qtyCol}${r}*${priceCol}${r})` };
    noDollar(`${amtCol}${r}`);
  }
  // The total: "in RMB", no "$" before it.
  noDollar(`${amtCol}${tt.stop}`);
  for (const col of ["A", "B", "C", "D"]) {
    const a = `${col}${tt.stop}`;
    const text = vText(inv, a);
    if (/\bUSD\b/i.test(text)) cells[a] = { ...cells[a], v: text.replace(/\bUSD\b/i, "RMB") };
  }
  return { sheets: written.sheets.map((sh) => (sh.name === "INVOICE" ? { ...inv, cells } : sh)) };
}

/** INVOICE row -> the Sheet1 row its line shows (=Sheet1!A17), for the price columns beside it on the screen. */
export function invoiceLineRows(wb: Workbook): Map<number, number> {
  const out = new Map<number, number>();
  const inv = sheetOf(wb, "INVOICE");
  const t = inv ? tableRows(inv) : null;
  if (!inv || !t) return out;
  for (let r = t.start; r < t.stop; r++) {
    const m = (inv.cells[`B${r}`]?.f ?? "").match(/^=\s*Sheet1!A(\d+)\s*$/i);
    if (m) out.set(r, Number(m[1]));
  }
  return out;
}

/** A heading label of the details block (Consignee:, Date:, Invoice No:, Payment Term:, ...): bold text ending in ":". */
const isHeadLabel = (c: WbCell | undefined) => !!c?.s?.b && typeof c.v === "string" && /:\s*$/.test(c.v);

/**
 * The details block's heading labels the same size. On all 190 loadings ACT INV, INVOICE and the
 * Packing List have "Payment Term:" at size 9 and the other labels at 10, so it looked lighter (the
 * user, 2026-12-08: "make payment term dark too"). A label smaller than most of them is raised to
 * their size. Nothing else about it changes, and the values beside the labels stay as they are.
 */
export function withEvenLabels(wb: Workbook): Workbook {
  let changed = false;
  const sheets = wb.sheets.map((sh) => {
    if (!(INVOICE_SHEETS as readonly string[]).includes(sh.name)) return sh;
    const at: string[] = [];
    for (let r = 6; r <= 14; r++) for (const col of ["A", "C"]) if (isHeadLabel(sh.cells[`${col}${r}`]) && sh.cells[`${col}${r}`].s?.size) at.push(`${col}${r}`);
    const tally = new Map<number, number>();
    for (const a of at) tally.set(sh.cells[a].s!.size!, (tally.get(sh.cells[a].s!.size!) ?? 0) + 1);
    const [size, most] = [...tally].sort((x, y) => y[1] - x[1] || y[0] - x[0])[0] ?? [0, 0];
    const low = at.filter((a) => sh.cells[a].s!.size! < size);
    if (most < 2 || !low.length) return sh;
    changed = true;
    const cells = { ...sh.cells };
    for (const a of low) cells[a] = { ...cells[a], s: { ...cells[a].s, size } };
    return { ...sh, cells };
  });
  return changed ? { sheets } : wb;
}

/** The consignee's name on the user's INVOICE (all 196 saved loadings): Book Antiqua 10, bold. */
const NAME_LOOK = { font: "Book Antiqua", size: 10 };
/** The consignee's address lines on the user's INVOICE: Book Antiqua 8, not bold. */
const ADDRESS_LOOK = { font: "Book Antiqua", size: 8 };

/**
 * The consignee under "Consignee:" one way on the first 4 sheets (the user, 2026-12-18: "the name
 * dark and the address not dark and small, fixed, on the first 4 sheets"): its name (row 8) bold,
 * its address lines (rows 9-10) not bold and smaller, in the INVOICE's look (Book Antiqua 10 bold /
 * 8; the user's files had ACT INV's address bold 10 and the Performa's typed in plain 11). Only the
 * look changes; a sheet without "Consignee:" over it is left alone.
 */
export function withConsigneeLook(wb: Workbook): Workbook {
  const inv = sheetOf(wb, "INVOICE");
  const invName = inv?.cells.A8?.s;
  const invAddr = inv?.cells.A9?.s;
  const name = invName?.b && invName.font ? { font: invName.font, size: invName.size ?? NAME_LOOK.size } : NAME_LOOK;
  const address = invAddr && !invAddr.b && invAddr.font && (invAddr.size ?? 99) < name.size ? { font: invAddr.font, size: invAddr.size ?? ADDRESS_LOOK.size } : ADDRESS_LOOK;
  let changed = false;
  const sheets = wb.sheets.map((sh) => {
    if (!(LETTERHEAD_SHEETS as readonly string[]).includes(sh.name) || !/^\s*Consignee/i.test(vText(sh, "A7"))) return sh;
    let cells: Record<string, WbCell> | null = null;
    const look = (a: string, want: { font: string; size: number }, bold: boolean) => {
      const c = sh.cells[a];
      const s0: CellStyle = c?.s ?? {};
      if (s0.font === want.font && s0.size === want.size && Boolean(s0.b) === bold && s0.h) return;
      const s: CellStyle = { ...s0, font: want.font, size: want.size, h: s0.h ?? "left" };
      if (bold) s.b = true;
      else delete s.b;
      cells ??= { ...sh.cells };
      cells[a] = { ...(c ?? {}), s };
    };
    look("A8", name, true);
    look("A9", address, false);
    look("A10", address, false);
    if (!cells) return sh;
    changed = true;
    return { ...sh, cells };
  });
  return changed ? { sheets } : wb;
}

const labelWords = (t: string) => t.toUpperCase().replace(/[^A-Z]+/g, " ").trim();

/**
 * The Performa's details filled as the other sheets have them (the user, 2026-12-18: "in the
 * Performa all the details come"): beside each label (Invoice No:, Payment Term:, Terms:, Shipped
 * Per: ...) ACT INV's value of the same label by formula, as the INVOICE takes them; Delivery: is the
 * shipping (ACT INV's Shipped Per, both lines). Date: is Sheet1's date (withHeaderDate); a value
 * that is already a formula stays.
 */
export function withPerformaDetails(wb: Workbook): Workbook {
  const act = sheetOf(wb, ACT);
  const perf = sheetOf(wb, "Performa");
  if (!act || !perf) return wb;
  const actRow = new Map<string, number>();
  for (let r = 6; r <= 14; r++) {
    const l = labelWords(vText(act, `C${r}`));
    if (l && !actRow.has(l)) actRow.set(l, r);
  }
  let cells: Record<string, WbCell> | null = null;
  for (let r = 6; r <= 14; r++) {
    const l = labelWords(vText(perf, `C${r}`));
    if (!l || l === "DATE" || perf.cells[`D${r}`]?.f) continue;
    let f: string | null = null;
    if (l === "DELIVERY") {
      const sp = actRow.get("SHIPPED PER");
      if (sp) f = `=TRIM('${ACT}'!D${sp}&" "&'${ACT}'!D${sp + 1})`;
    } else if (actRow.has(l)) f = `='${ACT}'!D${actRow.get(l)}`;
    if (!f) continue;
    cells ??= { ...perf.cells };
    cells[`D${r}`] = { f, s: perf.cells[`D${r}`]?.s ?? act.cells[`D${actRow.get(l) ?? r}`]?.s ?? { font: "Century Gothic", size: 9, b: true, h: "left" } };
  }
  return cells ? { sheets: wb.sheets.map((sh) => (sh.name === "Performa" ? { ...perf, cells: cells! } : sh)) } : wb;
}

/** The font most of these cells have, or null. */
function mostFont(cells: (WbCell | undefined)[]): string | null {
  const tally = new Map<string, number>();
  for (const c of cells) if (c?.s?.font) tally.set(c.s.font, (tally.get(c.s.font) ?? 0) + 1);
  return [...tally].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;
}

/**
 * The details labels (Consignee:, Date:, Invoice No: ...) and the table headings (MARKS & No's ...)
 * of every invoice sheet in ACT INV's fonts (the user, 2026-12-18: "all dark blue, why is the
 * Performa not"). On all 196 saved loadings the Performa's labels are Courier New and its headings
 * Arial, where ACT INV, INVOICE and the Packing List have Century Gothic: the same blue looked pale
 * in Courier New's thin letters. Only the font changes; colour, size, bold and the values stay.
 */
export function withActFonts(wb: Workbook): Workbook {
  const act = sheetOf(wb, ACT);
  if (!act) return wb;
  const labelsOf = (sh: WbSheet) => {
    const at: string[] = [];
    for (let r = 6; r <= 14; r++) for (const col of ["A", "C"]) if (isHeadLabel(sh.cells[`${col}${r}`])) at.push(`${col}${r}`);
    return at;
  };
  const HEAD_COLS = ["A", "B", "C", "D", "E", "F", "G", "H"];
  const headsOf = (sh: WbSheet) => {
    const t = tableRows(sh);
    return t ? HEAD_COLS.map((col) => `${col}${t.hr}`).filter((a) => sh.cells[a]?.s?.b && String(sh.cells[a]?.v ?? "").trim()) : [];
  };
  const labelFont = mostFont(labelsOf(act).map((a) => act.cells[a]));
  const headFont = mostFont(headsOf(act).map((a) => act.cells[a]));
  if (!labelFont && !headFont) return wb;
  let changed = false;
  const sheets = wb.sheets.map((sh) => {
    if (sh.name === ACT || !(INVOICE_SHEETS as readonly string[]).includes(sh.name)) return sh;
    let cells: Record<string, WbCell> | null = null;
    const setFont = (a: string, font: string | null) => {
      const c = sh.cells[a];
      if (!font || !c?.s || c.s.font === font) return;
      cells ??= { ...sh.cells };
      cells[a] = { ...c, s: { ...c.s, font } };
    };
    for (const a of labelsOf(sh)) setFont(a, labelFont);
    for (const a of headsOf(sh)) setFont(a, headFont);
    if (!cells) return sh;
    changed = true;
    return { ...sh, cells };
  });
  return changed ? { sheets } : wb;
}

/** A dollar sign in a number format: "$", [$$-409], \$ or a bare $ (not the [$¥-804] kind). */
const DOLLAR = /\[\$\$[^\]]*\]|"\$"|\\\$|(?<!\[)\$/g;

/**
 * ACT INV's "Total CNF Value in RMB" without a "$" in front (the user, 2026-12-08: "why dollars
 * before the RMB amount?"). The user's files give that cell Excel's Accounting "$" format on all
 * 155 RMB loadings. It keeps the Accounting look (aligned, double underline) without the sign. A USD
 * party's total ("in USD") keeps its "$".
 */
export function withoutDollarOnRmb(wb: Workbook): Workbook {
  const act = sheetOf(wb, ACT);
  const total = act ? totalRowOf(act) : null;
  const cell = act && total ? act.cells[`E${total}`] : undefined;
  const fmt = cell?.s?.fmt;
  if (!act || !total || !cell || !fmt || !/RMB/i.test(vText(act, `B${total}`)) || !fmt.match(DOLLAR)) return wb;
  const sheet: WbSheet = { ...act, cells: { ...act.cells, [`E${total}`]: { ...cell, s: { ...cell.s, fmt: fmt.replace(DOLLAR, "") } } } };
  return { sheets: wb.sheets.map((sh) => (sh.name === ACT ? sheet : sh)) };
}

/** How the sheets look, as the user wants them: the labels one size, no "$" on an RMB total. */
/** Cells cleared to undefined taken out: shiftSheet moves every cell there is. */
const withoutHoles = (wb: Workbook): Workbook => ({ ...wb, sheets: wb.sheets.map((s) => (Object.values(s.cells).includes(undefined as never) ? { ...s, cells: Object.fromEntries(Object.entries(s.cells).filter(([, c]) => c)) } : s)) });
/** Empty lines between ACT INV's last charge and its total (the user, 2026-12-25: "just the 5-6 line gap"). */
const ACT_GAP = 5;
/** ACT INV with at most ACT_GAP empty lines above its total; the rest go as Excel's Delete Row does. */
export function compactAct(wb: Workbook): Workbook {
  const act = sheetOf(wb, ACT);
  const total = act ? totalRowOf(act) : null;
  if (!act || !total) return wb;
  const filled = Object.entries(act.cells).flatMap(([a, c]) => {
    const r = Number(a.replace(/^[A-Z]+/, ""));
    return r < total && ((c?.f != null && !BLANK_AMT.test(c.f)) || (c?.v != null && String(c.v).trim() !== "")) ? [r] : [];
  });
  // Never above row 17: the goods line and the first charge under it.
  const first = Math.max(17, ...filled) + 1 + ACT_GAP;
  return total > first ? shiftSheet(withoutHoles(wb), ACT, { axis: "r", at: first, count: first - total }) : wb;
}

const withLooks = (wb: Workbook): Workbook => compactAct(withoutDollarOnRmb(withEvenLabels(withActFonts(withConsigneeLook(withPerformaDetails(wb))))));

/**
 * The Packing List and the INVOICE after Sheet1, the containers, the rate or the prices changed:
 * their lines from Sheet1 (the INVOICE's at the final prices, from the client's quotations and
 * previous loadings in `refs`).
 */
/**
 * Every "Date:" of the invoice sheets shows the date of Sheet1's date line (the user, 2026-12-18:
 * "the header date in all the date fields"): the value beside each "Date:" label, unless it is a
 * formula (INVOICE / Packing List take ACT INV's).
 */
export function withHeaderDate(wb: Workbook, date: string | null | undefined): Workbook {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return wb;
  let changed = false;
  const sheets = wb.sheets.map((sh) => {
    if (!(INVOICE_SHEETS as readonly string[]).includes(sh.name)) return sh;
    let cells: Record<string, WbCell> | null = null;
    for (let r = 5; r <= 13; r++)
      for (const [lc, vc] of [["A", "B"], ["C", "D"]]) {
        if (!/^\s*Date\s*:?\s*$/i.test(vText(sh, `${lc}${r}`))) continue;
        const c = sh.cells[`${vc}${r}`];
        if (c?.f || c?.v === date) continue;
        cells ??= { ...sh.cells };
        cells[`${vc}${r}`] = { ...(c ?? {}), v: date, s: c?.s ?? { font: "Century Gothic", size: 9, b: true, h: "left", fmt: "d-mmm-yy" } };
      }
    if (!cells) return sh;
    changed = true;
    return { ...sh, cells };
  });
  return changed ? { sheets } : wb;
}

/**
 * The C.O's details (the user, 2026-12-19: "in the C.O the details we have"): beside its labels in
 * column A, the consignee (name, then the address lines under it), invoice no. and B/L no. from ACT
 * INV by formula, the container numbers and the products of this loading. A value already a formula
 * stays; Date: comes from withHeaderDate.
 */
export function withCoDetails(wb: Workbook, doc: Pick<LoadingDoc, "containers"> & { description?: string }): Workbook {
  const co = sheetOf(wb, "C.O");
  if (!co || !sheetOf(wb, ACT)) return wb;
  const cells = { ...co.cells };
  let changed = false;
  const set = (a: string, cell: { v?: string | null; f?: string }) => {
    if (cells[a]?.f || (cell.f != null ? cells[a]?.f === cell.f : cells[a]?.v === cell.v)) return;
    const s0 = cells[a]?.s ?? { font: "Century Gothic", size: 10, h: "left" };
    cells[a] = { ...(cell.f != null ? { f: cell.f } : { v: cell.v ?? null }), s: s0 };
    changed = true;
  };
  const containers = doc.containers.map((c) => c.number.trim()).filter(Boolean).join(", ");
  for (let r = 5; r <= 20; r++) {
    const l = labelWords(vText(co, `A${r}`));
    if (l === "CONSIGNEE") {
      set(`B${r}`, { f: `='${ACT}'!A8` });
      set(`B${r + 1}`, { f: `='${ACT}'!A9` });
      set(`B${r + 2}`, { f: `='${ACT}'!A10` });
      // The name dark, the address light and small, as on the other sheets (the user, 2026-12-19).
      const looks: [string, CellStyle][] = [
        [`B${r}`, { ...NAME_LOOK, b: true, h: "left" }],
        [`B${r + 1}`, { ...ADDRESS_LOOK, h: "left" }],
        [`B${r + 2}`, { ...ADDRESS_LOOK, h: "left" }],
      ];
      for (const [a2, look] of looks) {
        const c = cells[a2];
        if (c && JSON.stringify(c.s) !== JSON.stringify(look)) {
          cells[a2] = { ...c, s: look };
          changed = true;
        }
      }
    } else if (l === "INVOICE NO") set(`B${r}`, { f: `='${ACT}'!D8` });
    else if (l === "B L NO") set(`B${r}`, { f: `='${ACT}'!D9` });
    else if (l === "CONTAINER NO" && containers) set(`B${r}`, { v: containers });
    else if (l === "PRODUCTS" && doc.description?.trim()) set(`B${r}`, { v: doc.description.trim() });
  }
  return changed ? { sheets: wb.sheets.map((sh) => (sh.name === "C.O" ? { ...co, cells } : sh)) } : wb;
}

export function syncSheetLines(
  wb: Workbook,
  doc: Pick<LoadingDoc, "containers" | "items" | "loading_date" | "usd_rate"> & { description?: string; increase_pct?: number | null; line_pct?: Readonly<Record<string, number>> },
  refs?: PriceRefs,
): Workbook {
  const pl = syncPackingList(withGapAboveTable(withCoDetails(withHeaderDate(wb, doc.containers.find((c) => /^\d{4}-\d{2}-\d{2}$/.test(c.date))?.date ?? doc.loading_date), doc)), doc);
  const { lines } = invoiceLines(sheet1Layout(doc), refs, doc.increase_pct ?? null, doc.line_pct ?? {});
  // The Performa's table 7 rows too (2026-12-10), as the INVOICE's and the Packing List's.
  return withLooks(compactTable(withPerformaTotals(syncInvoiceLines(pl, { lines }), sheet1Layout(doc).grandRow), "Performa"));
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
const chargeWords = (label: string) => label.toUpperCase().replace(/[^A-Z]+/g, " ").trim();

/**
 * The previous loading's ACT INV row with the same charge as `label` (the same words, its numbers
 * aside: "OCEAN FREIGHT USD 700 X 2 CONT." = "... X 1 CONT."), else the only row of its kind; null
 * when there is none.
 */
export function sameChargeRow(prev: Workbook, label: string): number | null {
  const act = sheetOf(prev, ACT);
  if (!act || !label.trim()) return null;
  const total = totalRowOf(act) ?? 40;
  const want = chargeWords(label);
  const kind = chargeKind(label);
  const ofKind: number[] = [];
  for (let r = 17; r < total; r++) {
    const l = vText(act, `B${r}`);
    if (!l.trim()) continue;
    if (chargeWords(l) === want) return r;
    if (chargeKind(l) === kind) ofKind.push(r);
  }
  return ofKind.length === 1 && kind !== "other" ? ofKind[0] : null;
}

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

/** The sheets that carry the shipping company's letterhead (the user, 2026-12-18: "the first 4"; Sheet1 and the C.O not). */
export const LETTERHEAD_SHEETS = ["Performa", "ACT INV", "INVOICE", "Packing List", "C.O"] as const;
const oneSpace = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The shipping company on the letterhead: its name in A1 and its address in A2 of Performa, ACT INV,
 * INVOICE and the Packing List, each cell keeping its font, size, colour and merge.
 */
export function withShippingCompany(wb: Workbook, company: { name: string; address: string | null }): Workbook {
  const name = oneSpace(company.name);
  const address = oneSpace(company.address ?? "");
  return {
    sheets: wb.sheets.map((sh) => {
      if (!(LETTERHEAD_SHEETS as readonly string[]).includes(sh.name)) return sh;
      const sheet: WbSheet = { ...sh, cells: { ...sh.cells } };
      put(sheet, "A1", { v: name }, { font: "Bangle", size: 20, b: true, color: "#FF0000", h: "center" });
      put(sheet, "A2", address ? { v: address } : null, { font: "Garamond", size: 11, h: "center" });
      return sheet;
    }),
  };
}

/** The company name on the letterhead (ACT INV's A1, else the first of the 4 sheets that has one), or "". */
export function letterheadName(wb: Workbook | null | undefined): string {
  if (!wb) return "";
  for (const n of [ACT, ...LETTERHEAD_SHEETS]) {
    const s = sheetOf(wb, n);
    const t = s ? oneSpace(vText(s, "A1")) : "";
    if (t) return t;
  }
  return "";
}
