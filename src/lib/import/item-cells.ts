/**
 * An item written over more than one cell, for every reader of a table (the China loading file,
 * the loading's quotation file, the quotation's enquiry import, the inventory import). The user,
 * 2026-12-08: "2" | Flange 150#" under one SIZE / ITEM heading was read as "2"" alone
 * (PLATE_FLANGE_Q235_PRICE_LIST.xlsx: SIZE merged over A:B, then MIN PRICE, NOTE and the
 * suppliers' prices).
 */

const key = (s: string | undefined) => (s ?? "").toUpperCase().replace(/\s+/g, "");

/**
 * The columns that go on with the item column `item` (0-based): right after it, under the same
 * heading (a merged heading reads as its text in each of its cells) or under no heading inside the
 * table (before `last`, the last headed column). Up to 3; `more` also takes other item headings
 * (SIZE | DESCRIPTION) where the caller wants them.
 */
export function itemMoreCols(heads: string[], item: number, last: number, more?: RegExp): number[] {
  const out: number[] = [];
  for (let k = item + 1; k <= item + 3; k++) {
    const h = key(heads[k]);
    if ((h === "" && k < last) || (h !== "" && h === key(heads[item])) || (h !== "" && more?.test((heads[k] ?? "").trim()))) out.push(k);
    else break;
  }
  return out;
}

/**
 * All the item's columns when the one picked may sit inside a merged heading (a column picked by
 * hand or by the AI: B of SIZE over A:B): back to the merge's first cell, then on as itemMoreCols.
 */
export function itemColsAround(heads: string[], col: number, last: number, more?: RegExp): number[] {
  let first = col;
  while (first > 0 && key(heads[first - 1]) !== "" && key(heads[first - 1]) === key(heads[col])) first--;
  return [first, ...itemMoreCols(heads, first, last, more)];
}

/** Only an OD x wall in mm ("33.4X3.38MM"). */
const MM_SIZE = /^\d+(?:\.\d+)?\s*[X×*]\s*\d+(?:\.\d+)?\s*MM$/i;
/** A size in the first cell already: inches, mm, NB or a schedule. */
const HAS_SIZE = /\d\s*(?:"|''|”|MM\b|NB\b|INCH)|SCH/i;

/**
 * The item as written over its cells, one space between them. Left out: a cell that repeats the
 * one before it (a title merged across the row) and a later cell that only gives the size again in
 * mm (the SKL PIPE files FPP209, FPP275 have 1"XSCH40 | 33.4X3.38MM under ITEMS, and their
 * loadings name the item 1"XSCH40).
 */
export function joinCells(parts: string[]): string {
  const cells = parts.map((p) => p.replace(/\s*\n\s*/g, " ").trim()).filter(Boolean);
  return cells.filter((p, k) => k === 0 || (p !== cells[k - 1] && !(MM_SIZE.test(p) && HAS_SIZE.test(cells[0])))).join(" ");
}

/** Only a size: 2", 2 1/2", 21/2", 1.1/2", 114X3.5MM, DN50, 50NB. */
const SIZE_ONLY = /^(?:\d+(?:[\s.-]?\d+\/\d+)?\s*(?:"|''|”|INCH(?:ES)?|IN\b)|\d+(?:\.\d+)?\s*[X×*]\s*\d+(?:\.\d+)?\s*MM|DN\s*\d+|\d+\s*NB)$/i;
/** The kind of fitting. */
const KIND = /\b(?:FLANGES?|ELBOWS?|ELL|TEES?|REDUCERS?|CAPS?|BENDS?|PIPES?|COUPLINGS?|NIPPLES?|UNIONS?|PLUGS?|OLETS?|STUB\s*ENDS?|CROSS(?:ES)?|SWAGES?)\b/i;

/**
 * A line whose item cell gives only the size and whose note names the kind in brackets
 * ("2"" with NOTE "Q235 (Flange 150#)", Sheet1 of the user's example): the kind goes to the item
 * ("2" Flange 150#"), the rest stays the note ("Q235").
 */
export function withKindFromNote(item: string, note: string): { item: string; note: string } {
  if (!SIZE_ONLY.test(item.trim())) return { item, note };
  const m = note.match(/[（(]([^()（）]+)[)）]/);
  if (!m || !KIND.test(m[1])) return { item, note };
  return { item: `${item.trim()} ${m[1].trim()}`, note: note.replace(m[0], " ").replace(/\s{2,}/g, " ").trim() };
}
