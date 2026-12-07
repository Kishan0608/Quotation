import { codeInTitle, parseLoadingCode } from "./code";
import { clientLength } from "./prices";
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
};

type Cols = { item: number; qty: number; wt?: number; price?: number; totalKg?: number; amount?: number; length?: number; code?: number; total?: number; loading?: number; supplier?: number; last: number };

const DATE_LINE = /^\s*(\d{4})[-./](\d{1,2})[-./](\d{1,2})\s*(.*)$/;
const CJK_ALL = /[　-〿㐀-鿿＀-｠]/g;

const text = (v: Cell): string => {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).trim();
};
const num = (v: Cell): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = text(v).replace(/[,￥¥]/g, "");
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
    else if (/^(RMB|RMP|USD)\/(PCS|PC|T|KG)$/.test(t) || t === "RATE" || t === "PRICE") c.price ??= i;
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
  return { ...(c as Cols), last };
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
  heads.forEach((h, bi) => {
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
      const name = text(cell(r, cols.item));
      if (!name) {
        const row = rows[r] ?? [];
        const at = row.findIndex((v) => /^ACTUAL\s*WEIGHT/i.test(text(v)));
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
        length: china ? clientLength(sheetLength) : sheetLength,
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
    const width = Math.max(0, ...rows.slice(0, first.row + 4).map((r) => r.length));
    for (let c = from; c < width; c++) {
      const lines: string[] = [];
      for (let r = 0; r < Math.min(rows.length, first.row + 4); r++) {
        const t = text(cell(r, c));
        if (!t) continue;
        const u = t.toUpperCase();
        if (u.includes("SHIPPING") && u.includes("LINE")) shippingLine = t;
        else if (u.startsWith("B/L")) blNo = t.replace(/^B\/L\s*NUMBER\s*[:：]\s*/i, "").replace(/^["\s]+|["\s]+$/g, "");
        else if (u.startsWith("CONTAINER TYPE")) containerType = t.replace(/^CONTAINER\s*TYPE\s*[:：]\s*/i, "").trim();
        else if (r <= first.row) lines.push(t);
      }
      if (lines.length) clientCols.push(lines);
    }
  }
  const dated = containers.find((c) => c.date);
  const top = text(cell(1, 0)).match(DATE_LINE);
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
  };
}
