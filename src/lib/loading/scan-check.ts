import { itemMoreCols, joinCells } from "../import/item-cells";
import { figure, isHeading, isTotals, rowKey, type GridCell } from "./file-formats";

/**
 * The sums a loading list or quotation must add up to, checked on a read of a picture or a scanned
 * PDF (the AI's or OCR's; the user, 2026-12-08: "make it 100% accurate"). Every line: WT x QTY =
 * TOTAL KG and price x QTY = AMOUNT; every table: its totals line = its lines added up. A figure
 * misread by one character (1.16 for 1.15, 1560 for 1650, 355 for 3.55) is put right when the
 * line's other figures show what it is; anything else that doesn't add up is a doubt, named for the
 * user to check. Two reads of the same picture (two AI models) are settled line by line the same way.
 */

export type Role = "item" | "wt" | "price" | "qty" | "kg" | "amount";
/** The columns of each role; `itemCols`: all the item's columns (an item written over 2 cells). */
type Cols = Partial<Record<Role, number>> & { itemCols?: number[] };

/** What a read of a picture came to: its rows (put right), the item lines found, and what to check. */
export type CheckedRead = {
  rows: GridCell[][];
  /** Item lines found (a QTY and an item name). */
  lines: number;
  /** Lines whose sums were checked and add up (all their sums). */
  added: number;
  /** Lines and totals that don't add up, or two reads that differ, for the user to check. */
  doubts: string[];
  /** Figures put right by the sums ("1"XSCH40: price 0.79 -> 0.97"). */
  fixed: string[];
};

const NAME: Record<Role, string> = { item: "item", wt: "WT", price: "price", qty: "QTY", kg: "TOTAL KG", amount: "AMOUNT" };
/** The line's sums: each x QTY = total. */
const RELS: [each: Role, total: Role][] = [
  ["wt", "kg"],
  ["price", "amount"],
];
/** The columns a totals line adds up. */
const SUMMED: Role[] = ["qty", "kg", "amount"];

/** The heading row's columns, or null when `row` is not a heading with a QTY. */
export function headingCols(row: GridCell[]): Cols | null {
  if (!isHeading(rowKey(row))) return null;
  const cols: Cols = {};
  row.forEach((v, c) => {
    const h = String(v ?? "").toUpperCase().replace(/\s+/g, "");
    const role: Role | null = /^TOTAL(KG|WT|WEIGHT|T$)|总重/.test(h)
      ? "kg"
      : /^QTY|^QUANTITY|数量/.test(h)
        ? "qty"
        : /^AMOUNT|^AMT$|金额/.test(h)
          ? "amount"
          : /^(WTIN|WEIGHT|UNITWT)|^WT$|单重|重量/.test(h)
            ? "wt"
            : // RMP/PCS, RMB/PCS, and a bare "RMB" (FPP287); RMB/T is a price per ton: not checked.
              /\/(PCS|PC)$|^PRICE|^RATE$|^UNITPRICE|^RM[BP]$|单价/.test(h)
              ? "price"
              : /^ITEMS?$|^DESCRIPTION|^PRODUCTS?$|品名|名称/.test(h)
                ? "item"
                : null;
    if (role && cols[role] == null) cols[role] = c;
  });
  // An item written over 2 cells under one ITEM heading (2" | FLANGE 30#): the same rule as every
  // other reader (item-cells.ts).
  if (cols.item != null) {
    const heads = row.map((v) => String(v ?? "").trim());
    const last = heads.reduce((at, h, c) => (h ? c : at), -1);
    cols.itemCols = [cols.item, ...itemMoreCols(heads, cols.item, last)];
  }
  return cols.qty != null ? cols : null;
}

/** The figure as printed, without ￥ / commas / spaces ("3967.50"), or "" when it is not a figure. */
const printed = (v: GridCell) => (figure(v) == null ? "" : typeof v === "number" ? String(v) : String(v).replace(/[,￥¥]|\s+/g, ""));
const decimals = (s: string) => (s.includes(".") ? s.length - s.indexOf(".") - 1 : 0);
/** Half the last printed digit, at least half a cent: how far a rounded figure may be from its true value. */
const half = (v: GridCell) => 0.5 * 10 ** -Math.max(decimals(printed(v)), 2);

/** Restricted Damerau-Levenshtein distance up to 2 (enough to tell "one character off"). */
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 1) return 2;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

/**
 * `value` is what the printed figure `v` was misread from: one character off (a digit, a dropped
 * or extra digit, two swapped, the point) or the point moved (355 for 3.55).
 */
