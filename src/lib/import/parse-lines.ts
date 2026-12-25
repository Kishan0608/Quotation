/** One item line found in an uploaded enquiry list: the item text and the quantity (if any). */
export type ImportCandidate = {
  /** The line as read (shown to the user). */
  text: string;
  /** Table rows: the item cell, the code cell and the note / length cell, each on its own. */
  name?: string;
  code?: string;
  note?: string;
  qty: number | null;
  /** The weight per piece a table gives (WT IN KGS): picks between versions of an item that differ in length. */
  weight?: number;
  /** How sure the reader (OCR) was of the item text / the quantity, 0-100 (absent = typed text). */
  conf?: number;
  qtyConf?: number;
  /** The quantity was read from a QTY column of a table. */
  qtyFromColumn?: boolean;
  /** A row under an item heading of a table (kept even when it isn't in the inventory). */
  tableRow?: boolean;
  /** Not an item: a heading for the lines after it ("MS TEE"); empty: a new table starts, under no heading. */
  heading?: boolean;
  /** The heading of the column its quantity is in (MEDIUM, SEAMLESS SCH-40, CONCENTRIC): for this line only. */
  section?: string;
  /** Why the quantity must be looked at ("The file gives this in KGS, not pieces."). */
  qtyWhy?: string;
  /** A line of plain text that may not be an item. */
  weak?: boolean;
};

const num = (s: string) => {
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * A number as written in a table cell, forgiving the usual OCR slips in digits
 * ("5OO" -> 500, "1,2O0" -> 1200, "l00" -> 100). Null when the cell isn't a number.
 */
export function readNumber(cell: string): number | null {
  const s = cell.replace(/\s+/g, "");
  if (!s || !/\d/.test(s)) return null;
  const fixed = s.replace(/[Oo]/g, "0").replace(/[Il|!]/g, "1").replace(/(?<=\d)[Ss]|[Ss](?=\d)/g, "5").replace(/(?<=\d)B|B(?=\d)/g, "8");
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(fixed)) return null;
  return num(fixed);
}

const SKIP = /^(s\.?\s*no\.?|sr\.?\s*no\.?|sl\.?\s*no\.?|total|grand\s*total|sub\s*total|subtotal|amount|page\s+\d+)\b/i;

/**
 * Reads one line of free text ("1. 114XSCH40 - 500 pcs", "F5 114X3.5MM 300MM 200") into the
 * item text and its quantity. Returns null for blank lines, headings and totals.
 */
export function parseLine(line: string): ImportCandidate | null {
  let s = line
    .replace(/\t/g, " ")
    // The quantity typed against the unit: "219x5.75 mm400" is 219X5.75MM, 400 pieces.
    .replace(/(\d\s*mm)(?=\d)/gi, "$1 ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s || !/[a-z0-9]/i.test(s)) return null;
  if (SKIP.test(s) || (/\b(item|description|particulars?)\b/i.test(s) && /\b(qty|quantity)\b/i.test(s))) return null;

  let qty: number | null = null;
  const patterns = [
    /\b(?:qty|quantity|nos?\.?)\s*[:=\-]?\s*(\d[\d,]*(?:\.\d+)?)/i, // "Qty: 500", "Nos 20"
    /(?<![x×*.\d])(\d[\d,]*(?:\.\d+)?)\s*(?:pcs|pc|nos|pieces|units|qty)\b\.?/i, // "500 pcs"
    /(?<=[\s,;|:\-])(\d[\d,]*)\s*$/, // a number on its own at the end: "114XSCH40  500"
  ];
  for (const p of patterns) {
    const m = s.match(p);
    if (!m) continue;
    const n = num(m[1]);
    if (n == null) continue;
    qty = n;
    s = (s.slice(0, m.index) + " " + s.slice((m.index ?? 0) + m[0].length)).trim();
    break;
  }

  // Leading serial number: "1.", "2)", "3 -", "#4".
  s = s.replace(/^#?\d{1,3}\s*[.):\-]\s+/, "").replace(/^[\s\-–|,;:]+|[\s\-–|,;:]+$/g, "").trim();
  if (!/[a-z0-9]/i.test(s) || s.length < 2) return null;
  return { text: s.slice(0, 200), qty };
}
