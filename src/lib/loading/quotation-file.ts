import { itemMoreCols, joinCells, withKindFromNote } from "../import/item-cells";
import type { Cell } from "./china-file";
import { itemKey } from "./prices";

/**
 * The user's own quotation file for a loading (the user, 2026-12-07: "after the panel makes it I
 * sometimes round the figures, so the prices don't match"): the quotation Excel as it was sent to
 * the client, usually the panel's download edited in Excel. Its prices are the quotation's prices
 * of the loading, in place of the quotation saved in the panel.
 *
 * Read from the table under a heading line with an item heading (Items / Description / Product)
 * and a price heading (RMB/PCS, INR/PCS, Unit price, Price, Rate); QTY, WT IN KGS, Actual
 * Thickness and Note / Length when the file has them. The panel's download has the China sheet
 * ("CHINA PRICE") first, then the customer sheet(s): prices come from the customer sheets, China
 * prices from the China sheet.
 */
export type QuotationFileLine = {
  description: string;
  length: string;
  price: number | null;
  qty: number | null;
  weight_kg: number | null;
  china_price: number | null;
  actual_weight: string;
};

export type QuotationFile = {
  /** The file's "Quotation No" (empty when it has none). */
  quoteNo: string;
  lines: QuotationFileLine[];
  /** Only a China price sheet: no customer prices in the file. */
  chinaOnly: boolean;
};

const text = (c: Cell) => (c == null ? "" : String(c).replace(/\s+/g, " ").trim());
const head = (c: Cell) => text(c).toUpperCase();

/** "5.70", 5.7, "¥ 1,250.50", "￥245.00" (the wide sign on the user's quotations), "Rs. 12" -> a number; anything else -> null. */
function num(c: Cell): number | null {
  if (typeof c === "number") return Number.isFinite(c) ? c : null;
  const s = text(c).replace(/^(?:RMB|CNY|INR|USD|RS\.?|[¥￥₹$])\s*/i, "").replace(/,/g, "");
  return /^-?\d+(?:\.\d+)?$/.test(s) ? Number(s) : null;
}