export function misreadOf(v: GridCell, value: number): boolean {
  const read = printed(v);
  const n = figure(v);
  if (!read || n == null || Math.abs(n - value) < 1e-9) return false;
  if ([10, 100, 1000].some((f) => Math.abs(n / f - value) < 1e-9 || Math.abs(n * f - value) < 1e-9)) return true;
  // The value printed the way the figure is ("254.00" for a read "245.00"), and plainly ("254").
  const forms = [String(value)];
  const like = value.toFixed(decimals(read));
  if (Math.abs(Number(like) - value) < 1e-9) forms.push(like);
  return forms.some((f) => distance(read, f) <= 1);
}

/** A clean figure for `role`, or null: QTY whole, a weight or price to 3 decimals, a total to 2. */
function clean(role: Role, x: number): number | null {
  if (!Number.isFinite(x) || x <= 0) return null;
  const places = role === "qty" ? 0 : role === "kg" || role === "amount" ? 2 : 3;
  const r = Number(x.toFixed(places));
  return Math.abs(r - x) <= (role === "qty" ? 1e-6 : 10 ** -places * 0.01 + 1e-9) * Math.max(1, x) ? r : null;
}

type Line = { at: number; item: string; v: Partial<Record<Role, number>>; cells: Partial<Record<Role, GridCell>> };

/**
 * Per sum, whether the list's lines add up exactly: the China team's lists do (Excel formulas), so
 * a line there that only adds up rounded is a misread. Others print rounded weights (0.43 for 0.425).
 */
function strictness(all: Line[]): Record<string, boolean> {
  const strict: Record<string, boolean> = {};
  for (const [each, total] of RELS) {
    const both = all.filter((l) => l.v.qty != null && l.v[each] != null && l.v[total] != null);
    const exact = both.filter((l) => Math.abs(l.v[each]! * l.v.qty! - l.v[total]!) <= 0.011 + l.v[total]! * 1e-9);
    strict[each] = both.length >= 3 && exact.length >= both.length * 0.8;
  }
  return strict;
}

/** How the line's sums stand: true (adds up), false (doesn't), null (nothing to check). */
function sums(l: Line, strict: Record<string, boolean>): boolean | null {
  const qty = l.v.qty;
  let checked = false;
  for (const [each, total] of RELS) {
    const e = l.v[each];
    const t = l.v[total];
    if (qty == null || e == null || t == null) continue;
    checked = true;
    const off = Math.abs(e * qty - t);
    const exact = off <= 0.011 + t * 1e-9;
    const rounded = off <= qty * half(l.cells[each] ?? null) + half(l.cells[total] ?? null) + 1e-9;
    if (!(exact || (!strict[each] && rounded))) return false;
  }
  return checked ? true : null;
}

/** The one figure of a line that, read again, makes all its sums add up; [] when none, several when it can't tell. */
function repairs(l: Line, strict: Record<string, boolean>): { role: Role; value: number }[] {
  const q = l.v.qty;
  const tries: { role: Role; value: number | null }[] = [];
  for (const [each, total] of RELS) {
    const e = l.v[each];
    const t = l.v[total];
    if (q == null || e == null || t == null) continue;
    tries.push({ role: each, value: clean(each, t / q) }, { role: total, value: clean(total, e * q) }, { role: "qty", value: clean("qty", t / e) });
  }
  const out: { role: Role; value: number }[] = [];
  for (const t of tries) {
    if (t.value == null || out.some((o) => o.role === t.role && o.value === t.value)) continue;
    if (!misreadOf(l.cells[t.role] ?? null, t.value)) continue;
    if (sums({ ...l, v: { ...l.v, [t.role]: t.value }, cells: { ...l.cells, [t.role]: t.value } }, strict) !== true) continue;
    out.push({ role: t.role, value: t.value });
  }
  return out;
}

const fmt = (n: number) => String(Number(n.toFixed(3)));
const itemName = (l: Line) => (l.item.length > 40 ? `${l.item.slice(0, 40)}…` : l.item);

/** The item lines, heading columns and totals rows of a read, in order. */
function tableOf(rows: GridCell[][]) {
  type Block = { cols: Cols; lines: Line[]; totals: number[] };
  const blocks: Block[] = [];
  let block: Block | null = null;
  rows.forEach((row, r) => {
    const cols = headingCols(row);
    if (cols) {
      block = { cols, lines: [], totals: [] };
      blocks.push(block);
      return;
    }
    if (!block) return;
    const c = block.cols;
    const cell = (role: Role) => (c[role] != null ? (row[c[role]!] ?? null) : null);
    const itemCell = c.itemCols ? joinCells(c.itemCols.map((k) => String(row[k] ?? ""))) : row.find((v) => typeof v === "string" && figure(v) == null && v.trim());
    const text = typeof itemCell === "string" && figure(itemCell) == null ? itemCell.trim() : "";
    // "TOTAL" in the item column is the totals line, not an item.
    const item = /^(?:GRAND\s*|SUB\s*-?\s*)?TOTALS?\b|^合计|^总计/i.test(text) ? "" : text;
    const qty = figure(cell("qty"));
    if (item && qty != null && qty > 0) {
      const line: Line = { at: r, item, v: {}, cells: {} };
      for (const role of ["wt", "price", "qty", "kg", "amount"] as Role[]) {
        const v = cell(role);
        const n = figure(v);
        if (n != null) {
          line.v[role] = n;
          line.cells[role] = v;
        }
      }
      block.lines.push(line);
    } else if (!item && (isTotals(rowKey(row)) || qty != null) && block.lines.length) {
      block.totals.push(r);
    }
  });
  return blocks;
}

