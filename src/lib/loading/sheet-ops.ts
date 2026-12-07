/**
 * What the Home ribbon does to an invoice sheet, as in Excel: formats, borders, merged cells,
 * inserted and deleted rows and columns (every formula pointing past them, on any sheet, follows),
 * and copied cells pasted with their formulas moved along.
 */
import type { BorderPreset, MergeMode } from "../quotation/cell-format";
import { addr, colIndex, colName, mapRefs, parseRange, type CellStyle, type WbCell, type WbSheet, type Workbook } from "./workbook";

/** Columns 0-based (A = 0), rows 1-based, as in `addr`. */
export type Area = { c1: number; r1: number; c2: number; r2: number };

// ---------------------------------------------------------------- formats

/** The style without unset values (undefined when nothing is left). */
export function cleanStyle(s: CellStyle | undefined): CellStyle | undefined {
  if (!s) return undefined;
  const out: CellStyle = {};
  for (const [k, v] of Object.entries(s)) if (v !== undefined && v !== null && v !== false && v !== 0 && v !== "") (out as Record<string, unknown>)[k] = v;
  return Object.keys(out).length ? out : undefined;
}

/** A cell with this style; an empty cell without a style is dropped (null). */
function withStyle(cell: WbCell | undefined, s: CellStyle | undefined): WbCell | null {
  const next: WbCell = { ...cell };
  const style = cleanStyle(s);
  if (style) next.s = style;
  else delete next.s;
  return (next.v == null || next.v === "") && !next.f && !next.s ? null : next;
}

/** Every cell of the area gets the style `fn` gives it (from its current style). */
export function formatArea(sheet: WbSheet, area: Area, fn: (s: CellStyle, c: number, r: number) => CellStyle | undefined): WbSheet {
  const cells = { ...sheet.cells };
  for (let r = area.r1; r <= area.r2; r++)
    for (let c = area.c1; c <= area.c2; c++) {
      const a = addr(c, r);
      const old = cells[a];
      const next = withStyle(old, fn(old?.s ?? {}, c, r));
      if (next) cells[a] = next;
      else delete cells[a];
    }
  return { ...sheet, cells };
}

/** Excel's Borders button: thin lines (thick outside = medium), or none (also the neighbours' edges facing the area). */
export function borderArea(sheet: WbSheet, area: Area, preset: BorderPreset): WbSheet {
  const { c1, c2, r1, r2 } = area;
  if (preset === "none") {
    let out = formatArea(sheet, area, (s) => ({ ...s, bt: undefined, bb: undefined, bl: undefined, br: undefined }));
    const strip = (rg: Area, key: "bt" | "bb" | "bl" | "br") =>
      formatArea(out, rg, (s, c, r) => (out.cells[addr(c, r)] ? { ...s, [key]: undefined } : undefined));
    if (r1 > 1) out = strip({ c1, c2, r1: r1 - 1, r2: r1 - 1 }, "bb");
    out = strip({ c1, c2, r1: r2 + 1, r2: r2 + 1 }, "bt");
    if (c1 > 0) out = strip({ c1: c1 - 1, c2: c1 - 1, r1, r2 }, "br");
    out = strip({ c1: c2 + 1, c2: c2 + 1, r1, r2 }, "bl");
    return out;
  }
  const w = preset === "thick" ? "medium" : "thin";
  return formatArea(sheet, area, (s, c, r) => {
    const top = r === r1;
    const bottom = r === r2;
    const left = c === c1;
    const right = c === c2;
    switch (preset) {
      case "all":
        return { ...s, bt: "thin", bb: "thin", bl: "thin", br: "thin" };
      case "outside":
      case "thick":
        return { ...s, ...(top ? { bt: w } : {}), ...(bottom ? { bb: w } : {}), ...(left ? { bl: w } : {}), ...(right ? { br: w } : {}) };
      case "top":
        return top ? { ...s, bt: "thin" } : s;
      case "bottom":
        return bottom ? { ...s, bb: "thin" } : s;
      case "left":
        return left ? { ...s, bl: "thin" } : s;
      case "right":
        return right ? { ...s, br: "thin" } : s;
    }
  });
}

