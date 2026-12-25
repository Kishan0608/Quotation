import { groupLines, type Box } from "./layout";

/**
 * A PDF page as the table it was printed from: its cells are where the page's own ruling lines say
 * they are (the user, 2026-12-24: "a quotation in PDF cannot take perfect values"). Guessing the
 * columns from the headings put "3000 PCS | 1000 PCS | 1000 PCS" on one line, split a description
 * that wraps into three items and lost the second of two tables side by side. A table printed
 * without lines is read by where its words stand.
 */

/** A ruling line: `at` = its x (a vertical one) or y (a horizontal one), and the stretch it covers. */
export type Rule = { at: number; from: number; to: number };
/** What a page has on it, in the way it is read (top-left origin, a turned page turned back). */
export type PageMarks = { boxes: Box[]; v: Rule[]; h: Rule[]; width: number; height: number };
/** A table cell; a merged cell has the same `id` (and text) in every row and column it covers, as in Excel. */
export type Cell = { t: string; id: string };
/**
 * A table, or a stretch of plain text, of one page: its rows and where its columns stand (null: plain text).
 * `bands`: a ruled table's rows from line to line. `parts`: the texts of each line of a stretch without
 * ruled cells, where they stand (for who puts the page back as a sheet: loading/pdf-grid.ts).
 */
export type Zone = { rows: Cell[][]; cols: { x0: number; x1: number }[] | null; ys: number[]; bands?: { y0: number; y1: number }[]; parts?: Box[][] };

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};
const midY = (b: Box) => (b.y0 + b.y1) / 2;
const midX = (b: Box) => (b.x0 + b.x1) / 2;

/** Lines closer than this are one line (a double border, a border drawn by both of its cells). */
const SAME_LINE = 2.6;
/** A dotted or dashed line's gaps. */
const DASH_GAP = 4;
/** A shorter line is a letter's stroke, an underline or a tick, not a table's. */
const MIN_RULE = 7;

/** Rules on the same line as one, dashes and per-cell borders joined; short strokes left out. */
export function mergeRules(rules: Rule[]): Rule[] {
  const sorted = [...rules].sort((a, b) => a.at - b.at);
  const groups: Rule[][] = [];
  for (const r of sorted) {
    const g = groups[groups.length - 1];
    if (g && r.at - g[0].at <= SAME_LINE) g.push(r);
    else groups.push([r]);
  }
  return groups.flatMap((g) => {
    const at = median(g.map((r) => r.at));
    const parts: Rule[] = [];
    for (const r of [...g].sort((a, b) => a.from - b.from)) {
      const last = parts[parts.length - 1];
      if (last && r.from <= last.to + DASH_GAP) last.to = Math.max(last.to, r.to);
      else parts.push({ at, from: r.from, to: r.to });
    }
    return parts.filter((r) => r.to - r.from >= MIN_RULE);
  });
}

/** The rules that touch or cross each other, as tables (a frame around the letterhead is one of its own). */
function ruleGroups(v: Rule[], h: Rule[]): { v: Rule[]; h: Rule[] }[] {
  const parent = [...v, ...h].map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const near = SAME_LINE + 0.6;
  v.forEach((a, i) =>
    h.forEach((b, j) => {
      if (a.at >= b.from - near && a.at <= b.to + near && b.at >= a.from - near && b.at <= a.to + near) parent[root(i)] = root(v.length + j);
    }),
  );
  const groups = new Map<number, { v: Rule[]; h: Rule[] }>();
  const of = (i: number) => {
    const r = root(i);
    if (!groups.has(r)) groups.set(r, { v: [], h: [] });
    return groups.get(r)!;
  };
  v.forEach((r, i) => of(i).v.push(r));
  h.forEach((r, j) => of(v.length + j).h.push(r));
  return [...groups.values()];
}

const unique = (xs: number[]) => {
  const out: number[] = [];
  for (const x of [...xs].sort((a, b) => a - b)) if (!out.length || x - out[out.length - 1] > SAME_LINE) out.push(x);
  return out;
};

