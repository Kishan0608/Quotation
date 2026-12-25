import { itemMoreCols, joinCells } from "../import/item-cells";
import { codeInTitle, parseLoadingCode } from "./code";
import { clientLength, keptLength } from "./prices";
import type { LoadingContainer, LoadingItem } from "./types";

export type Cell = string | number | boolean | Date | null | undefined;

/**
 * What a loading sheet holds: the China team's loading file ("FPP258 DEEPAK 2026-10-15.xlsx":
 * SUPPLIER | ITEMS NO. | ITEMS | WT IN KGS | RMB/PCS | QTY | TOTAL KG | AMOUNT | LENGTH |
 * LOADING CHARGES | TOTAL, one block per container) or the item sheet of a client loading file
 * (Sheet1: ITEMS | WT IN KGS | RMB/PCS | QTY | TOTAL KG | AMOUNT | LENGTH). The client's details
 * stand on the right of the table; each container block starts with its date / container line.
 */
export type LoadingSheet = {
  loadingNo: number | null;
  /** The series in front of the number ("FPP"), when the title starts with the loading's name. */
  series: string | null;
  title: string;
  date: string | null;
  containers: LoadingContainer[];
  /** Prices as on the sheet: China prices on a China file. */
  items: (LoadingItem & { sheetLength: string })[];
  clientInfo: string[];
  clientInfo2: string[];
  shippingLine: string;
  blNo: string;
  containerType: string;
  /** The sheet is the China team's (has SUPPLIER / ITEMS NO. / LOADING CHARGES columns). */
  china: boolean;
  /** Where the table stands (0-based rows and columns), to keep the file's cells around it. */
  frame: SheetFrame;
  /** The goods value in USD under the table ("总货值： $45,646"): the invoice's USD Amount. null: none. */
  goodsUsd: number | null;
  /** How many 总货值 figures the sheet has (more than one: the lowest is goodsUsd). */
  goodsCount: number;
};

/**
 * The China team's goods value under the table: "总货值：" / "货值:" with the USD figure right of it
 * (225 of the 227 China files). Two figures side by side are ACUAL / DECLARE or one marked REVISED
 * VALUE / ACUAL VALUE in the row above: the declared / revised one is the invoice's (FPP108, FPP139).
 */
function goodsValue(rows: Cell[][], from: number): { value: number | null; count: number } {
  const money = (v: Cell) => {
    if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : null;
    const s = text(v).replace(/^USD/i, "").replace(/[$,\s]/g, "");
    return /^\d+(\.\d+)?$/.test(s) && Number(s) > 0 ? Number(s) : null;
  };
  let value: number | null = null;
  let count = 0;
  for (let r = Math.max(0, from); r < rows.length; r++) {
    const row = rows[r] ?? [];
    for (let c = 0; c < row.length; c++) {
      const t = text(row[c]);
      if (!/货值/.test(t)) continue;
      // "总货值：$45,646" in one cell, else the figures right of the label.
      const inside = money(t.replace(/^.*货值\s*[:：]?\s*/, ""));
      const figures = inside != null ? [{ v: inside, above: "" }] : [1, 2, 3].flatMap((k) => {
        const v = money(row[c + k]);
        return v == null ? [] : [{ v, above: text(rows[r - 1]?.[c + k]).toUpperCase() }];
      });
      const pick = figures.find((x) => /REVISED|DECLARE/.test(x.above)) ?? figures.find((x) => !/ACU?T?UAL/.test(x.above)) ?? figures[0];
      if (!pick) continue;
      value = pick.v;
      count++;
    }
  }
  return { value, count };
}

/**
 * The table on the sheet: per container its heading row and totals row (null: none found), the
 * row adding the containers up (null: none), the columns that make Sheet1's A..G (ITEMS, WT IN KGS,
 * RMB/PCS, QTY, TOTAL KG, AMOUNT, LENGTH; -1 = missing) and the first column after the table (the
 * measured wall, Sheet1's H). A China sheet's SUPPLIER / ITEMS NO. / LOADING CHARGES / TOTAL are
 * not on the client's Sheet1.
 */
export type SheetFrame = { heads: number[]; totals: (number | null)[]; grand: number | null; table: number[]; side: number | null };

type Cols = { item: number; qty: number; wt?: number; price?: number; totalKg?: number; amount?: number; length?: number; code?: number; total?: number; loading?: number; supplier?: number; last: number; itemMore: number[] };

const DATE_LINE = /^\s*(\d{4})[-./](\d{1,2})[-./](\d{1,2})\s*(.*)$/;
/** A container's date line or its container no. / seal line (read into the container). */
export const isBandLine = (t: string) => DATE_LINE.test(t) || t.includes("箱号");
const CJK_ALL = /[　-〿㐀-鿿＀-｠]/g;