const overlaps = (a: Area, b: Area) => a.c1 <= b.c2 && a.c2 >= b.c1 && a.r1 <= b.r2 && a.r2 >= b.r1;
const areaRef = (a: Area) => `${addr(a.c1, a.r1)}:${addr(a.c2, a.r2)}`;
const hasValue = (cell: WbCell | undefined) => Boolean(cell && (cell.f || (cell.v != null && cell.v !== "")));

/**
 * Merge & Center / Merge Across / Merge Cells / Unmerge. Merging keeps one value (the upper-left
 * one, or the first one in the area when that is empty), as Excel does; `dropped` says if others went.
 */
export function mergeArea(sheet: WbSheet, area: Area, mode: MergeMode): { sheet: WbSheet; dropped: boolean } {
  const merges = sheet.merges.filter((m) => {
    const rg = parseRange(m);
    return !rg || !overlaps(rg, area);
  });
  if (mode === "unmerge") return { sheet: { ...sheet, merges }, dropped: false };
  const cells = { ...sheet.cells };
  let dropped = false;
  const blocks: Area[] = mode === "across" ? Array.from({ length: area.r2 - area.r1 + 1 }, (_, k) => ({ ...area, r1: area.r1 + k, r2: area.r1 + k })) : [area];
  for (const b of blocks) {
    if (b.c1 === b.c2 && b.r1 === b.r2) continue;
    const at = addr(b.c1, b.r1);
    let keep: string | null = hasValue(cells[at]) ? at : null;
    for (let r = b.r1; r <= b.r2; r++)
      for (let c = b.c1; c <= b.c2; c++) {
        const a = addr(c, r);
        if (a === at || !hasValue(cells[a])) continue;
        if (keep == null) keep = a;
        else dropped = true;
      }
    if (keep && keep !== at) {
      const { v, f } = cells[keep];
      cells[at] = { ...cells[at], v: v ?? null, ...(f ? { f } : {}) };
      if (!f) delete cells[at].f;
    }
    for (let r = b.r1; r <= b.r2; r++)
      for (let c = b.c1; c <= b.c2; c++) {
        const a = addr(c, r);
        if (a === at || !cells[a]) continue;
        const next = withStyle({ s: cells[a].s }, cells[a].s);
        if (next) cells[a] = next;
        else delete cells[a];
      }
    if (mode === "center") cells[at] = { ...cells[at], s: { ...cells[at]?.s, h: "center" } };
    merges.push(areaRef(b));
  }
  return { sheet: { ...sheet, merges, cells }, dropped };
}

// ---------------------------------------------------------------- rows and columns

/** Rows (axis "r", 1-based) or columns ("c", 0-based): `count` > 0 inserted before `at`, < 0 deleted from `at`. */
export type Shift = { axis: "r" | "c"; at: number; count: number };

const lastOf = (s: Shift) => s.at - s.count - 1;
function shiftIndex(n: number, s: Shift): number | null {
  if (s.count > 0) return n >= s.at ? n + s.count : n;
  if (n < s.at) return n;
  return n > lastOf(s) ? n + s.count : null;
}
/** A span (lo..hi) after the shift: it grows / shrinks; null when all of it was deleted. */
function shiftSpan(lo: number, hi: number, s: Shift): [number, number] | null {
  if (s.count > 0) return [shiftIndex(lo, s)!, shiftIndex(hi, s)!];
  const end = lastOf(s);
  const a = lo < s.at ? lo : lo > end ? lo + s.count : s.at;
  const b = hi < s.at ? hi : hi > end ? hi + s.count : s.at - 1;
  return b < a ? null : [a, b];
}