const ITEM = /^(?:ITEMS?|ITEM\s*(?:NAME|DESCRIPTION)|DESCRIPTION(?:\s*OF\s*GOODS)?|PRODUCTS?(?:\s*(?:NAME|DESCRIPTION))?|PARTICULARS?)$/;
// MIN PRICE: a price list's lowest supplier price (PLATE_FLANGE_Q235_PRICE_LIST.xlsx, 2026-12-08).
const PRICE = /(?:\/\s*PCS\b|\bPER\s*PCS\b|UNIT\s*PRICE|^PRICE\b|^RATE\b|^RMB$|^CNY$|^(?:MIN(?:IMUM)?|BEST|FINAL|NET|LOWEST)\s*(?:PRICE|RATE)\b)/;
// Not "No." (the line number).
const QTY = /^(?:QTY|QNTY|QUANTITY)\b|^(?:PCS|NOS)$/;
// "WTINKGS": the text reader (OCR) drops the spaces of "WT IN KGS".
const WEIGHT = /^(?:WT(?:\s*IN\s*KGS?)?|WEIGHT|UNIT\s*W(?:EIGH)?T)\b/;
const ACTUAL = /^ACTUAL\s*(?:THICKNESS|WEIGHT|WT)\b/;
const NOTE = /\b(?:NOTE|LENGTH|REMARKS?)\b/;
const TOTAL = /^(?:SUB\s*-?\s*TOTAL|GRAND\s*TOTAL|TOTAL)\b/i;
const QUOTE_NO = /^QUOT(?:ATION|E)\s*(?:NO|NUMBER|#)\.?\s*[:：-]?\s*(.*)$/i;

type Columns = { item: number; price: number; qty?: number; weight?: number; actual?: number; note?: number; itemMore: number[] };

/** The table's heading line and its columns (none: not a quotation sheet). */
function findHeading(rows: Cell[][]): { at: number; cols: Columns } | null {
  for (let r = 0; r < Math.min(rows.length, 80); r++) {
    const cells = rows[r] ?? [];
    const find = (re: RegExp, not?: (h: string, c: number) => boolean) => {
      for (let c = 0; c < cells.length; c++) {
        const h = head(cells[c]);
        if (h && re.test(h) && !(not?.(h, c) ?? false)) return c;
      }
      return undefined;
    };
    // SIZE only when there is no item heading (a price list: SIZE over 2" | Flange 150#).
    const item = find(ITEM) ?? find(/^SIZE$/);
    if (item == null) continue;
    const price = find(PRICE, (h) => /AMOUNT|TOTAL|VALUE/.test(h));
    if (price == null) continue;
    const qty = find(QTY, (h, c) => c === price || /TOTAL|\//.test(h));
    const weight = find(WEIGHT, (h) => /TOTAL/.test(h));
    const actual = find(ACTUAL);
    const note = find(NOTE, (h, c) => c === item);
    // The item over two cells under one (merged) heading or an empty one: 2" | FLANGE 30#.
    const headed = [price, qty, weight, actual, note].filter((c): c is number => c != null);
    const last = Math.max(item, ...headed);
    const itemMore = itemMoreCols(cells.map(text), item, last).filter((c) => !headed.includes(c));
    return { at: r, cols: { item, price, qty, weight, actual, note, itemMore } };
  }
  return null;
}

/** The lines of one sheet's table (from under its heading to its total, or 5 empty rows). */
function readTable(rows: Cell[][], at: number, cols: Columns): QuotationFileLine[] {
  const lines: QuotationFileLine[] = [];
  let empty = 0;
  for (let r = at + 1; r < rows.length && empty < 5; r++) {
    const cells = rows[r] ?? [];
    if (cells.slice(0, cols.item + 1).some((c) => TOTAL.test(text(c)))) break;
    const description = joinCells([cols.item, ...cols.itemMore].map((c) => text(cells[c])));
    if (!description) {
      empty += cells.some((c) => text(c)) ? 0 : 1;
      continue;
    }
    empty = 0;
    // A line number or a stray figure in the item column is not an item.
    if (num(description) != null) continue;
    const at2 = (c: number | undefined) => (c == null ? null : num(cells[c]));
    // A group heading ("M.S PIPE FITTINGS") has no figures at all.
    if (at2(cols.price) == null && at2(cols.qty) == null && at2(cols.weight) == null) continue;
    // "2"" with NOTE "Q235 (Flange 150#)": the kind goes to the item.
    const named = withKindFromNote(description, cols.note == null ? "" : text(cells[cols.note]));
    lines.push({
      description: named.item,
      length: named.note,
      price: at2(cols.price),
      qty: at2(cols.qty),
      weight_kg: at2(cols.weight),
      china_price: null,
      actual_weight: cols.actual == null ? "" : text(cells[cols.actual]),
    });
  }
  return lines;
}

/** "Quotation No | Q-2026-012" (label then value) or "Quotation No: Q-2026-012" in one cell. */
function quoteNoOf(rows: Cell[][]): string {
  for (let r = 0; r < Math.min(rows.length, 40); r++) {
    const cells = rows[r] ?? [];
    for (let c = 0; c < cells.length; c++) {
      const m = text(cells[c]).match(QUOTE_NO);
      if (!m) continue;
      if (m[1].trim()) return m[1].trim();
      // A merged label repeats in the cells it covers: the value is the first cell that isn't it.
      const next = cells
        .slice(c + 1)
        .map(text)
        .find((t) => t && !QUOTE_NO.test(t));
      if (next) return next;
    }
  }
  return "";
}

const isChinaSheet = (name: string, rows: Cell[][]) => /china/i.test(name) || rows.slice(0, 15).some((row) => (row ?? []).some((c) => head(c) === "CHINA PRICE"));

/**
 * The quotation in a workbook's sheets (visible ones, in order), or null when no sheet has a
 * quotation table. Customer sheets give the lines and prices; the China sheet gives China prices.
 */
export function readQuotationSheets(sheets: { name: string; rows: Cell[][] }[]): QuotationFile | null {
  const customer: QuotationFileLine[] = [];
  const china: QuotationFileLine[] = [];
  let quoteNo = "";
  for (const { name, rows } of sheets) {
    const found = findHeading(rows);
    if (!found) continue;
    const lines = readTable(rows, found.at, found.cols);
    if (!lines.length) continue;
    quoteNo ||= quoteNoOf(rows);
    (isChinaSheet(name, rows) ? china : customer).push(...lines);
  }
  if (!customer.length && !china.length) return null;
  if (!customer.length) return { quoteNo, chinaOnly: true, lines: china.map((l) => ({ ...l, china_price: l.price, price: null })) };
  const chinaPrice = new Map<string, number>();
  for (const l of china) if (l.price != null && !chinaPrice.has(itemKey(l.description, l.length))) chinaPrice.set(itemKey(l.description, l.length), l.price);
  return { quoteNo, chinaOnly: false, lines: customer.map((l) => ({ ...l, china_price: chinaPrice.get(itemKey(l.description, l.length)) ?? null })) };
}
