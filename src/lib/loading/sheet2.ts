import { buildSheet1 } from "./sheet1";
import type { LoadingDoc } from "./types";
import type { WbCell, WbSheet, Workbook } from "./workbook";

/**
 * Sheet2 (the user, 2026-12-07): Sheet1 with every price in INR, right after Sheet1. Each cell
 * shows Sheet1's (=Sheet1!A7); RMB/PCS and AMOUNT, and the totals of AMOUNT, are Sheet1's × the
 * RMB → INR rate (=Sheet1!C7*11.85), typed into the formulas as the user's files type rates.
 * It is made again from Sheet1 whenever the lines change, so it always matches Sheet1. It is only
 * there when the user ticks it in the ribbon, and its tab is named after the customer.
 */
export const SHEET2 = "Sheet2";
const HEAD_INR = "INR/PCS";
const AMOUNT_INR = "AMOUNT (INR)";
const INR_FMT = '"₹"#,##0.00;"₹"\\-#,##0.00';
const FILE_SHEETS = ["Performa", "ACT INV", "INVOICE", "Packing List", "C.O"];
const RATE_IN = /^=\s*Sheet1![A-Z]+\d+\s*\*\s*([\d.]+)\s*$/i;

type InrDoc = Pick<LoadingDoc, "containers" | "items" | "loading_date" | "title"> & Partial<Pick<LoadingDoc, "customer_name" | "party">>;

/** A name Excel takes for a tab: one line, without : \ / ? * [ ], at most 31 characters. */
const tabSafe = (text: string) =>
  (text.split(/\r?\n/)[0] ?? "")
    .replace(/^\s*customer\s*name\s*[:\-]\s*/i, "")
    .replace(/[:\\/?*[\]]+/g, " ")
    .replace(/^'+|'+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 31)
    .trim();

/** Sheet2's tab name: the customer name ("Customer name: X" files give X), else the party, else Sheet2. */
export const inrSheetName = (doc: Partial<Pick<LoadingDoc, "customer_name" | "party">>) => tabSafe(doc.customer_name ?? "") || tabSafe(doc.party ?? "") || SHEET2;

/** The INR sheet of a workbook: the one whose heading says INR/PCS (whatever its tab is called). */
export const inrSheetOf = (wb: Workbook) => wb.sheets.find((s) => Object.values(s.cells).some((c) => c.v === HEAD_INR)) ?? null;

/** The RMB → INR rate typed into Sheet2's formulas, or null when there is no Sheet2. */
export function inrRateOf(wb: Workbook): number | null {
  const s = inrSheetOf(wb);
  if (!s) return null;
  for (const c of Object.values(s.cells)) {
    const m = c.f?.match(RATE_IN);
    if (m && Number(m[1]) > 0) return Number(m[1]);
  }
  return null;
}

/** Sheet1 in INR at `rate` (its layout, styles and merges; prices and amounts × rate). */
export function buildInrSheet(doc: InrDoc, rate: number, name = SHEET2): WbSheet {
  const { sheet } = buildSheet1(doc);
  const cells: Record<string, WbCell> = {};
  for (const [a, c] of Object.entries(sheet.cells)) {
    const col = a.replace(/\d+$/, "");
    const money = col === "C" || col === "F";
    const s = c.s && money && c.s.fmt ? { ...c.s, fmt: INR_FMT } : c.s;
    const text = typeof c.v === "string" ? c.v.trim().toUpperCase() : "";
    if (text === "RMB/PCS") cells[a] = { v: HEAD_INR, s };
    else if (text === "AMOUNT") cells[a] = { v: AMOUNT_INR, s };
    else if (c.f == null && (c.v == null || c.v === "")) {
      if (s) cells[a] = { s };
    }
    else if (money && (c.f != null || typeof c.v === "number")) cells[a] = { f: `=Sheet1!${a}*${rate}`, ...(s ? { s } : {}) };
    else cells[a] = { f: `=Sheet1!${a}`, ...(s ? { s } : {}) };
  }
  return { ...sheet, name, cells };
}

/**
 * The workbook with its INR sheet made again from Sheet1 (`rate`, else the one it has), its tab
 * named after the customer. No rate and no Sheet2 yet: unchanged. A new Sheet2 goes right after
 * Sheet1 (after the loading file's sheets).
 */
export function syncInrSheet(wb: Workbook, doc: InrDoc, rate?: number | null): Workbook {
  const current = inrSheetOf(wb);
  const r = rate != null && rate > 0 ? rate : inrRateOf(wb);
  if (!r) return wb;
  // Another sheet (or Sheet1) already called that: the customer's name + " INR" (+ a number).
  const taken = new Set(["sheet1", ...wb.sheets.filter((s) => s !== current).map((s) => s.name.toLowerCase())]);
  const base = inrSheetName(doc);
  let name = base;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base.slice(0, 31 - (n === 2 ? 4 : 5 + String(n).length))} INR${n === 2 ? "" : ` ${n}`}`;
  if (current) return { sheets: wb.sheets.map((s) => (s === current ? buildInrSheet(doc, r, name) : s)) };
  const at = Math.max(-1, ...wb.sheets.map((s, i) => (FILE_SHEETS.includes(s.name) ? i : -1))) + 1;
  const sheets = [...wb.sheets];
  sheets.splice(at, 0, buildInrSheet(doc, r, name));
  return { sheets };
}

/** The workbook without its INR sheet (the box unticked). */
export function withoutInrSheet(wb: Workbook): Workbook {
  const current = inrSheetOf(wb);
  return current ? { sheets: wb.sheets.filter((s) => s !== current) } : wb;
}