/**
 * Checks a read and puts right the figures its own sums show were misread. Lines are only changed
 * when exactly one figure, one character off, makes every sum of the line add up (or, between
 * two such figures, the one that makes the table's total add up).
 */
export function checkRead(rows0: GridCell[][]): CheckedRead {
  const rows = rows0.map((r) => [...r]);
  const blocks = tableOf(rows);
  const all = blocks.flatMap((b) => b.lines);
  const strict = strictness(all);
  const doubts: string[] = [];
  const fixed: string[] = [];
  let added = 0;
  const set = (l: Line, role: Role, value: number, cols: Cols) => {
    fixed.push(`${itemName(l)}: ${NAME[role]} ${printed(l.cells[role] ?? null)} → ${fmt(value)}`);
    rows[l.at][cols[role]!] = value;
    l.v[role] = value;
    l.cells[role] = value;
  };
  for (const b of blocks) {
    const open = new Map<Line, { role: Role; value: number }[]>();
    for (const l of b.lines) {
      const ok = sums(l, strict);
      if (ok !== false) {
        if (ok) added++;
        continue;
      }
      const fix = repairs(l, strict);
      if (fix.length === 1) {
        set(l, fix[0].role, fix[0].value, b.cols);
        added++;
      } else open.set(l, fix);
    }
    // The totals lines: each one adds up the lines since the one before it. A column whose total
    // adds up was read right on those lines, so a line's doubt is not in that column.
    const sure = new Map<Line, Set<Role>>();
    let from = 0;
    for (const t of b.totals) {
      const lines = b.lines.filter((l, i) => i >= from && l.at < t);
      from = b.lines.findIndex((l) => l.at > t);
      if (from < 0) from = b.lines.length;
      for (const role of SUMMED) {
        const col = b.cols[role];
        const said = col != null ? figure(rows[t][col]) : null;
        if (said == null || !lines.length) continue;
        const sum = lines.reduce((s, l) => s + (l.v[role] ?? 0), 0);
        if (Math.abs(sum - said) <= 0.02 + said * 1e-9) {
          for (const l of lines) sure.set(l, (sure.get(l) ?? new Set<Role>()).add(role));
          continue;
        }
        // A line that could be either of two figures: the one that makes this total add up.
        const pick = [...open].flatMap(([l, fixes]) => (lines.includes(l) ? fixes.filter((f) => f.role === role && Math.abs(sum - (l.v[role] ?? 0) + f.value - said) <= 0.02).map((f) => ({ l, f })) : []));
        if (pick.length === 1) {
          set(pick[0].l, role, pick[0].f.value, b.cols);
          open.delete(pick[0].l);
          added++;
          continue;
        }
        doubts.push(`the ${NAME[role]} of the lines adds up to ${fmt(sum)}, the total line says ${fmt(said)}`);
      }
    }
    for (const [l, fixes] of open) {
      const left = fixes.filter((f) => !sure.get(l)?.has(f.role));
      if (left.length === 1) {
        set(l, left[0].role, left[0].value, b.cols);
        added++;
        continue;
      }
      const bad = RELS.filter(([e, t]) => l.v.qty != null && l.v[e] != null && l.v[t] != null && Math.abs(l.v[e]! * l.v.qty - l.v[t]!) > 0.011);
      doubts.push(`${itemName(l)}: ${bad.map(([e, t]) => `${NAME[e]} × QTY ≠ ${NAME[t]}`).join(", ") || "the sums don't add up"}`);
    }
  }
  return { rows, lines: all.length, added, doubts, fixed };
}