const CELL = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,6})$/;
type Ref = { cAbs: string; c: number; rAbs: string; r: number };
const readRef = (a: string): Ref | null => {
  const m = a.match(CELL);
  return m ? { cAbs: m[1], c: colIndex(m[2]), rAbs: m[3], r: Number(m[4]) } : null;
};
const writeRef = (p: Ref) => `${p.cAbs}${colName(p.c)}${p.rAbs}${p.r}`;

/** One reference ("E16", "$H$20", "E16:E38") after rows / columns were inserted or deleted ("#REF!" when deleted). */
export function shiftRef(ref: string, s: Shift): string {
  const [x, y] = ref.split(":");
  const p = readRef(x);
  const q = y ? readRef(y) : null;
  if (!p || (y && !q)) return ref;
  if (!q) {
    const n = shiftIndex(p[s.axis], s);
    if (n == null) return "#REF!";
    return n === p[s.axis] ? ref : writeRef({ ...p, [s.axis]: n });
  }
  const [lo, hi] = p[s.axis] <= q[s.axis] ? [p, q] : [q, p];
  const span = shiftSpan(lo[s.axis], hi[s.axis], s);
  if (!span) return "#REF!";
  if (span[0] === lo[s.axis] && span[1] === hi[s.axis]) return ref;
  return `${writeRef({ ...lo, [s.axis]: span[0] })}:${writeRef({ ...hi, [s.axis]: span[1] })}`;
}

