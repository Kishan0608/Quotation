import type { Box } from "../import/layout";
import { joinWords, type Zone } from "../import/pdf-cells";
import { isHeading, isTotals, rowKey, typedCell, withoutRepeats, type GridCell, type GridSheet } from "./file-formats";

/**
 * A PDF's own tables (import/pdf-cells.ts: its cells where its lines are) put back as the sheets they
 * were printed from, for the loading readers: every value in its row and column, merged cells as
 * Excel gives them (their text in each cell they cover), the title and the container lines in the
 * first column, the client's details right of the table. Finding the columns from the words alone
 * gave 0 of the lines of a loading file saved as PDF, and never its title, date or container (the
 * user, 2026-12-24: "a quotation in PDF cannot take a perfect value").
 */

type Span = { x0: number; x1: number };
type Cell = { t: string; id: string | null };
/** One row of the page: its table cells by column, and the lines of text right of the table beside it. `tall`: a title or date line over several rows. */
type Row = { y: number; cells: Map<number, Cell>; side: Box[][]; tall: boolean };
/** One row of the sheet. */
type Line = { cells: GridCell[]; ids: (string | null)[] };

const midX = (c: Span) => (c.x0 + c.x1) / 2;
const midY = (b: Box) => (b.y0 + b.y1) / 2;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const lineY = (l: Box[]) => median(l.map(midY));
const sorted = (l: Box[]) => [...l].sort((a, b) => a.x0 - b.x0);

/** The column of `cols` a place across the page is in (the nearest one when it is in none). */
function columnAt(cols: Span[], x: number): number {
  const inside = cols.findIndex((c) => x >= c.x0 - 1 && x < c.x1);
  return inside >= 0 ? inside : cols.reduce((best, c, i) => (Math.abs(midX(c) - x) < Math.abs(midX(cols[best]) - x) ? i : best), 0);
}

/** Two tables printed over the same columns (a list going on over the page). */
function sameColumns(a: Span[], b: Span[]): boolean {
  const near = (x: number, cols: Span[]) => cols.some((c) => Math.abs(c.x0 - x) <= 5 || Math.abs(c.x1 - x) <= 5);
  const share = (p: Span[], q: Span[]) => p.filter((c) => near(c.x0, q) || near(c.x1, q)).length / p.length;
  return Math.min(share(a, b), share(b, a)) >= 0.7;
}

// ---- text without ruled cells: where one cell ends and the next starts
/** Spaces inside a cell ("9.4-9.5MM   9.5-10.0MM") are narrower than this, in letter heights. */
const CELL_GAP = 1.2;
const apart = (a: Box, b: Box) => {
  const gap = b.x0 - a.x1;
  const h = Math.max(4, a.y1 - a.y0, b.y1 - b.y0);
  // A long text cut off by the next cell runs on under it in the PDF: the two overlap.
  return gap >= CELL_GAP * h || gap < -0.25 * h;
};

/** Where cells start in several lines (the left-aligned columns of the client's details). */
function cellStarts(lines: Box[][]): number[] {
  const firsts = lines.flatMap((l) => sorted(l).filter((b, k, all) => k === 0 || apart(all[k - 1], b)).map((b) => b.x0)).sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const x of firsts) {
    const g = groups[groups.length - 1];
    if (g && x - g[0] <= 0.8) g.push(x);
    else groups.push([x]);
  }
  return groups.filter((g) => g.length >= 2).map((g) => g[0]);
}

/** A line's texts as its cells. */
function cutCells(line: Box[], starts: number[]): Box[] {
  const out: Box[][] = [];
  for (const b of sorted(line)) {
    const last = out[out.length - 1];
    if (last && !apart(last[last.length - 1], b) && !starts.some((x) => Math.abs(x - b.x0) <= 0.8)) last.push(b);
    else out.push([b]);
  }
  return out.map((bs) => ({ ...bs[0], text: joinWords(bs), x1: Math.max(...bs.map((b) => b.x1)) }));
}

/** The places that part the columns right of the table: in every line with two cells there, where the second one starts. */
function columnBreaks(lines: Box[][]): number[] {
  const gaps = lines.flatMap((l) => l.slice(1).map((b, k) => ({ from: Math.min(l[k].x1, b.x0 - 1), to: b.x0 }))).sort((a, b) => a.to - b.to);
  const out: number[] = [];
  for (const g of gaps) if (!out.length || out[out.length - 1] <= g.from) out.push(g.to - 0.5);
  return out;
}