const text = (v: Cell): string => {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).trim();
};
const num = (v: Cell): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  // "￥3,675.00", "¥ 175.00" (a space after the sign, as copied from a picture).
  const s = text(v).replace(/[,￥¥]|\s+/g, "");
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
};
const pad = (v: string) => v.padStart(2, "0");

function headerCols(row: Cell[]): Cols | null {
  const c: Partial<Cols> = {};
  row.forEach((cell, i) => {
    const t = text(cell).toUpperCase().replace(/\s+/g, "");
    if (!t) return;
    if (/^ITEMS?$/.test(t)) c.item ??= i;
    else if (/^(WTIN|WEIGHT)/.test(t) || t === "WT") c.wt ??= i;
    // RMP/PCS (268 of the user's 309 files), RMB/PCS, RMB/T, or just "RMB" (FPP287 CA(MAYANK)).
    else if (/^(RMB|RMP|USD)(\/(PCS|PC|T|KG))?$/.test(t) || t === "RATE" || t === "PRICE") c.price ??= i;
    else if (t.startsWith("QTY")) c.qty ??= i;
    else if (/^TOTAL(KG|T)/.test(t)) c.totalKg ??= i;
    else if (t.startsWith("AMOUNT")) c.amount ??= i;
    else if (/^(LENGTH|LENGHT|NOTE|REMARKS?)$/.test(t)) c.length ??= i;
    else if (t.startsWith("ITEMSNO")) c.code ??= i;
    else if (t === "SUPPLIER") c.supplier ??= i;
    else if (t.startsWith("LOADINGCHARGES")) c.loading ??= i;
    else if (t === "TOTAL") c.total ??= i;
  });
  if (c.item == null || c.qty == null) return null;
  const last = Math.max(...Object.values(c).filter((v): v is number => typeof v === "number"));
  return { ...(c as Cols), last, itemMore: itemMoreCols(row.map(text), c.item, last) };
}

