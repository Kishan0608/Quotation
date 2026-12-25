import type { LoadingSheet } from "./china-file";
import type { LoadingContainer, SideCell } from "./types";

/** The container with these side cells (none: no `side` key). */
const withSide = (c: LoadingContainer, side: SideCell[]): LoadingContainer => {
  const out = { ...c };
  if (side.length) out.side = side;
  else delete out.side;
  return out;
};

/** Several files' loading sheets as one: every line keeps whether its file was the China team's. */
export type MergedSheet = Omit<LoadingSheet, "items"> & { items: (LoadingSheet["items"][number] & { china: boolean })[] };

const sameSheet = (a: LoadingSheet, b: LoadingSheet) =>
  a.title === b.title &&
  a.containers.map((c) => c.number).join("|") === b.containers.map((c) => c.number).join("|") &&
  a.items.length === b.items.length &&
  a.items.every((x, k) => x.description === b.items[k].description && x.qty === b.items[k].qty && x.price === b.items[k].price);

/**
 * Several loading files dropped together (the user, 2026-12-07: "multiple uploader"), e.g. a file
 * per container: one loading with all their containers in order and each file's lines in its own
 * containers. The first file that has them gives the loading's name, number, date and the client's
 * details. A file that is the same as an earlier one (the same file under another name) is left
 * out; `skipped` lists them (indexes into `sheets`).
 */
export function mergeLoadingSheets(sheets: LoadingSheet[]): { sheet: MergedSheet; skipped: number[] } {
  const skipped: number[] = [];
  const kept = sheets.filter((s, i) => {
    const dup = sheets.slice(0, i).some((earlier, j) => !skipped.includes(j) && sameSheet(earlier, s));
    if (dup) skipped.push(i);
    return !dup;
  });
  const [first] = kept;
  const containers: LoadingSheet["containers"] = [];
  const items: MergedSheet["items"] = [];
  // Each file's own cells around its table (container.side): its cells under the table go under the
  // whole loading's table, file after file, so they never land on the next file's lines.
  const under: SideCell[][] = [];
  kept.forEach((s, k) => {
    // A file without date / container lines: its lines go into the last container so far.
    const base = s.containers.length ? containers.length : Math.max(0, containers.length - 1);
    containers.push(
      ...s.containers.map((c, i) => {
        let side = c.side ?? [];
        // The client's block above the table is the loading's (the first file's); a later file's
        // would stand over the previous container's totals row.
        if (k > 0 && i === 0) side = side.filter((x) => !(x.at === "head" && x.r < 0));
        if (i === s.containers.length - 1) {
          under.push(side.filter((x) => x.at === "total" && x.r >= 1));
          side = side.filter((x) => !(x.at === "total" && x.r >= 1));
        }
        return withSide(c, side);
      }),
    );
    items.push(...s.items.map((i) => ({ ...i, container: base + (s.containers.length ? i.container : 0), china: s.china })));
  });
  // Under the last container's totals row: the first file's cells where they were, each next file's
  // after them with a blank row between (nothing dropped, nothing on top of another).
  const tail: SideCell[] = [];
  let next = 1;
  for (const group of under.filter((g) => g.length)) {
    const shift = Math.max(0, next - Math.min(...group.map((x) => x.r)));
    for (const x of group) if (x.r + shift <= 500) tail.push({ ...x, r: x.r + shift });
    next = Math.max(...group.map((x) => x.r + shift + (x.rs ?? 1) - 1)) + 2;
  }
  if (containers.length) {
    const end = containers.length - 1;
    containers[end] = withSide(containers[end], [...(containers[end].side ?? []), ...tail].slice(0, 400));
  }
  const firstOf = <T>(pick: (s: LoadingSheet) => T, has: (v: T) => boolean): T => pick(kept.find((s) => has(pick(s))) ?? first);
  const text = (v: string) => v.trim() !== "";
  return {
    sheet: {
      ...first,
      loadingNo: firstOf((s) => s.loadingNo, (v) => v != null),
      series: firstOf((s) => s.series, (v) => v != null),
      title: firstOf((s) => s.title, text),
      date: firstOf((s) => s.date, (v) => v != null),
      containers,
      items,
      clientInfo: firstOf((s) => s.clientInfo, (v) => v.length > 0),
      clientInfo2: firstOf((s) => s.clientInfo2, (v) => v.length > 0),
      shippingLine: firstOf((s) => s.shippingLine, text),
      blNo: firstOf((s) => s.blNo, text),
      containerType: firstOf((s) => s.containerType, text),
      china: kept.every((s) => s.china),
      // Not the first file's like the rest: the loading's goods value is every file's added up (a file
      // per container), and unknown (null) when one of them has none, rather than a part of it.
      goodsUsd: kept.every((s) => s.goodsUsd != null) ? Math.round(kept.reduce((n, s) => n + (s.goodsUsd ?? 0), 0) * 100) / 100 : null,
      goodsCount: kept.reduce((n, s) => n + s.goodsCount, 0),
    },
    skipped,
  };
}