/** One page's rows: its tables' rows with what stands beside them, and the lines of text between them. */
function pageRows(zones: Zone[], ref: Span[] | null, page: number): Row[] {
  const ruled = zones.filter((z) => z.cols && z.bands);
  const top = (z: Zone) => z.bands![0].y0;
  const bottom = (z: Zone) => z.bands![z.bands!.length - 1].y1;
  const beside = (z: Zone) => ruled.some((t) => z.ys.some((y) => y > top(t) && y < bottom(t)));
  const tables = [...ruled, ...zones.filter((z) => z.cols && !z.bands && !beside(z))];
  const rows: Row[] = [];
  const rowsOf = new Map<Zone, Row[]>();
  for (const z of tables) {
    // Its columns in the sheet's: where each stands; two in one place (another table's own columns) go side by side.
    const at: number[] = [];
    z.cols!.forEach((c, k) => {
      const to = ref ? columnAt(ref, midX(c)) : k;
      at.push(k > 0 && to <= at[k - 1] ? at[k - 1] + 1 : to);
    });
    const usual = median((z.bands ?? []).map((b) => b.y1 - b.y0));
    const own = z.rows.map((row, r): Row => {
      const cells = new Map<number, Cell>();
      row.forEach((c, k) => {
        if (c.t) cells.set(at[k], { t: c.t, id: `${page}/${c.id}` });
      });
      const title = new Set([...cells.values()].map((c) => c.id)).size <= 1;
      return { y: z.ys[r], cells, side: [], tall: Boolean(title && z.bands && z.bands[r].y1 - z.bands[r].y0 > 1.6 * usual) };
    });
    rowsOf.set(z, own);
    rows.push(...own);
  }
  for (const line of zones.filter((z) => !tables.includes(z)).flatMap((z) => z.parts ?? [])) {
    const y = lineY(line);
    const table = ruled.find((t) => y > top(t) && y < bottom(t));
    if (table) {
      // Beside the table (the client's details, the measured wall): with the row it stands next to.
      const band = table.bands!.find((b) => y >= b.y0 && y < b.y1) ?? table.bands![0];
      const near = table.bands!.flatMap((b, i) => (b.y0 === band.y0 ? [i] : []));
      const r = near.reduce((best, i) => (Math.abs(table.ys[i] - y) < Math.abs(table.ys[best] - y) ? i : best), near[0]);
      rowsOf.get(table)![r].side.push(line);
      continue;
    }
    // A line of its own: a title or a container's line starts its row; a figure under the table stays under its column.
    const cells = new Map<number, Cell>();
    const heads = !tables.length || tables.some((t) => t.ys[0] > y);
    cutCells(line, []).forEach((b, k) => {
      let c = k === 0 && heads && !/货值/.test(b.text) ? 0 : ref ? columnAt(ref, b.x0 + 1) : k;
      while (cells.has(c)) c++;
      cells.set(c, { t: b.text, id: null });
    });
    rows.push({ y, cells, side: [], tall: false });
  }
  return rows.sort((a, b) => a.y - b.y);
}

/**
 * SIZE printed in the middle over two columns (2" | Flange 150#) without lines: it stands over the
 * second one only. A column of sizes with no heading, left of the item's, gets the item's heading.
 */