/** Reads a loading sheet given as rows of cells (row 0 = Excel row 1). */
export function readLoadingSheet(rows: Cell[][]): LoadingSheet {
  const heads: { row: number; cols: Cols }[] = [];
  rows.forEach((r, i) => {
    const cols = headerCols(r);
    if (cols) heads.push({ row: i, cols });
  });
  const cell = (r: number, c: number | undefined) => (c == null ? undefined : rows[r]?.[c]);
  const title = text(cell(0, 0)).replace(/[（(]\s*$/, "").trim();
  const named = codeInTitle(title);
  const no = named ? parseLoadingCode(named) : null;
  const china = heads.some((h) => h.cols.supplier != null || h.cols.code != null || h.cols.loading != null);

  const containers: LoadingContainer[] = [];
  const items: LoadingSheet["items"] = [];
  const totals: (number | null)[] = [];
  heads.forEach((h, bi) => {
    totals[bi] = null;
    const prev = bi > 0 ? heads[bi - 1].row : -1;
    const end = bi + 1 < heads.length ? heads[bi + 1].row : rows.length;
    const cont: LoadingContainer = { date: "", number: "", seal: "", label: "", actual_weight: null };
    for (let r = prev + 1; r < h.row; r++) {
      const a = text(cell(r, 0));
      const d = a.match(DATE_LINE);
      if (d) {
        cont.date = `${d[1]}-${pad(d[2])}-${pad(d[3])}`;
        const rest = d[4].replace(CJK_ALL, " ").replace(/FOR\s+CUSTOMER/i, " ").trim();
        const m = rest.match(/^([A-Z]{4}\s?\d{6,7})\s*(.*)$/);
        if (m) {
          cont.number = m[1].replace(/\s/g, "");
          cont.label = m[2].trim();
        } else if (rest) cont.label = rest;
      }
      if (a.includes("箱号")) {
        const m = a.match(/箱号[:：]\s*([A-Z]{4}\s?\d{6,7})/);
        if (m && !cont.number) cont.number = m[1].replace(/\s/g, "");
        const s = a.match(/铅封[:：]\s*([A-Z0-9]+)/);
        if (s) cont.seal = s[1];
      }
    }
    const ci = containers.length;
    containers.push(cont);
    const { cols } = h;
    // The measured wall stands right after the table (after TOTAL on a China sheet, after LENGTH on Sheet1).
    const awCol = china && cols.total != null ? cols.total + 1 : cols.length != null ? cols.length + 1 : null;
    for (let r = h.row + 1; r < end; r++) {
      const name = joinCells([cols.item, ...cols.itemMore].map((c) => text(cell(r, c))));
      if (!name) {
        const row = rows[r] ?? [];
        const at = row.findIndex((v) => /^ACTUAL\s*WEIGHT/i.test(text(v)));
        // The totals row: the first row under the lines with the QTY sum or ACTUAL WEIGHT.
        if (totals[bi] == null && (at >= 0 || num(cell(r, cols.qty)) != null)) totals[bi] = r;
        if (at >= 0) {
          for (let c = at + 1; c <= at + 3; c++) {
            const v = num(row[c]) ?? (text(row[c]).match(/^(\d+(\.\d+)?)/) ? Number(text(row[c]).match(/^(\d+(\.\d+)?)/)![1]) : null);
            if (v != null) {
              cont.actual_weight = v;
              break;
            }
          }
        }
        continue;
      }
      if (DATE_LINE.test(name) || name.includes("箱号")) break;
      const qty = num(cell(r, cols.qty));
      const price = num(cell(r, cols.price));
      if (qty == null && price == null) continue;
      const weight = num(cell(r, cols.wt));
      const sheetLength = text(cell(r, cols.length));
      const it: LoadingSheet["items"][number] = {
        description: name.replace(/\s*\n\s*/g, " "),
        weight_kg: weight,
        price,
        qty,
        length: china ? clientLength(sheetLength) : keptLength(sheetLength),
        sheetLength,
        actual_weight: awCol != null ? text(cell(r, awCol)) : "",
        container: ci,
      };
      if (cols.code != null && text(cell(r, cols.code))) it.code = text(cell(r, cols.code));
      // A per-ton pipe (RMB/T x TOTAL T) has an amount that is not price x qty: keep the sheet's.
      const amount = num(cell(r, cols.amount));
      if (amount != null && Math.abs(amount - (price ?? 0) * (qty ?? 0)) > 0.01) it.amount = amount;
      const kg = num(cell(r, cols.totalKg));
      if (kg != null && Math.abs(kg - (weight ?? 0) * (qty ?? 0)) > 0.01) it.total_kg = kg;
      items.push(it);
    }
  });

  // The client's details on the right of the table (above the first items), and the shipping info.
  const clientCols: string[][] = [];
  let shippingLine = "";
  let blNo = "";
  let containerType = "";
  if (heads.length) {
    const first = heads[0];
    const from = first.cols.last + 1;
    // The shipping line, B/L and container type start on the heading row or a row or two under it.
    const until = Math.min(rows.length, first.row + 7, heads[1]?.row ?? Infinity);
    const width = Math.max(0, ...rows.slice(0, until).map((r) => r.length));
    for (let c = from; c < width; c++) {
      const lines: string[] = [];
      for (let r = 0; r < until; r++) {
        const t = text(cell(r, c));
        if (!t) continue;
        const u = t.toUpperCase();
        if (u.includes("SHIPPING") && u.includes("LINE")) shippingLine = t;
        else if (/^B\/?L\b/.test(u)) blNo = t.replace(/^B\/?L\s*(?:NUMBER|NO\.?)?\s*[:：]\s*/i, "").replace(/^["\s]+|["\s]+$/g, "");
        else if (u.startsWith("CONTAINER TYPE")) containerType = t.replace(/^CONTAINER\s*TYPE\s*[:：]\s*/i, "").trim();
        else if (r <= first.row) lines.push(t);
      }
      if (lines.length) clientCols.push(lines);
    }
  }
  const dated = containers.find((c) => c.date);
  const top = text(cell(1, 0)).match(DATE_LINE);
  // The row adding the containers up: right under the last totals row, with a QTY or AMOUNT figure.
  const lastTotal = totals[totals.length - 1];
  const fc = heads[0]?.cols;
  const under = lastTotal != null && fc ? lastTotal + 1 : null;
  const grand = under != null && fc && !text(cell(under, fc.item)) && (num(cell(under, fc.qty)) != null || num(cell(under, fc.amount)) != null) ? under : null;
  const frame: SheetFrame = fc
    ? {
        heads: heads.map((h) => h.row),
        totals,
        grand,
        table: [fc.item, fc.wt, fc.price, fc.qty, fc.totalKg, fc.amount, fc.length].map((c) => c ?? -1),
        side: china && fc.total != null ? fc.total + 1 : fc.length != null ? fc.length + 1 : fc.last + 1,
      }
    : { heads: [], totals: [], grand: null, table: [], side: null };
  const goods = heads.length ? goodsValue(rows, heads[0].row + 1) : { value: null, count: 0 };
  return {
    loadingNo: no ? no.loading_no : null,
    series: no ? no.series : null,
    title,
    date: dated?.date ?? (top ? `${top[1]}-${pad(top[2])}-${pad(top[3])}` : null),
    containers,
    items,
    clientInfo: clientCols[0] ?? [],
    clientInfo2: clientCols.slice(1).flat(),
    shippingLine,
    blNo,
    containerType,
    china,
    frame,
    goodsUsd: goods.value,
    goodsCount: goods.count,
  };
}