const REVISED = /\(?\bREV(?:ISED)?\b[\s_-]*(\d*)\)?|副本|\(\d+\)|\bCOPY\b/gi;
/** The name without its REVISED / copy marks, so a revised file's name is the first one's. */
const plainName = (name: string) => name.toUpperCase().replace(/_/g, " ").replace(/\.[A-Z]+$/, "").replace(REVISED, "").replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\b0+(?=\d)/g, "").trim();
/** 0 for the first file, 1 for REVISED, 2 for REVISED 2 ... */
const revisionOf = (name: string) => {
  const m = /\bREV(?:ISED)?\b[\s_-]*(\d{1,2}(?!\d))?/i.exec(name.replace(/_/g, " "));
  return m ? Number(m[1] || 1) : 0;
};

export type NamedSheet = { name: string; sheet: LoadingSheet; modified?: number };

/** Two files of one loading that are versions of the same list (FPP295, then FPP295 REVISED), not a file per container. */
function sameList(a: NamedSheet, b: NamedSheet): boolean {
  if ((revisionOf(a.name) || revisionOf(b.name)) && plainName(a.name) === plainName(b.name)) return true;
  const numbers = (s: LoadingSheet) => s.containers.map((c) => c.number.replace(/\s+/g, "").toUpperCase()).filter(Boolean);
  const [na, nb] = [numbers(a.sheet), numbers(b.sheet)];
  if (na.length && nb.length) return na.some((n) => nb.includes(n));
  // A list without container numbers: most of its lines are the other's.
  const lines = (s: LoadingSheet) => s.items.map((i) => `${i.description}|${i.qty}`);
  const [la, lb] = [lines(a.sheet), new Set(lines(b.sheet))];
  return la.length > 0 && la.filter((l) => lb.has(l)).length >= 0.7 * Math.max(la.length, b.sheet.items.length);
}

/**
 * Of files that are versions of the same list only the newest counts (adding a REVISED file to its
 * first one would double the goods): the highest REVISED, then the file changed last.
 * `older`: the indexes left out, each with the index of the file used in its place.
 */
export function newestVersions(files: NamedSheet[]): { kept: number[]; older: { index: number; by: number }[] } {
  const rank = files.map((_, i) => i).sort((x, y) => revisionOf(files[y].name) - revisionOf(files[x].name) || (files[y].modified ?? 0) - (files[x].modified ?? 0) || x - y);
  const kept: number[] = [];
  const older: { index: number; by: number }[] = [];
  for (const i of rank) {
    const by = kept.find((k) => sameList(files[k], files[i]));
    if (by == null) kept.push(i);
    else older.push({ index: i, by });
  }
  return { kept: kept.sort((x, y) => x - y), older: older.sort((x, y) => x.index - y.index) };
}
