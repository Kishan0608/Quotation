import { groupLines, type Box } from "./layout";
import { joinWords, pageZones, type PageMarks, type Rule, type Zone } from "./pdf-cells";
import { headRole } from "./tables";

/**
 * Excel prints a sheet too wide for the paper as its first columns down all their pages, then the
 * other columns on more pages: "48X2.5MM" on page 1 and its quantity on page 2 or 5, and a title
 * merged over the sheet cut in the middle of a word. Every row stands at the same height on each of
 * them, so the pages are laid side by side again and read as the one sheet they were (the user's own
 * loading files saved as PDF, 2026-12-24: 0 of 19 quantities were found before).
 */

/** A page as printed; null marks: a picture (nothing on it to lay beside another page). */
export type PrintedPage = { marks: PageMarks | null; zones: Zone[] };

const text = (z: Zone, r: number) => z.rows[r].filter((c, k) => c.t && (k === 0 || c.id !== z.rows[r][k - 1].id));
const near = (a: number, b: number) => Math.abs(a - b) <= 1.6;
const midY = (b: Box) => (b.y0 + b.y1) / 2;
const midX = (b: Box) => (b.x0 + b.x1) / 2;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const lineY = (l: Box[]) => median(l.map(midY));

/** A page that names the items: a heading of theirs, or a column of sizes. */
function hasItems(zones: Zone[]): boolean {
  return zones.some((z) => {
    if (!z.cols) return false;
    if (z.rows.some((row) => row.filter((c, k) => k === 0 || c.id !== row[k - 1].id).some((c) => ["item", "size", "od"].includes(headRole(c.t) ?? "")) && row.filter((c) => c.t).length > 1)) return true;
    // 114X3.5MM or 2"XSCH40, not a length ("115MM") or a measured wall.
    const sized = z.rows.filter((row) => row.some((c) => /\d\s*(?:"|”|″|'')|\d\s*[X×]\s*\d/i.test(c.t))).length;
    return z.rows.length >= 3 && sized >= 0.5 * z.rows.length;
  });
}

/**
 * Whether page `q` prints more columns of page `p`'s rows: every row of it stands where `p` has one,
 * all of them the same little bit off the row's middle at most (text set at the top or the bottom of its cell).
 */
function belongs(p: Zone[], q: Zone[], more: boolean): boolean {
  const base = p.flatMap((z) => z.ys);
  const on = (y: number) => base.some((b) => near(y, b));
  const own = q.flatMap((z) => (z.cols && z.bands ? z.ys.filter((_, r) => text(z, r).length > 0) : []));
  if (own.length >= 3) return own.filter(on).length >= 0.8 * own.length;
  // Words only (the client's address, the measured walls): the lines beside a title merged over two rows don't count.
  const bands = p.flatMap((z) => z.bands ?? []);
  const row = median(bands.map((b) => b.y1 - b.y0));
  const lines = q.flatMap((z) => (z.parts ? z.parts.map(lineY) : z.ys)).filter((y) => !bands.some((b) => b.y1 - b.y0 > 1.6 * row && y > b.y0 && y < b.y1));
  const off = lines.map((y) => {
    const b = bands.find((x) => y >= x.y0 && y < x.y1);
    return b ? y - (b.y0 + b.y1) / 2 : on(y) ? 0 : NaN;
  });
  const usual = median(off.filter((d) => Number.isFinite(d)));
  const hits = off.filter((d) => Math.abs(d - usual) <= 1.2 && Math.abs(d) <= 0.3 * (row || 6)).length;
  if (lines.length >= 4) return hits >= (more ? 0.6 : 0.8) * lines.length;
  return more && hits === lines.length;
}

/** Every page's tables, the pages of a sheet cut by the paper read as one. */
export function joinSplitPages(pages: PrintedPage[]): Zone[][] {
  // Each sheet of a workbook: its pages one after another (the last may have only its totals), then the pages with its other columns.
  const sheets: { base: number[]; joined: Map<number, number[]>; at: number }[] = [];
  pages.forEach(({ zones, marks }, p) => {
    const sheet = sheets[sheets.length - 1];
    if (hasItems(zones)) {
      if (sheet && !sheet.joined.size && sheet.base[sheet.base.length - 1] === p - 1) sheet.base.push(p);
      else sheets.push({ base: [p], joined: new Map(), at: 0 });
      return;
    }
    if (!sheet || !marks || !zones.length) return;
    // In the order they are printed: the next items page, or the first again (the next columns).
    const { base, joined } = sheet;
    const order = base.map((_, k) => (sheet.at + k) % base.length);
    const to = order.find((k) => belongs(pages[base[k]].zones, zones, joined.size > 0));
    if (to != null) {
      joined.set(base[to], [...(joined.get(base[to]) ?? []), p]);
      sheet.at = (to + 1) % base.length;
    } else if (!joined.size && base[base.length - 1] === p - 1) base.push(p);
  });
  const out = pages.map((p) => p.zones);
  for (const { joined } of sheets)
    for (const [p, qs] of joined) {
      out[p] = pageZones(qs.reduce((wide, q) => beside(wide, pages[q].marks!, leftOf(pages[p].marks!)), pages[p].marks!), p + 1);
      for (const q of qs) out[q] = [];
    }
  return out;
}

/** Where the printed part of a page starts: its table's first line (a title cut by the edge starts before it), else its first letter. */
const leftOfRules = (m: PageMarks) => Math.min(Infinity, ...m.v.map((r) => r.at), ...m.h.map((r) => r.from));
const leftOf = (m: PageMarks) => (Number.isFinite(leftOfRules(m)) ? leftOfRules(m) : Math.min(...m.boxes.map((b) => b.x0)));
const rightOfRules = (m: PageMarks) => Math.max(-Infinity, ...m.v.map((r) => r.at), ...m.h.map((r) => r.to));
const crosses = (r: Rule, y: number) => y > r.from + 0.5 && y < r.to - 0.5;

/**
 * The words of a line that go on over the paper's edge: its last cell (the client's address, not the
 * title far left of it), or more of it when the next page prints more of it again.
 */
function cutPart(line: Box[], next: Box[]): Box[] {
  const starts = line.flatMap((b, k) => (k === 0 || b.x0 - line[k - 1].x1 >= 1.2 * (b.y1 - b.y0) ? [k] : []));
  const said = joinWords(next);
  let from = starts[starts.length - 1] ?? 0;
  let twice = printedTwice(joinWords(line.slice(from)), said);
  for (const k of starts.slice(0, -1).reverse()) {
    const n = printedTwice(joinWords(line.slice(k)), said);
    if (n > twice) [from, twice] = [k, n];
  }
  return line.slice(from);
}

/** Page `q` laid to the right of `p`, a text the paper's edge cut put together again. */
function beside(p: PageMarks, q: PageMarks, margin: number): PageMarks {
  const left = Math.min(margin, leftOfRules(q));
  const rules = rightOfRules(p);
  const gone = new Set<Box>();
  const whole: { box: Box; endsAt: number }[] = [];
  for (const line of groupLines(q.boxes)) {
    const first = line[0];
    // A cell's text starts inside its cell; letters at or left of the page's margin are only there because the paper cut them.
    if (first.x0 > left + 0.5) continue;
    const y = lineY(line);
    const before = p.boxes.filter((b) => Math.abs(midY(b) - y) <= 2).sort((a, b) => a.x0 - b.x0);
    if (!before.length) continue;
    // The cell's part on each page: right of the last line down on the left page, up to the first one on the right page.
    const wallP = Math.max(-Infinity, ...p.v.filter((r) => crosses(r, y)).map((r) => r.at));
    const wallsQ = q.v.filter((r) => crosses(r, y)).map((r) => r.at);
    if (wallsQ.some((x) => x <= left + 3)) continue;
    const edge = Math.min(...wallsQ, Number.isFinite(rightOfRules(q)) ? rightOfRules(q) + 1 : Infinity);
    const b = line.filter((x) => midX(x) < edge);
    const a = cutPart(before.filter((x) => midX(x) > wallP), b);
    if (!a.length || !b.length) continue;
    const said = joinCut(joinWords(a), joinWords(b), first.x0 < left - 0.3 || a[a.length - 1].x1 > rules + 0.3);
    if (said == null) continue;
    [...a, ...b].forEach((x) => gone.add(x));
    whole.push({ box: { ...a[0], text: said, y0: Math.min(...a.map((x) => x.y0)), y1: Math.max(...a.map((x) => x.y1)) }, endsAt: b[b.length - 1].x1 - left });
  }
  const kept = p.boxes.filter((b) => !gone.has(b));
  const beyond = Math.max(-Infinity, ...kept.map((b) => b.x1));
  const right = beyond > rules + 1 ? beyond + 3 : rules;
  const shift = right - left;
  return {
    boxes: [
      ...kept,
      ...whole.map(({ box, endsAt }) => ({ ...box, x1: Math.max(box.x0 + 1, right + endsAt) })),
      ...q.boxes.filter((b) => !gone.has(b)).map((b) => ({ ...b, x0: b.x0 + shift, x1: b.x1 + shift })),
    ],
    v: [...p.v, ...q.v.map((r) => ({ ...r, at: r.at + shift }))],
    h: [...p.h, ...q.h.map((r) => ({ ...r, from: r.from + shift, to: r.to + shift }))],
    width: right + q.width - left,
    height: Math.max(p.height, q.height),
  };
}

const bare = (s: string) => s.replace(/\s+/g, "");
/** How many letters at the end of the one are the first letters of the other. */
function printedTwice(a: string, b: string): number {
  const [x, y] = [bare(a), bare(b)];
  for (let k = Math.min(x.length, y.length); k > 0; k--) if (x.endsWith(y.slice(0, k))) return k;
  return 0;
}

/**
 * A line cut by the paper's edge: the letters at the cut are printed on both pages ("2ND SHIPMENT（L" and
 * "D SHIPMENT（LOADING ..."). Null when the second is not the first going on. `atEdge`: the paper
 * surely cut it there (it runs into the edge), so it goes on even when no letter is printed twice.
 */
export function joinCut(a: string, b: string, atEdge: boolean): string | null {
  const twice = printedTwice(a, b);
  if (!atEdge && (twice < 3 || !/[A-Z\u4e00-\u9fff]/i.test(bare(b).slice(0, twice)))) return null;
  // What the second page adds, from after the letters it repeats (its own spaces kept).
  let at = 0;
  for (let n = 0; at < b.length && n < twice; at++) if (!/\s/.test(b[at])) n++;
  return `${a}${b.slice(at)}`.replace(/\s+/g, " ").trim();
}