const itemKey = (s: string) => s.toUpperCase().replace(/[\s.,'’"″]+/g, "").replace(/[￥¥]/g, "");

/**
 * Two reads of the same pictures (two AI models), settled: the read with fewer doubts is kept, and
 * each of its lines that doesn't add up takes the other read's line when that one does. Lines both
 * reads have but read differently, and both add up (or neither), are doubts; so is an item name
 * the reads disagree on.
 */
export function settleReads(a: GridCell[][], b: GridCell[][]): CheckedRead {
  const ca = checkRead(a);
  const cb = checkRead(b);
  const [base, other] = cb.doubts.length < ca.doubts.length || (cb.doubts.length === ca.doubts.length && cb.lines > ca.lines) ? [cb, ca] : [ca, cb];
  const rows = base.rows.map((r) => [...r]);
  const bl = tableOf(rows);
  const ol = tableOf(other.rows);
  const bLines = bl.flatMap((x) => x.lines.map((l) => ({ l, cols: x.cols })));
  const oLines = ol.flatMap((x) => x.lines.map((l) => ({ l, cols: x.cols })));
  const strict = strictness(bLines.map((x) => x.l));

  // Line up the two reads (a name read differently still pairs with its line).
  const n = bLines.length;
  const m = oLines.length;
  const cost: number[][] = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) {
      const same = itemKey(bLines[i - 1].l.item) === itemKey(oLines[j - 1].l.item) && bLines[i - 1].l.v.qty === oLines[j - 1].l.v.qty ? 0 : 1;
      cost[i][j] = Math.min(cost[i - 1][j] + 1, cost[i][j - 1] + 1, cost[i - 1][j - 1] + same);
    }
  const pairs: [number, number][] = [];
  for (let i = n, j = m; i > 0 && j > 0; ) {
    const same = itemKey(bLines[i - 1].l.item) === itemKey(oLines[j - 1].l.item) && bLines[i - 1].l.v.qty === oLines[j - 1].l.v.qty ? 0 : 1;
    if (cost[i][j] === cost[i - 1][j - 1] + same) {
      pairs.push([i - 1, j - 1]);
      i--;
      j--;
    } else if (cost[i][j] === cost[i - 1][j] + 1) i--;
    else j--;
  }

  const differ: string[] = [];
  const fixed = [...base.fixed];
  for (const [i, j] of pairs.reverse()) {
    const { l: x, cols } = bLines[i];
    const { l: y } = oLines[j];
    const roles = (["wt", "price", "qty", "kg", "amount"] as Role[]).filter((r) => x.v[r] !== y.v[r]);
    const nameDiffers = itemKey(x.item) !== itemKey(y.item);
    if (!roles.length && !nameDiffers) continue;
    const xOk = sums(x, strict) === true;
    const yOk = sums(y, strict) === true;
    if (roles.length && !xOk && yOk && roles.every((r) => cols[r] != null)) {
      for (const r of roles) {
        fixed.push(`${itemName(x)}: ${NAME[r]} ${printed(x.cells[r] ?? null)} → ${fmt(y.v[r]!)} (the other read)`);
        rows[x.at][cols[r]!] = y.v[r]!;
      }
      continue;
    }
    if (roles.length && xOk && !yOk && !nameDiffers) continue;
    const what = [...(nameDiffers ? [`"${x.item}" / "${y.item}"`] : []), ...roles.map((r) => `${NAME[r]} ${x.v[r] ?? "–"} / ${y.v[r] ?? "–"}`)];
    differ.push(`${itemName(x)}: the two reads differ (${what.join(", ")})`);
  }
  const done = checkRead(rows);
  return { ...done, fixed: [...fixed, ...done.fixed], doubts: [...done.doubts, ...differ] };
}

/**
 * What the sums of a read from a picture came to, as the upload reports it: the item lines, those
 * whose sums were checked and add up, what was put right, what to check, and the AI reads it took
 * (2: two models' reads settled; 0: OCR).
 */
export type ScanCheck = Pick<CheckedRead, "lines" | "added" | "doubts" | "fixed"> & { reads: number };

/** One message for the user: what was checked, what was put right, what to check. */
export function checkNote(c: Pick<CheckedRead, "lines" | "added" | "doubts" | "fixed">, reads: number): string {
  const list = (xs: string[], max: number) => (xs.length > max ? `${xs.slice(0, max).join("; ")}; and ${xs.length - max} more` : xs.join("; "));
  const out: string[] = [];
  if (!c.doubts.length && c.added === c.lines && c.lines) out.push(`All ${c.lines} lines add up (WT × QTY, price × QTY and the totals)${reads > 1 ? ", and two reads agree" : ""}.`);
  else if (!c.doubts.length && reads > 1) out.push(`Two reads agree on all ${c.lines} lines${c.added ? ` (${c.added} checked by their sums too)` : ""}.`);
  if (c.fixed.length) out.push(`Put right by the sums: ${list(c.fixed, 4)}.`);
  if (c.doubts.length) out.push(`Check against the picture: ${list(c.doubts, 5)}.`);
  return out.join(" ");
}
