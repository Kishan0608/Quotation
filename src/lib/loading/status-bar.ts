import { display, type Value } from "./workbook";

export type SelectionStats = { count: number; numbers: number; sum: number; average: number; fmt?: string };

/**
 * Excel's status bar for the selected cells (the user, 2026-12-08: "I select a column and it gives
 * me the total below"): Count = the cells with anything in them; Sum and Average over the numbers
 * only (text, TRUE / FALSE and errors are left out, as Excel's SUM does). Nothing for fewer than 2
 * filled cells, as in Excel. `fmt`: the first number's cell format, used to show the figures.
 */
export function selectionStats(cells: Iterable<{ v: Value; fmt?: string }>): SelectionStats | null {
  let count = 0;
  let numbers = 0;
  let sum = 0;
  let fmt: string | undefined;
  for (const { v, fmt: f } of cells) {
    if (v == null || v === "") continue;
    count++;
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    if (numbers === 0) fmt = f;
    numbers++;
    sum += v;
  }
  if (count < 2) return null;
  // Rounded off the float dust (0.1 + 0.2), well past any shown decimal.
  const clean = (n: number) => Math.round(n * 1e9) / 1e9;
  return { count, numbers, sum: clean(sum), average: numbers ? clean(sum / numbers) : 0, fmt };
}

/** A status-bar figure: in the cells' own number format, else with thousands commas (up to 4 decimals). */
export function statText(n: number, fmt?: string): string {
  if (fmt && fmt !== "General" && fmt !== "@") return display(n, fmt);
  return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
}