function headBothColumns(lines: Line[]) {
  const size = /\d\s*(?:"|”|″|''|MM\b|NB\b)/i;
  lines.forEach((head, r) => {
    if (!isHeading(rowKey(head.cells)) && !/^SIZE\b/.test(rowKey(head.cells.filter((v) => v != null).slice(0, 1)))) return;
    const at = head.cells.findIndex((v) => /^(?:ITEMS?|SIZE|DESCRIPTION|PRODUCTS?|PARTICULARS?)$/i.test(String(v ?? "").trim()));
    if (at < 1 || String(head.cells[at - 1] ?? "").trim()) return;
    const under = lines.slice(r + 1, r + 40).filter((l) => l.cells[at] != null);
    const sizes = under.filter((l) => size.test(String(l.cells[at - 1] ?? "")) && !size.test(String(l.cells[at])));
    if (under.length && sizes.length >= 0.6 * under.length) head.cells[at - 1] = head.cells[at];
  });
}

/** Pages printed over the same columns as one sheet. */
function sheetOf(pages: Zone[][], ref: Span[] | null, name: string): GridSheet {
  const laid = pages.map((zones, p) => pageRows(zones, ref, p));
  const starts = cellStarts(laid.flatMap((rows) => rows.flatMap((r) => r.side)));
  const cut = laid.map((rows) => rows.map((r) => ({ ...r, side: r.side.map((l) => cutCells(l, starts)).sort((a, b) => lineY(a) - lineY(b)) })));
  const breaks = columnBreaks(cut.flatMap((rows) => rows.flatMap((r) => r.side)));
  const width = Math.max(ref?.length ?? 0, ...laid.flatMap((rows) => rows.map((r) => Math.max(-1, ...r.cells.keys()) + 1)));
  const lines = cut.map((rows) =>
    rows.flatMap((r): Line[] => {
      // Beside a cell merged over several rows (the date line) each line of the client's details is a
      // row of its own; beside one row they are one wrapped cell.
      const levels: Box[][] = [];
      for (const l of r.side) {
        const last = levels[levels.length - 1];
        if (last && (!r.tall || Math.abs(lineY(last) - lineY(l)) <= 1.6)) last.push(...l);
        else levels.push([...l]);
      }
      return (levels.length ? levels : [[]]).map((level) => {
        const cells: GridCell[] = [];
        const ids: (string | null)[] = [];
        r.cells.forEach((c, k) => ((cells[k] = typedCell(c.t)), (ids[k] = c.id)));
        for (const b of level) {
          const k = width + breaks.filter((x) => x <= b.x0).length;
          cells[k] = cells[k] == null || cells[k] === "" ? typedCell(b.text) : `${cells[k]} ${b.text}`;
        }
        return { cells: Array.from(cells, (v) => v ?? null), ids: Array.from(ids, (v) => v ?? null) };
      });
    }),
  );
  const kept = withoutRepeats(lines, (l) => rowKey(l.cells)).flat();
  headBothColumns(kept);

  // The merged cells: one id over several rows or columns.
  const spans = new Map<string, [number, number, number, number, number]>();
  kept.forEach((l, r) =>
    l.ids.forEach((id, c) => {
      if (id == null) return;
      const s = spans.get(id);
      spans.set(id, s ? [Math.min(s[0], r), Math.min(s[1], c), Math.max(s[2], r), Math.max(s[3], c), s[4] + 1] : [r, c, r, c, 1]);
    }),
  );
  const merges = [...spans.values()].filter(([r1, c1, r2, c2, n]) => n > 1 && n === (r2 - r1 + 1) * (c2 - c1 + 1)).map(([r1, c1, r2, c2]): [number, number, number, number] => [r1, c1, r2, c2]);
  return { name, rows: kept.map((l) => l.cells), ...(merges.length ? { merges } : {}) };
}

/** The PDF's pages as sheets of rows and cells; every group of pages with a table of its own is a sheet, as in the workbook it was printed from. */
export function zonesToSheets(pages: Zone[][], purpose: "loading" | "quotation"): GridSheet[] {
  const rank = (z: Zone) => (z.bands ? 100 : 0) + z.cols!.length;
  const groups: { pages: Zone[][]; ref: Span[] | null; headed: boolean; ended: boolean }[] = [];
  for (const zones of pages) {
    if (!zones.length) continue;
    const table = zones.filter((z) => z.cols).reduce<Zone | null>((a, b) => (!a || rank(b) > rank(a) ? b : a), null);
    const keys = zones.flatMap((z) => z.rows.map((r) => rowKey(r.filter((c, k) => k === 0 || c.id !== r[k - 1].id).map((c) => c.t)))).filter(Boolean);
    const headed = keys.some(isHeading);
    const ended = keys.some(isTotals);
    const last = groups[groups.length - 1];
    const goesOn = last && table?.cols && last.ref ? sameColumns(last.ref, table.cols) : !table;
    // Another table starts a sheet of its own; a list's next container (same columns) stays on its sheet.
    if (!last || (!goesOn && (headed || !last.headed)) || (purpose === "quotation" && headed && last.ended)) groups.push({ pages: [zones], ref: table?.cols ?? null, headed, ended });
    else {
      last.pages.push(zones);
      if (table?.cols && table.cols.length > (last.ref?.length ?? 0)) last.ref = table.cols;
      last.headed ||= headed;
      last.ended ||= ended;
    }
  }
  return groups.map((g, i) => sheetOf(g.pages, g.ref, `Sheet${i + 1}`));
}