/** A formula copied `dc` columns / `dr` rows away: its relative references move with it (as Excel pastes). */
export function moveFormula(f: string, dc: number, dr: number): string {
  if (!dc && !dr) return f;
  return mapRefs(f, (_sheet, ref) => {
    const parts = ref.split(":").map(readRef);
    if (parts.some((p) => !p)) return ref;
    const moved = (parts as Ref[]).map((p) => ({ ...p, c: p.cAbs ? p.c : p.c + dc, r: p.rAbs ? p.r : p.r + dr }));
    if (moved.some((p) => p.c < 0 || p.r < 1)) return "#REF!";
    return moved.map(writeRef).join(":");
  });
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Rows / columns inserted into or deleted from one sheet: its cells, merged cells, row heights and
 * column widths move, and every formula on every sheet that points at that sheet follows (as in
 * Excel; a reference to a deleted cell becomes #REF!). Inserted rows / columns take the format of
 * the row above / the column to the left.
 */
export function shiftSheet(wb: Workbook, sheetName: string, s: Shift): Workbook {
  const fix = (f: string, home: string) => mapRefs(f, (sheet, ref) => (sameName(sheet ?? home, sheetName) ? shiftRef(ref, s) : ref));
  return {
    sheets: wb.sheets.map((sheet) => {
      const own = sameName(sheet.name, sheetName);
      const cells: Record<string, WbCell> = {};
      for (const [a, cell0] of Object.entries(sheet.cells)) {
        const cell = cell0.f ? { ...cell0, f: fix(cell0.f, sheet.name) } : cell0;
        if (!own) {
          cells[a] = cell;
          continue;
        }
        const p = readRef(a)!;
        const n = shiftIndex(p[s.axis], s);
        if (n != null) cells[writeRef({ ...p, [s.axis]: n })] = cell;
      }
      if (!own) return { ...sheet, cells };

      const merges: string[] = [];
      for (const m of sheet.merges) {
        const rg = parseRange(m);
        if (!rg) continue;
        const span = s.axis === "r" ? shiftSpan(rg.r1, rg.r2, s) : shiftSpan(rg.c1, rg.c2, s);
        if (!span) continue;
        const next = s.axis === "r" ? { ...rg, r1: span[0], r2: span[1] } : { ...rg, c1: span[0], c2: span[1] };
        if (next.c1 !== next.c2 || next.r1 !== next.r2) merges.push(areaRef(next));
      }

      let { widths, heights, rows, cols } = sheet;
      if (s.axis === "r") {
        const h: Record<string, number> = {};
        for (const [r, v] of Object.entries(heights ?? {})) {
          const n = shiftIndex(Number(r), s);
          if (n != null) h[String(n)] = v;
        }
        heights = h;
        rows = Math.max(1, rows + s.count);
      } else {
        widths = [...widths];
        if (s.count > 0 && s.at <= widths.length) widths.splice(s.at, 0, ...Array<number>(s.count).fill(widths[s.at - 1] ?? widths[s.at] ?? 9.1));
        if (s.count < 0) widths.splice(s.at, -s.count);
        cols = Math.max(1, cols + s.count);
      }

      // The new rows / columns: the format of the one before them (or after, at the very top / left).
      if (s.count > 0) {
        const from = s.at > (s.axis === "r" ? 1 : 0) ? s.at - 1 : s.at + s.count;
        for (const [a, cell] of Object.entries(cells)) {
          if (!cell.s) continue;
          const p = readRef(a)!;
          if (p[s.axis] !== from) continue;
          for (let k = 0; k < s.count; k++) cells[writeRef({ ...p, [s.axis]: s.at + k })] ??= { s: cell.s };
        }
        if (s.axis === "r" && heights) {
          const hFrom = heights[String(from)];
          if (hFrom != null) for (let k = 0; k < s.count; k++) heights[String(s.at + k)] ??= hFrom;
        }
      }
      return { ...sheet, cells, merges, widths, heights, rows, cols };
    }),
  };
}

// ---------------------------------------------------------------- copy and paste

/** Copied cells (rows x columns), where from, and whether they were cut. */
export type Clip = { sheet: string; from: Area; cells: (WbCell | undefined)[][]; cut: boolean };

export function copyArea(sheet: WbSheet, area: Area, cut = false): Clip {
  const cells: (WbCell | undefined)[][] = [];
  for (let r = area.r1; r <= area.r2; r++) {
    const row: (WbCell | undefined)[] = [];
    for (let c = area.c1; c <= area.c2; c++) row.push(sheet.cells[addr(c, r)]);
    cells.push(row);
  }
  return { sheet: sheet.name, from: area, cells, cut };
}

/**
 * Copied cells pasted at the top-left of `area` (repeated over it when it is a whole multiple of
 * the copy, as Excel does): values, formulas with their references moved, formats. Cut cells move:
 * their formulas stay as they were and the cells they came from are emptied.
 */
export function pasteClip(wb: Workbook, sheetName: string, area: Area, clip: Clip, maxCols: number): Workbook {
  const h = clip.cells.length;
  const w = clip.cells[0]?.length ?? 0;
  if (!h || !w) return wb;
  const rh = area.r2 - area.r1 + 1;
  const cw = area.c2 - area.c1 + 1;
  const times = { r: !clip.cut && rh % h === 0 ? rh / h : 1, c: !clip.cut && cw % w === 0 ? cw / w : 1 };
  const out: Record<string, WbCell | null> = {};
  for (let tr = 0; tr < times.r; tr++)
    for (let tc = 0; tc < times.c; tc++)
      clip.cells.forEach((row, i) =>
        row.forEach((cell, j) => {
          const c = area.c1 + tc * w + j;
          const r = area.r1 + tr * h + i;
          if (c >= maxCols) return;
          const dc = c - (clip.from.c1 + j);
          const dr = r - (clip.from.r1 + i);
          if (!cell) out[addr(c, r)] = null;
          else out[addr(c, r)] = cell.f && !clip.cut ? { ...cell, f: moveFormula(cell.f, dc, dr) } : { ...cell };
        }),
      );
  return {
    sheets: wb.sheets.map((sheet) => {
      const here = sameName(sheet.name, sheetName);
      const source = clip.cut && sameName(sheet.name, clip.sheet);
      if (!here && !source) return sheet;
      const cells = { ...sheet.cells };
      if (source)
        for (let r = clip.from.r1; r <= clip.from.r2; r++) for (let c = clip.from.c1; c <= clip.from.c2; c++) delete cells[addr(c, r)];
      if (here)
        for (const [a, cell] of Object.entries(out)) {
          if (cell) cells[a] = cell;
          else delete cells[a];
        }
      return { ...sheet, cells };
    }),
  };
}