/** How wide each letter is, about (a bold W and a full stop are not the same): to find where in a text a place is. */
const LETTER = (c: string) => (/[ .,:;'|!Iil1()[\]]/.test(c) ? 0.32 : /[MW@%mw]/.test(c) ? 0.9 : /[A-Z0-9#&]/.test(c) ? 0.62 : 0.52);

/**
 * A text the PDF wrote as one piece over two cells ("500 PCS" where 500 ends one column and PCS
 * starts the next) as a piece per cell: cut at the space standing on the ruling line. A long text
 * that only runs over the next (empty) cell has no space just there and stays whole.
 */
export function splitAtRules(box: Box, rules: number[]): Box[] {
  const inside = rules.filter((x) => x > box.x0 + 1.5 && x < box.x1 - 1.5);
  if (!inside.length || box.text.length < 3) return [box];
  const w = [...box.text].map(LETTER);
  const scale = (box.x1 - box.x0) / w.reduce((a, b) => a + b, 0);
  const h = box.y1 - box.y0;
  const cuts: { at: number; x: number }[] = [];
  let x = box.x0;
  [...box.text].forEach((c, i) => {
    const next = x + w[i] * scale;
    if (c === " ") {
      const rule = inside.find((r) => r >= x - 0.35 * h && r <= next + 0.35 * h);
      if (rule != null && !cuts.some((k) => k.x === rule)) cuts.push({ at: i, x: rule });
    }
    x = next;
  });
  if (!cuts.length) return [box];
  const out: Box[] = [];
  let from = 0;
  let left = box.x0;
  for (const c of [...cuts, { at: box.text.length, x: box.x1 }]) {
    const text = box.text.slice(from, c.at).trim();
    if (text) out.push({ ...box, text, x0: left + (from ? 0.5 : 0), x1: c.x - 0.5 });
    from = c.at + 1;
    left = c.x;
  }
  return out;
}

/** The text of a cell: its lines top to bottom, the words of a line left to right. */
function cellText(boxes: Box[]): string {
  return joinPieces(groupLines(boxes).map((line) => joinWords(line)));
}
/** Words of one line; pieces of one word (drawn letter by letter, or "114X3." "5MM") stand without a space. */
export function joinWords(line: Box[]): string {
  let out = "";
  let last: Box | null = null;
  for (const b of [...line].sort((p, q) => p.x0 - q.x0)) {
    const h = b.y1 - b.y0 || 8;
    const gap = last ? b.x0 - last.x1 : 0;
    out += last && gap > 0.12 * h ? ` ${b.text}` : b.text;
    last = b;
  }
  return out.replace(/\s+/g, " ").trim();
}
/** A wrapped cell's lines as one text; a word cut at a hyphen or slash goes on without a space. */
const joinPieces = (lines: string[]) =>
  lines
    .filter(Boolean)
    .reduce((a, b) => (!a ? b : /[-–/]$/.test(a) && /^\S/.test(b) && /\d[-–/]$/.test(a) ? `${a}${b}` : `${a} ${b}`), "")
    .replace(/\s+/g, " ")
    .trim();

/** A quantity, a price, an amount: "3,000 Nos", "24.50", "₹ 1,250.00". */
const FIGURE = /^(?:₹|¥|\$|RS\.?|INR|RMB|USD)?\s*\d[\d,.]*\s*(?:PCS?|NOS?|EA|SETS?|KGS?|MTRS?|UNITS?|PIECES?|%)?\.?$/i;

/**
 * The rows inside one band of a table (between two horizontal lines). Usually one row, its long
 * cells wrapped onto more lines. A Tally order draws no lines between its items: there every
 * figure of the fullest figure column starts a row, and the text lines under it (or, in a table
 * set in the middle of its cells, the nearest ones) belong to it.
 */
function rowsOfBand(byCol: Box[][]): Box[][][] {
  const lines = byCol.map((boxes) => groupLines(boxes).map((l) => ({ y: median(l.map(midY)), boxes: l, text: joinWords(l) })));
  const figures = lines.map((ls) => ls.filter((l) => FIGURE.test(l.text)));
  // A column of figures only (a date or a wrapped description has other text too).
  const cols = figures.map((f, c) => (f.length > 1 && f.length === lines[c].length ? f : [])).sort((a, b) => b.length - a.length);
  // Two figure columns must agree that there is more than one row: one alone may be a wrapped "3000 / 2".
  const starts = cols.length > 1 && cols[1].length > 1 ? cols[0].map((l) => l.y) : cols[0].length > 2 ? cols[0].map((l) => l.y) : [];
  if (starts.length < 2) return [byCol];
  const h = median(byCol.flat().map((b) => b.y1 - b.y0)) || 8;
  const firstText = Math.min(...lines.flat().map((l) => l.y));
  // Text above the first figure: the cells are set in the middle, a line goes to the nearest figure.
  const middle = firstText < starts[0] - 0.6 * h;
  const rowOf = (y: number) => {
    if (middle) return starts.reduce((best, s, i) => (Math.abs(s - y) < Math.abs(starts[best] - y) ? i : best), 0);
    let at = 0;
    starts.forEach((s, i) => {
      if (y >= s - 0.6 * h) at = i;
    });
    return at;
  };
  return starts.map((_, i) => lines.map((ls) => ls.filter((l) => rowOf(l.y) === i).flatMap((l) => l.boxes)));
}

/** One ruled table: its rows and columns from its lines, a merged cell known by the line that is missing in it. */
function ruledZone(v: Rule[], h: Rule[], boxes: Box[], key: string): Zone | null {
  const xs = unique(v.map((r) => r.at));
  const ys = unique(h.map((r) => r.at));
  if (!xs.length || !ys.length) return null;
  // A table without its outer lines: the horizontal lines run on past the last vertical one, and the other way round.
  const left = Math.min(...h.map((r) => r.from));
  const right = Math.max(...h.map((r) => r.to));
  const top = Math.min(...v.map((r) => r.from));
  const bottom = Math.max(...v.map((r) => r.to));
  if (left < xs[0] - MIN_RULE) xs.unshift(left);
  if (right > xs[xs.length - 1] + MIN_RULE) xs.push(right);
  if (top < ys[0] - MIN_RULE) ys.unshift(top);
  if (bottom > ys[ys.length - 1] + MIN_RULE) ys.push(bottom);
  if (xs.length < 3 || ys.length < 2) return null;

  const nCols = xs.length - 1;
  const nBands = ys.length - 1;
  /** Whether a rule at `at` covers most of from..to. */
  const drawn = (rules: Rule[], at: number, from: number, to: number) => {
    let covered = 0;
    for (const r of rules) if (Math.abs(r.at - at) <= SAME_LINE) covered += Math.max(0, Math.min(r.to, to) - Math.max(r.from, from));
    return covered >= 0.55 * (to - from);
  };
  const lineLeft = (band: number, col: number) => col === 0 || col === nCols || drawn(v, xs[col], ys[band], ys[band + 1]);

  // Every text in its band and column; one written over two cells is cut at the line between them.
  const at: Box[][][] = Array.from({ length: nBands }, () => Array.from({ length: nCols }, () => []));
  for (const b of boxes) {
    const y = midY(b);
    const band = Math.min(nBands - 1, Math.max(0, ys.findIndex((edge, i) => i > 0 && y < edge) - 1));
    if (y > ys[nBands] || ys.findIndex((edge, i) => i > 0 && y < edge) < 0) continue;
    const edges = xs.filter((_, c) => c > 0 && c < nCols && lineLeft(band, c));
    for (const piece of splitAtRules(b, edges)) {
      const inCol = (x: number) => Math.min(nCols - 1, Math.max(0, xs.findIndex((edge, i) => i > 0 && x < edge) - 1 < 0 ? nCols - 1 : xs.findIndex((edge, i) => i > 0 && x < edge) - 1));
      // A long text running on over the next cells belongs where it starts; one set in the middle, where its middle is.
      const runsOver = edges.some((x) => x > piece.x0 + 1.5 && x < piece.x1 - 1.5);
      const start = inCol(piece.x0 + 1);
      const col = runsOver && piece.x0 - xs[start] <= 6 ? start : inCol(midX(piece));
      at[band][col].push(piece);
    }
  }

  // A title merged across the table (no line inside it, where the other rows have theirs), written in
  // pieces with wide spaces ("1. 箱号：TIIU2630493    铅封：SITZ577750"): one cell. Never a row with figures (a total).
  const inner = (band: number) => Array.from({ length: Math.max(0, nCols - 1) }, (_, k) => lineLeft(band, k + 1));
  const ruled = Array.from({ length: nBands }, (_, band) => inner(band).filter(Boolean).length >= 0.6 * (nCols - 1)).filter(Boolean).length >= 0.5 * nBands;
  if (ruled && nCols >= 4)
    for (let band = 0; band < nBands; band++) {
      const lines = inner(band);
      for (let from = 0, to = 0; from < nCols; from = to) {
        to = from + 1;
        while (to < nCols && !lines[to - 1]) to++;
        const cells = at[band].slice(from, to);
        if (to - from < 3 || to - from < 0.4 * nCols || cells.filter((c) => c.length).length < 2) continue;
        const words = cells.filter((c) => c.length).map(cellText);
        if (words.some((t, k) => FIGURE.test(t) && !(k === 0 && /^\d{1,3}[.)、]?$/.test(t)))) continue;
        at[band][from] = cells.flat();
        for (let col = from + 1; col < to; col++) at[band][col] = [];
      }
    }

  // Merged cells: no line between two neighbours, and not a text of its own in both.
  const id = (band: number, col: number) => band * nCols + col;
  const parent = Array.from({ length: nBands * nCols }, (_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const has = Array.from({ length: nBands * nCols }, (_, i) => at[Math.floor(i / nCols)][i % nCols].length > 0);
  const join = (a: number, b: number) => {
    const [p, q] = [root(a), root(b)];
    if (p === q || (has[p] && has[q])) return;
    parent[Math.max(p, q)] = Math.min(p, q);
    has[Math.min(p, q)] ||= has[Math.max(p, q)];
  };
  for (let band = 0; band < nBands; band++) for (let col = 1; col < nCols; col++) if (!lineLeft(band, col)) join(id(band, col - 1), id(band, col));
  for (let band = 1; band < nBands; band++) for (let col = 0; col < nCols; col++) if (!drawn(h, ys[band], xs[col], xs[col + 1])) join(id(band - 1, col), id(band, col));
  const textOf = new Map<number, string>();
  for (let band = 0; band < nBands; band++)
    for (let col = 0; col < nCols; col++) {
      if (!at[band][col].length) continue;
      const r = root(id(band, col));
      textOf.set(r, joinPieces([textOf.get(r) ?? "", cellText(at[band][col])]));
    }

  const rows: Cell[][] = [];
  const rowYs: number[] = [];
  const bands: { y0: number; y1: number }[] = [];
  for (let band = 0; band < nBands; band++) {
    const parts = rowsOfBand(at[band]);
    parts.forEach(() => bands.push({ y0: ys[band], y1: ys[band + 1] }));
    if (parts.length === 1) {
      rows.push(Array.from({ length: nCols }, (_, col) => ({ t: textOf.get(root(id(band, col))) ?? "", id: `${key}.${root(id(band, col))}` })));
      rowYs.push((ys[band] + ys[band + 1]) / 2);
      continue;
    }
    parts.forEach((cols, k) => {
      // Several rows in the band: a cell merged across columns keeps its text in each of them.
      const text = new Map<number, string>();
      cols.forEach((bs, col) => {
        if (!bs.length) return;
        const r = root(id(band, col));
        text.set(r, joinPieces([text.get(r) ?? "", cellText(bs)]));
      });
      rows.push(cols.map((_, col) => ({ t: text.get(root(id(band, col))) ?? "", id: `${key}.${root(id(band, col))}.${k}` })));
      rowYs.push(median(cols.flat().map(midY)));
    });
  }
  return { rows, cols: xs.slice(0, -1).map((x, i) => ({ x0: x, x1: xs[i + 1] })), ys: rowYs, bands };
}

/** The space between two words of one cell, in line heights; wider is another cell. */
const WORD_GAP = 0.62;

/**
 * A stretch of the page without vertical lines: a letter, or a table set out by spaces. The columns
 * are where its lines (three cells or more, or two for a two-column list) have words above each
 * other; lines drawn across the page part its rows, else a line with no figures goes with the row
 * it wraps from.
 */
function plainZone(boxes: Box[], h: Rule[], key: string): Zone {
  const lines = groupLines(boxes);
  const size = median(boxes.map((b) => b.y1 - b.y0)) || 8;
  const phrases = lines.map((line) => {
    const out: Box[] = [];
    for (const b of line) {
      const last = out[out.length - 1];
      const lh = Math.max(size * 0.8, b.y1 - b.y0);
      if (last && b.x0 - last.x1 < WORD_GAP * lh) out[out.length - 1] = { ...last, text: joinWords([last, b]), x1: Math.max(last.x1, b.x1), y0: Math.min(last.y0, b.y0), y1: Math.max(last.y1, b.y1) };
      else out.push({ ...b });
    }
    return out;
  });
  const flat = (): Zone => ({ rows: lines.map((l, r) => [{ t: joinWords(l), id: `${key}.${r}` }]), cols: null, ys: lines.map((l) => median(l.map(midY))), parts: lines });
  const need = phrases.filter((l) => l.length >= 3).length >= 2 ? 3 : 2;
  const table = phrases.filter((l) => l.length >= need);
  if (table.length < 2) return flat();

  // How many of the table's lines have words at each place across: a column is a run with enough of them.
  const left = Math.floor(Math.min(...table.flat().map((b) => b.x0)));
  const right = Math.ceil(Math.max(...table.flat().map((b) => b.x1)));
  const cover = new Array<number>(right - left + 1).fill(0);
  for (const line of table) for (const b of line) for (let x = Math.floor(b.x0); x <= Math.ceil(b.x1); x++) cover[x - left]++;
  const enough = Math.max(1, Math.ceil(table.length * 0.08));
  const cols: { x0: number; x1: number }[] = [];
  cover.forEach((n, i) => {
    if (n < enough) return;
    const last = cols[cols.length - 1];
    if (last && last.x1 >= left + i - 1) last.x1 = left + i;
    else cols.push({ x0: left + i, x1: left + i });
  });
  if (cols.length < 2) return flat();
  const colOf = (b: Box) => {
    // The column it shares the most width with.
    let best = 0;
    let most = -Infinity;
    cols.forEach((c, i) => {
      const shared = Math.min(b.x1, c.x1) - Math.max(b.x0, c.x0);
      if (shared > most) [best, most] = [i, shared];
    });
    return best;
  };

  const across = mergeRules(h).filter((r) => r.to - r.from >= 0.5 * (right - left));
  const bandOf = (y: number) => across.filter((r) => r.at < y).length;
  const rows: { y: number; cells: Box[][]; band: number; whole: boolean }[] = phrases.map((line) => {
    const cells: Box[][] = cols.map(() => []);
    for (const b of line) cells[colOf(b)].push(b);
    const y = median(line.map(midY));
    return { y, cells, band: bandOf(y), whole: line.length === 1 && line[0].x1 - line[0].x0 > 0.6 * (right - left) };
  });
  const lineRows = across.length >= 3 && across.length >= table.length * 0.6;
  const out: { y: number; cells: Box[][] }[] = [];
  const filled = (r: { cells: Box[][] }) => r.cells.filter((c) => c.length).length;
  for (const row of rows) {
    const last = out[out.length - 1];
    const prev = rows[rows.indexOf(row) - 1];
    // Between two lines across the page: one row. Without them: a line with one or two cells of
    // words (no figures) right under a fuller one goes on with it.
    const wraps =
      last != null &&
      prev != null &&
      !row.whole &&
      (lineRows
        ? prev.band === row.band && row.band > 0
        : filled(row) < need && filled(last) >= need && row.y - prev.y <= 1.6 * size && row.cells.every((c, i) => !c.length || (last.cells[i].length > 0 && !FIGURE.test(joinWords(c)))));
    if (wraps) row.cells.forEach((c, i) => last!.cells[i].push(...c));
    else out.push({ y: row.y, cells: row.cells.map((c) => [...c]) });
  }
  return { rows: out.map((r, i) => r.cells.map((c, col) => ({ t: cellText(c), id: `${key}.${i}.${col}` }))), cols, ys: out.map((r) => r.y), parts: lines };
}

/** The tables and texts of a page, top to bottom. */
export function pageZones(marks: PageMarks, page: number): Zone[] {
  const v = mergeRules(marks.v);
  const h = mergeRules(marks.h);
  const left = new Set(marks.boxes);
  const zones: { y: number; zone: Zone }[] = [];
  const areas: { x0: number; x1: number; y0: number; y1: number }[] = [];
  ruleGroups(v, h)
    .map((g) => ({
      ...g,
      x0: Math.min(...g.v.map((r) => r.at), ...g.h.map((r) => r.from)),
      x1: Math.max(...g.v.map((r) => r.at), ...g.h.map((r) => r.to)),
      y0: Math.min(...g.h.map((r) => r.at), ...g.v.map((r) => r.from)),
      y1: Math.max(...g.h.map((r) => r.at), ...g.v.map((r) => r.to)),
    }))
    // The inner of two tables first (a table inside a frame drawn around the page).
    .sort((a, b) => (a.x1 - a.x0) * (a.y1 - a.y0) - (b.x1 - b.x0) * (b.y1 - b.y0))
    .forEach((g, k) => {
      if (g.v.length < 2 || g.h.length < 1) return;
      const inside = [...left].filter((b) => midX(b) > g.x0 - 1 && midX(b) < g.x1 + 1 && midY(b) > g.y0 - 1 && midY(b) < g.y1 + 1);
      if (inside.length < 3) return;
      const zone = ruledZone(g.v, g.h, inside, `${page}.${k}`);
      if (!zone) return;
      inside.forEach((b) => left.delete(b));
      zones.push({ y: g.y0, zone });
      areas.push(g);
    });
  // The words outside the tables, in stretches between them.
  const rest = [...left].sort((a, b) => midY(a) - midY(b));
  const stretches: Box[][] = [];
  const gapAt = (b: Box) => areas.filter((a) => a.y0 < midY(b)).length;
  for (const b of rest) {
    const s = stretches[stretches.length - 1];
    if (s && gapAt(s[0]) === gapAt(b)) s.push(b);
    else stretches.push([b]);
  }
  stretches.forEach((s, k) => zones.push({ y: Math.min(...s.map(midY)), zone: plainZone(s, h, `${page}.t${k}`) }));
  return zones.sort((a, b) => a.y - b.y).map((z) => z.zone);
}
