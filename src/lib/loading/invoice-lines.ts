import { sortLines } from "../quotation/line-order";
import type { QuoteLine } from "../quotation/types";
import { itemKey } from "./prices";
import type { Sheet1Layout } from "./sheet1";
import type { LoadingItem } from "./types";

/**
 * The INVOICE's and the Packing List's lines, made from Sheet1 (the user, 2026-12-18; this replaces
 * "no item lines" of 2026-12-08):
 *   - the INVOICE has each item once (all containers added up), in the standard quotation order;
 *   - the Packing List has, per container, each item once, in the same order;
 *   - the INVOICE's price is the FINAL price: the client's quotation price, else the previous
 *     loading's price, else the list price (Sheet1's RMB/PCS) raised by the average difference of
 *     the items that have a final price. On the screen, beside the INVOICE (not in the download):
 *     List price | Prev. loading | Quotation | Final | Diff % (final against list), all in RMB; the
 *     INVOICE's UNIT PRICE is the final price in USD (÷ the loading's USD rate).
 */

export type PriceRef = { price: number; ref?: string | null; date?: string | null };
export type PriceRefs = { quotes?: ReadonlyMap<string, PriceRef> | null; loadings?: ReadonlyMap<string, PriceRef> | null };

export type InvoiceLine = {
  /** itemKey(description, length): the same item in every container. */
  key: string;
  description: string;
  length: string;
  /** Sheet1's rows of this item (one per container it is in). */
  rows: number[];
  qty: number;
  kg: number;
  /** Sheet1's RMB/PCS. */
  list: number | null;
  prev: PriceRef | null;
  quote: PriceRef | null;
  /** The price on the INVOICE, RMB per piece. */
  final: number | null;
  /** Where the final price came from. */
  /** typed: this line's own % (the Diff % typed on the screen). */
  from: "quote" | "prev" | "average" | "typed" | null;
  /** (final − list) / list. */
  diff: number | null;
};

export type PackingBlock = { ci: number; dateRow: number; lines: InvoiceLine[] };

/** To the fen, as written (123 × 1.035 = 127.305 -> 127.31, not 127.30 from the float's 127.30499...). */
const round2 = (x: number) => Math.round(Number((x * 100).toFixed(6))) / 100;
const good = (p: PriceRef | undefined | null) => (p && Number.isFinite(p.price) && p.price > 0 ? p : null);
const lookup = (map: ReadonlyMap<string, PriceRef> | null | undefined, it: Pick<LoadingItem, "description" | "length">) =>
  map?.size ? (good(map.get(itemKey(it.description, it.length))) ?? good(map.get(itemKey(it.description)))) : null;

/** A loading line seen as a quotation line, for the standard order (it reads the name and the length / note). */
const asQuoteLine = (l: InvoiceLine) => ({ key: l.key, description: l.description, remarks: l.length, item_code: "", qty: l.qty, unit_price: null }) as unknown as QuoteLine;

/** Lines in the standard quotation order (B / C class elbows by size, then SCH40, SCH80, other kinds after). */
export function inQuoteOrder<T extends InvoiceLine>(lines: T[]): T[] {
  const byKey = new Map(lines.map((l) => [l.key, l]));
  return sortLines(lines.map(asQuoteLine)).map((q) => byKey.get(q.key)!);
}

/** Sheet1's lines of some blocks, each item once (rows, pieces and kg added up), in Sheet1's order. */
function gather(layout: Sheet1Layout, only?: number): InvoiceLine[] {
  const out = new Map<string, InvoiceLine>();
  layout.blocks.forEach((b, ci) => {
    if (only != null && ci !== only) return;
    b.entries.forEach(({ item }, k) => {
      if (!item.description.trim()) return;
      const key = itemKey(item.description, item.length);
      const row = b.first + k;
      const qty = item.qty ?? 0;
      const kg = item.total_kg ?? (item.weight_kg ?? 0) * qty;
      const have = out.get(key);
      if (have) {
        have.rows.push(row);
        have.qty += qty;
        have.kg += kg;
        if (have.list == null && item.price != null && item.price > 0) have.list = item.price;
        return;
      }
      out.set(key, {
        key,
        description: item.description,
        length: item.length,
        rows: [row],
        qty,
        kg,
        list: item.price != null && item.price > 0 ? item.price : null,
        prev: null,
        quote: null,
        final: null,
        from: null,
        diff: null,
      });
    });
  });
  return [...out.values()];
}

/**
 * The INVOICE's lines with their prices. `average` is the mean difference (final against list) of
 * the lines priced from a quotation or a previous loading; a line with neither takes its list price
 * raised by it (the user: "other all items in the difference 2% so increase the list price 2%"), or
 * by `increasePct` when the user typed one (the Increase % box, 2026-12-18: 5 = +5%), or by its own
 * % in `linePct` (by line key; the Diff % typed for that line, 2026-12-18: 3.39 -> 3.5). `used` is
 * the rise the lines without their own % got.
 */
export function invoiceLines(
  layout: Sheet1Layout,
  refs: PriceRefs = {},
  increasePct: number | null = null,
  linePct: Readonly<Record<string, number>> = {},
): { lines: InvoiceLine[]; average: number; used: number } {
  const lines = inQuoteOrder(gather(layout));
  const diffs: number[] = [];
  for (const l of lines) {
    l.quote = lookup(refs.quotes, l);
    l.prev = lookup(refs.loadings, l);
    const known = l.quote ?? l.prev;
    if (known) {
      l.final = known.price;
      l.from = l.quote ? "quote" : "prev";
      if (l.list) diffs.push((known.price - l.list) / l.list);
    }
  }
  const average = diffs.length ? diffs.reduce((a, b) => a + b, 0) / diffs.length : 0;
  const used = increasePct != null && Number.isFinite(increasePct) ? increasePct / 100 : average;
  for (const l of lines) {
    if (l.final == null && l.list != null) {
      const own = linePct[l.key];
      const typed = typeof own === "number" && Number.isFinite(own);
      l.final = round2(l.list * (1 + (typed ? own / 100 : used)));
      l.from = typed ? "typed" : "average";
    }
    l.diff = l.final != null && l.list ? (l.final - l.list) / l.list : null;
  }
  return { lines, average, used };
}

/** The Packing List's lines: per container, each item once, in the standard quotation order. */
export function packingBlocks(layout: Sheet1Layout): PackingBlock[] {
  return layout.blocks
    .map((b, ci) => ({ ci, dateRow: b.dateRow, lines: inQuoteOrder(gather(layout, ci)) }))
    .filter((b) => b.lines.length > 0);
}
