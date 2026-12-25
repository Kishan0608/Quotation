import { joinCells, withKindFromNote } from "./item-cells";
import { sectionOf } from "./match";
import { parseLine, readNumber, type ImportCandidate } from "./parse-lines";
import type { Cell, Zone } from "./pdf-cells";

/**
 * One reader for every table a customer sends, from a PDF (pdf-cells.ts) or an Excel file: which
 * column is the item, its size, wall or class, which is the quantity - and the tables where the
 * walls, the reducer kinds or the sizes ARE the columns (SIZE | MEDIUM | HEAVY | SEAMLESS SCH-40),
 * tables side by side, two-line headings, and a table going on over the next pages. The user,
 * 2026-12-24: "a quotation in PDF cannot take perfect values": of 17 kinds of enquiry only 6 came in
 * right. Nothing is guessed silently: a quantity that is not clearly pieces, or does not fit the
 * line's own rate and amount, is marked, and the quantities are added up against the file's total.
 */

type Role =
  | "serial" // Sl No.
  | "code" // Item code, part no.
  | "item" // Description, Particulars ...
  | "kind" // Type (ELBOW, TEE)
  | "size"
  | "od"
  | "wall" // Thickness
  | "sch" // Schedule, Class
  | "qty"
  | "otherqty" // a quantity in kg, tons or metres, or a stock / balance / dispatched one
  | "unit"
  | "weight" // of one piece
  | "rate"
  | "amount"
  | "note" // Note, Length, Remarks
  | "extra" // Material grade, standard, make: the customer's note
  | "variant" // a wall, class or kind as the column's heading: its cells are quantities
  | "sizes" // a size as the column's heading
  | "skip"; // HSN, dates, totals in kg

const clean = (s: string | undefined | null) => (s ?? "").replace(/[\s\u00a0]+/g, " ").trim();
const headText = (s: string) => clean(s).toUpperCase().replace(/[.:*]+$/, "").trim();

/** A size and nothing else: 2", 1 1/2", 11/4", 50 NB, DN50, 1.5 INCH, 114 MM. */
const SIZE_HEAD = /^(?:SIZE\s*)?(?:\d+(?:[\s.-]?\d*\/\d+)?|\d+\.\d+|\d*[½¼¾])\s*(?:"|''|”|″|’’|INCH(?:ES)?|IN|NB|MM)$|^DN\s*-?\s*\d+$/i;
/** A size an item is named by, not a remark's "1.6mm": inches, NB, DN or an OD x wall. */
const ITEM_SIZE = /[\d½¼¾]\s*(?:"|''|”|″|’’|INCH(?:ES)?\b|NB\b)|\bDN\s*-?\s*\d|\d\s*[X×*]\s*\d/i;
/** A text that carries a pipe size: inches, mm, NB, DN or an OD x wall. */
export const HAS_SIZE = /[\d½¼¾]\s*(?:"|''|”|″|’’|INCH(?:ES)?\b|IN\b|MM\b|NB\b)|\bDN\s*-?\s*\d|\d\s*[X×*]\s*\d/i;
/** ... and one that carries a wall: a schedule, a class or mm after an X. */
const HAS_WALL = /\bS(?:CH|L)?\s*[-./]?\s*\d{2,3}S?\b|\bSTD\b|\bXX?S\b|\d\s*[X×*]\s*\d+(?:\.\d+)?\s*(?:MM\b|(?!["\d/.]))|\bCLASS\b|\bMEDIUM\b|\bHEAVY\b/i;
/** The words of what the trade sells: a line with one of them is an item. */
const KIND_WORD = /\b(?:ELB?OWS?|ELBO|ELL|TEES?|REDUCERS?|REDUC|CAPS?|BENDS?|FLANGES?|PIPES?|TUBES?|COUPLINGS?|NIPPLES?|UNIONS?|PLUGS?|SOCKETS?|STUB|CROSS|OLETS?|WELDOLETS?)\b|弯头|三通|管/i;
const PCS_WORDS = "PCS?|PIECES?|PCE|NOS?|NUMBERS?|EA|EACH|SETS?|UNITS?|PAIRS?|支|件|个|只|根|套";
const OTHER_WORDS = "KGS?|KILOS?|M\\.?T\\.?S?|TONS?|TONNES?|MTRS?|METERS?|METRES?|M|RMT|RFT|FT|FEET|FOOT|BUNDLES?|BDLS?|BOX(?:ES)?|BAGS?|LENGTHS?|LTHS?|吨|米|公斤";

/** What a column's heading says it holds (null: nothing the reader knows). */
export function headRole(heading: string): Role | null {
  const h = headText(heading);
  if (!h || h.length > 70) return null;
  if (/^(?:#|S\s*\/\s*N|SN|SNO|(?:S|SR|SL|SI|SER|SERIAL|LINE|LINE ITEM|POS|POSITION)\.?\s*(?:NO|NOS?|NUM|NUMBER|#)?|NO|序号)\.?$/.test(h) && h !== "NOS") return "serial";
  if (SIZE_HEAD.test(h)) return "sizes";
  if (/\bHSN\b|\bSAC\b|\bTARIFF\b/.test(h)) return "skip";
  const qty = /\bQ(?:UAN)?TI?T?Y\b|\bQTTY\b|\bQNTY\b|\bQUANTIT(?:Y|IES)\b|\bQUAN\b|\bNO\.?\s*OF\s*(?:PCS|PIECES|NOS)\b|数量|件数|支数/.test(h);
  const perPiece = /\/\s*(?:PCS?|NOS?|PIECE|KGS?|MT|TON|M|MTR|EA)\b|\bPER\s+(?:PCS?|PIECE|KG|MT|TON|NOS?)\b/.test(h);
  if (qty || (!perPiece && /^(?:(?:TOTAL|ORDER(?:ED)?|REQ(?:UIRE)?D|NEED(?:ED)?)\.?\s*)?(?:PCS|PIECES|NOS|NUMBERS)\.?(?:\s*(?:REQ(?:UIRE)?D|ORDERED|NEEDED|OFF))?$|^NOS?\.?\s*OFF$|^(?:NANG|NUNG|NAG)$|નંગ|नग|मात्रा|\(\s*(?:PCS|NOS|PIECES)\.?\s*\)|^(?:TOTAL|ORDER|REQ(?:UIRED|D)?)\.?\s*(?:PCS|NOS|PIECES)$|\bREQUIREMENT\b|^REQ(?:UIRED|D)?$/.test(h))) {
    if (/\bKGS?\b|\bM\.?T\.?S?\b|\bTONS?\b|\bMTRS?\b|\bMETERS?\b|\bWEIGHT\b|\bWT\b|吨|公斤/.test(h) && !/\bPCS|\bNOS/.test(h)) return "otherqty";
    return /\bBAL(?:ANCE)?\b|\bSTOCK\b|\bAVAIL|\bOFFER|\bDISPATCH|\bRECEIVED\b|\bPENDING\b|\bPREV|\bBUNDLE|\bBOX(?:ES)?\b|\bPER\s+(?:BAG|CARTON|CTN|PALLET|PACK|SET)\b/.test(h) ? "otherqty" : "qty";
  }
  if (/\bAMOUNT\b|\bAMT\b|\bVALUE\b|\bTOTAL\s*(?:RS|INR|PRICE|COST|RMB|USD)\b|金额|总价/.test(h)) return "amount";
  if (/\bRATE\b|\bPRICE\b|\bCOST\b|\bRMB\b|\bCNY\b|\bINR\b|\bUSD\b|[₹¥￥$]|单价|\bRS\b/.test(h)) return "rate";
  if (/\bACTUAL\b/.test(h)) return "skip";
  if (/^O\.?\s?D\.?\s*[X×*]\s*(?:W\.?\s?)?T(?:HK)?\b/.test(h)) return "size";
  // "OD | T | QTY": the wall, as the standards write it ("S": see readBlock, it is a serial number too).
  if (/^[ST]\.?\s*(?:\(?MM\)?)?$/.test(h)) return "wall";
  if (/\bO\.?\s?D\.?\b|\bOUT(?:SIDE|ER)\s*DIA/.test(h)) return /\bTH(?:IC)?K|\bWALL\b|\bX\b/.test(h) ? "size" : "od";
  if (/\bTHICK(?:NESS)?\b|\bTHK\b|\bWALL\b|\bGAUGE\b|壁厚/.test(h)) return /\bSIZE\b|\bDIA\b/.test(h) ? "size" : "wall";
  // "WT (MM)", "W.T. IN MM": the wall thickness, whatever WT means elsewhere.
  if (/\bW\.?\s?T\b/.test(h) && /\bMM\b/.test(h) && !/\bKGS?\b/.test(h)) return "wall";
  if (/\bW(?:EIGH)?T\b|\bKGS?\b|\bTONS?\b|\bM\.?T\b|重量|单重/.test(h)) return /\bTOTAL\b|\bGROSS\b|\bNET\b/.test(h) || !/\bW(?:EIGH)?T\b|单重/.test(h) ? "skip" : "weight";
  if (/\bDATE\b|\bDUE\b|\bDELIVERY\b|\bDISC(?:OUNT)?\b|\bTAX\b|\bGST\b|\bTOTAL\b/.test(h)) return "skip";
  if (/^(?:UNITS?|U\.?\s?O\.?\s?M\.?|PER|U\s*\/\s*M|单位)$/.test(h)) return "unit";
  const named = /\bDESCRIPTIONS?\b|\bDESC\b|\bPARTICULARS?\b|\bGOODS\b|\bITEMS?\b|\bPRODUCTS?\b|品名|名称|产品|货物/.test(h);
  // "ITEMS NO." is the supplier's own number (K2, H5), never part of the name.
  if (/\bCODE\b|\bPART\s*NO|\bSKU\b|\bDRG\b|\b(?:ITEMS?|PRODUCTS?|MATERIALS?)\s*(?:NOS?\b|#|NUMBER)/.test(h)) return "code";
  if (named) return "item";
  // The wall, the class or the kind as the heading: its cells are how many of that.
  if (h.length <= 45 && !/\bSIZE\b/.test(h) && (sectionOf(h) || /\bLIGHT\b/.test(h))) return "variant";
  if (/\bSIZES?\b|\bDIA(?:METER)?\b|\bNPS\b|\bN\.?B\.?\b|\bD\.?N\.?\b|^INCH(?:ES)?$|规格|尺寸/.test(h)) return "size";
  if (/\bSCH(?:EDULE)?\b|\bCLASS\b|\bRATING\b/.test(h)) return "sch";
  if (/^(?:TYPE|KIND|CATEGORY|FITTINGS?(?:\s*TYPE)?|TYPE\s*OF\s*FITTINGS?|NAME)$/.test(h)) return "kind";
  if (/^(?:MATERIALS?|FITTINGS?)(?:\s*(?:NAME|DETAILS?))?$/.test(h)) return "item";
  if (/\bNOTES?\b|\bREMARKS?\b|\bCOMMENTS?\b|\bLENGTH\b|备注|长度/.test(h)) return "note";
  if (/\bGRADE\b|\bSPEC(?:IFICATION)?S?\b|\bSTANDARD\b|\bMAKE\b|\bBRAND\b|\bFINISH\b|\bMATERIAL\b|\bENDS?\b|材质/.test(h)) return "extra";
  return null;
}

/** A quantity as read: `other` = its unit is not pieces (kg, metres), `why` = what to look at. */
type Qty = { n: number | null; other?: string; unclear?: boolean; why?: string };

/** A quantity cell: "3,000 Nos", "4000 PCS", "1,50,000", "500.000 EA". */
export function readQty(cell: string): Qty {
  const s = clean(cell).replace(/^(?:QTY|QUANTITY)\.?\s*[:=-]?\s*/i, "");
  if (!s || /^(?:-+|–|—|NIL|NA|N\/A|N\.A\.?|X)$/i.test(s)) return { n: null };
  const m = s.match(new RegExp(`^(?:APPROX\\.?\\s*)?(\\d[\\d,]*(?:\\.\\d+)?|\\d{1,3}(?: \\d{3})+)\\s*(?:(${PCS_WORDS})|(${OTHER_WORDS}))?\\.?\\s*(?:\\/-|ONLY)?\\s*(\\(.*\\))?$`, "i"));
  if (!m) {
    // Two figures, or words around one: not to be taken as sure.
    const n = readNumber(s);
    if (n != null) return { n };
    // "500 (approx)", "3000 PCS + 200": the figure it starts with or the one with PCS; never one inside words ("SCH 40").
    const first = s.match(new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s*(?:${PCS_WORDS})\\b`, "i")) ?? s.match(/^(\d[\d,]*(?:\.\d+)?)(?!\s*["”″'’\/]|\s*MM\b|\s*X\s*\d)/i);
    const v = first ? Number(first[1].replace(/,/g, "")) : NaN;
    return { n: Number.isFinite(v) && v > 0 ? v : null, unclear: true };
  }
  const v = Number(m[1].replace(/[, ]/g, ""));
  if (!Number.isFinite(v) || v <= 0) return { n: null };
  if (m[3]) return { n: v, other: m[3].toUpperCase() };
  return { n: v, ...(Number.isInteger(v) ? {} : { unclear: true }) };
}

/** A figure in any column (a rate, an amount, a weight), or null. */
function figure(cell: string): number | null {
  const s = clean(cell).replace(/^(?:RS\.?|INR|RMB|CNY|USD|[₹¥￥$])\s*/i, "").replace(/\s*(?:\/-|KGS?)$/i, "");
  const m = s.match(/^\d[\d,]*(?:\.\d+)?$/);
  return m ? Number(s.replace(/,/g, "")) : null;
}

const DITTO = /^(?:-?\s*DO\s*-?|DITTO|"|''|〃|,,|--?"--?)$/i;
const TOTAL_ROW = /^(?:GRAND\s*|SUB\s*-?\s*|NET\s*)?TOTALS?\b|\bTOTAL\s*(?:QTY|QUANTITY|PCS|NOS|AMOUNT|VALUE)?\s*:?$|^AMOUNT\s*(?:IN\s*WORDS|CHARGEABLE)|^RUPEES\b|合计|总计/i;
/** Money lines under an order's items; a page's carried-over total. */
const MONEY_ROW = /\b(?:[CSIU]?GST|TAX(?:ABLE)?|FREIGHT|ROUND(?:ED)?\s*-?\s*OFF|DISCOUNT|PACKING|FORWARDING|INSURANCE|TCS|CESS|TRANSPORT|CARRIED|BROUGHT|C\/F|B\/F|C\/O|CONTINUED)\b/i;

/** How the bare numbers of a SIZE column are meant: inches (2, 1.5, 1 1/2), nominal bore (50, 80, 100) or an OD in mm. */
const NB_SIZES = new Set([15, 20, 25, 32, 40, 50, 65, 80, 90, 100, 125, 150, 200, 250, 300, 350, 400, 450, 500, 550, 600]);
/** "48X2.5" under SIZE is an outside diameter and its wall, not two sizes ("2X1"). */
const isOdWall = (v: string) => {
  const m = v.match(/^(\d+(?:\.\d+)?)\s*[X×*]\s*(\d+(?:\.\d+)?)$/i);
  return Boolean(m && Number(m[1]) >= 20 && Number(m[2]) <= Number(m[1]) * 0.2);
};
function sizeUnit(heading: string, all: string[]): string {
  const values = all.filter((v) => !isOdWall(v));
  const h = headText(heading);
  if (/INCH|\bNPS\b|"|”|\(\s*IN\s*\)/.test(h)) return '"';
  if (/\bN\.?B\.?\b|\bD\.?N\.?\b/.test(h)) return " NB";
  if (/\bMM\b/.test(h)) return " MM";
  const figures = values.flatMap((v) => (/^[\d½¼¾][\d\s./½¼¾-]*(?:[X×*][\d\s./½¼¾-]+)?$/i.test(v) ? v.split(/[X×*]/i) : [])).map((v) => clean(v));
  if (!figures.length) return "";
  const n = figures.map((f) => (/[\/½¼¾]/.test(f) ? 0.5 : Number(f)));
  if (n.every((x) => x > 0 && x <= 48) && (n.some((x) => x < 15) || figures.some((f) => /[\/.½¼¾]/.test(f)))) return '"';
  return n.every((x) => NB_SIZES.has(x)) ? " NB" : " MM";
}
/** A size cell as a line writes it: 2 under SIZE (INCH) is 2", "2 X 1" is 2" X 1". */
const withUnit = (value: string, unit: string) =>
  !unit || isOdWall(value) || !/^[\d½¼¾][\d\s./½¼¾-]*(?:\s*[X×*]\s*[\d½¼¾][\d\s./½¼¾-]*)?$/i.test(value)
    ? value
    : value
        .split(/\s*[X×*]\s*/i)
        .map((v) => `${clean(v)}${unit}`)
        .join(" X ");

/** A SCHEDULE / CLASS cell: 40 -> SCH40, B or MEDIUM -> a class of the line, 3.5 -> a wall in mm. */
function schCell(value: string, heading: string): { wall?: string; section?: string; note?: string } {
  const v = clean(value).toUpperCase();
  if (!v || /^[-–—]+$/.test(v)) return {};
  if (/^(?:CLASS\s*)?[A-D](?:\s*-?\s*CLASS)?$/.test(v)) return { section: `${v.replace(/CLASS|[\s-]/g, "")} CLASS` };
  if (/^(?:MEDIUM|HEAVY)$/.test(v)) return { section: v };
  if (/^\d{2,4}S?$/.test(v)) return /CLASS|RATING/.test(headText(heading)) && /^(?:150|300|400|600|900|1500|2500)$/.test(v) ? { wall: `CL${v}` } : { wall: `SCH${v}` };
  if (/^S(?:CH|L)?\s*[-./]?\s*\d{2,3}S?$/.test(v)) return { wall: `SCH${v.replace(/\D*(\d+S?)$/, "$1")}` };
  if (/^(?:SCH\s*[-./]?\s*)?(?:STD|XXS|XS)$/.test(v)) return { wall: v.replace(/SCH\s*[-./]?\s*/, "") };
  if (/^\d+(?:\.\d+)?\s*(?:MM)?$/.test(v)) return { wall: `X ${v.replace(/\s*MM$/, "")}MM` };
  return HAS_WALL.test(v) ? { wall: v } : { note: clean(value) };
}

type Heads = { text: string; role: Role | null }[];
/** The last table read, for a page that goes on with it: its headings, where its columns stand, whether its total was reached. */
type Table = { heads: Heads; cols: { x0: number; x1: number }[] | null; ended: boolean };

/** The heading line (or two) at row r: an item, size or OD heading next to a quantity, a wall, a price or a note one. */
function headingAt(rows: Cell[][], r: number): { heads: Heads; next: number } | null {
  const read = (row: Cell[]): Heads => row.map((c) => ({ text: clean(c.t), role: headRole(c.t) }));
  const top = rows[r];
  const heads = read(top);
  if (!isHeading(top, heads)) {
    // A first heading line that only says part of it ("QUANTITY" over "NOS | KGS", nothing over the item): with the next one.
    return null;
  }
  // A second heading line: NOS | KGS under QUANTITY, SIZE | DESCRIPTION under ITEM.
  const sub = rows[r + 1];
  if (sub && sub.length === top.length) {
    const own = sub.filter((c, k) => clean(c.t) && c.id !== top[k].id && clean(c.t) !== clean(top[k].t));
    // A wall or a size under a heading merged over several columns (ELBOW over SCH40 | SCH80) is a heading too.
    const under = (c: Cell) => {
      const k = sub.indexOf(c);
      return (top[k].id === top[k - 1]?.id || top[k].id === top[k + 1]?.id) && ["variant", "sizes"].includes(headRole(c.t) ?? "");
    };
    const words = own.length > 0 && own.every((c) => (!/\d/.test(c.t) || under(c)) && clean(c.t).length <= 30);
    const known = own.filter((c) => headRole(c.t) != null || /^\(?(?:MM|INCH|IN|KGS?|MT|NOS|PCS|M|RS\.?|INR)\.?\)?$/i.test(clean(c.t)));
    const spans = top.some((c, k) => k > 0 && c.id === top[k - 1].id) || sub.some((c, k) => c.id === top[k].id) || top.some((c, k) => k > 0 && clean(c.t) && clean(c.t) === clean(top[k - 1].t));
    if (words && known.length >= Math.ceil(own.length / 2) && (spans || known.length === own.length) && !own.some((c) => KIND_WORD.test(c.t) && headRole(c.t) !== "variant")) {
      const both = top.map((c, k) => {
        const [a, b] = [clean(c.t), clean(sub[k].t)];
        return sub[k].id === c.id || a === b ? a : [a, b].filter(Boolean).join(" ");
      });
      return { heads: both.map((t) => ({ text: t, role: headRole(t) })), next: r + 2 };
    }
  }
  return { heads, next: r + 1 };
}

function isHeading(row: Cell[], heads: Heads): boolean {
  const cells = row.filter((c, k) => clean(c.t) && (k === 0 || c.id !== row[k - 1].id));
  if (cells.length < 2) return false;
  const roles = heads.map((h) => h.role);
  const has = (...r: Role[]) => roles.some((x) => x != null && r.includes(x));
  const count = (r: Role) => row.filter((c, k) => roles[k] === r && (k === 0 || c.id !== row[k - 1].id)).length;
  // Figures are data ("12", "2" SCH40 | 500"), but for sizes and walls as headings.
  if (row.some((c, k) => /^\W*\d/.test(clean(c.t)) && roles[k] !== "sizes" && roles[k] !== "variant" && !/^\d+\s*(?:"|MM|NB)?\s*(?:SIZE|DIA)/i.test(c.t))) return false;
  if (count("sizes") >= 2) return !has("qty") && count("sizes") + 1 >= cells.length - 2;
  if (!has("item", "size", "od", "kind")) return false;
  return has("qty", "otherqty", "rate", "amount", "weight", "note", "variant") || (has("wall", "sch") && has("size", "od")) || (has("unit", "serial") && has("item", "size"));
}

/** The columns of each table standing side by side: a new item (or size) column with a quantity (or price) of its own starts the next. */
function sideBySide(heads: Heads): number[][] {
  const itemish = (r: Role | null) => r === "item" || r === "size" || r === "od" || r === "kind";
  const valued = (r: Role | null): Role | null => (r === "qty" || r === "rate" || r === "variant" ? r : null);
  const blocks: number[][] = [];
  let cur: number[] = [];
  heads.forEach((h, k) => {
    const values = new Set(cur.map((c) => valued(heads[c].role)).filter(Boolean));
    const starts = itemish(h.role) || (h.role === "serial" && itemish(heads[k + 1]?.role ?? null));
    if (starts && cur.some((c) => itemish(heads[c].role)) && values.size && heads.slice(k + 1).some((o) => valued(o.role) && values.has(valued(o.role)))) {
      blocks.push(cur);
      cur = [];
    }
    cur.push(k);
  });
  blocks.push(cur);
  return blocks;
}

/** The columns that are only the right half of a merged one in every row (the lines of a box above the table cut it). */
function withoutDoubles(rows: Cell[][]): number[] {
  const n = Math.max(0, ...rows.map((r) => r.length));
  return Array.from({ length: n }, (_, k) => k).filter((k) => k === 0 || rows.some((r) => r[k]?.id !== r[k - 1]?.id));
}

export type TableRead = {
  candidates: ImportCandidate[];
  /** Tables with a heading the reader knows. */
  tables: number;
  /** What the file's own total row says the pieces add up to, against what was read. */
  sum?: { file: number; read: number };
  /** Rows with a quantity that gave no line, lines whose quantity had to be marked. */
  doubts: number;
  /** Every line comes from a table whose columns are known, or says its size and its pieces itself. */
  sure: boolean;
  /** Rows that name a size and a figure but gave no line: never left out without a word. */
  missed: string[];
};

/** A container's line ("箱号：... CONTAINER TYPE：1X 20FT CONT."), an address or a bank line: never an item, whatever figures it has. */
const NO_ITEM = /箱号|铅封|\bCONTAINERS?\b|\bSEAL\b|\b\d+\s*[X×*]\s*(?:20|40|45)\s*(?:FT|FEET|'|HQ|HC|GP)|\b(?:TEL|PHONE|MOB(?:ILE)?|E-?MAIL|PAN|GST(?:IN)?|IEC|IFSC|BANK|A\/C|B\/L)\b|@/i;
/** The figures of a line that are no size, wall, standard, angle or row number. */
function figuresLeft(text: string): number[] {
  const rest = text
    .replace(/[\d½¼¾][\d\s./½¼¾-]*(?:"|''|”|″|’’|INCH(?:ES)?\b|IN\b|NB\b|MM\b|°)/gi, " ")
    .replace(/\bS(?:CH|L)?\s*[-./]?\s*\d{2,3}S?\b|\d+(?:\.\d+)?\s*[X×*]\s*\d+(?:\.\d+)?|\d+\s*X\s*(?=SCH|STD|XX?S)|\bDN\s*-?\s*\d+|\b(?:A|SA|B|IS|DIN|EN)\s*[:-]?\s*\d+(?:\.\d+)?|\b(?:45|90|180)\b|\b[1-9](?:\.5)?\s*D\b/gi, " ")
    .replace(/^\s*\d{1,3}\s*[.)]?\s/, " ");
  return (rest.match(/(?<![\w.])\d[\d,]*(?![\w])/g) ?? []).map((n) => Number(n.replace(/,/g, "")));
}
/** A row that looks like an item with its pieces: a size with a wall or a kind, and a figure of its own besides them. */
const looksAsked = (text: string) => ITEM_SIZE.test(text) && (HAS_WALL.test(text) || KIND_WORD.test(text)) && text.length <= 160 && !NO_ITEM.test(text) && figuresLeft(text).length > 0;
/** A size in inches or NB, or the two of a reducer ("3\" X 2\""): one item has one of these. */
const SIZE_GROUP = /[\d½¼¾][\d\s./½¼¾-]*(?:"|''|”|″|’’|INCH(?:ES)?\b|IN\b|NB\b)(?:\s*[X×*]\s*[\d½¼¾][\d\s./½¼¾-]*(?:"|''|”|″|’’|INCH(?:ES)?\b|IN\b|NB\b))*/gi;
/**
 * Nothing in a line of text can be taken in two ways: one item, and its pieces said with a word
 * ("500 Nos") or the only figure left ("114XSCH40 - 500"). A line that is no item is clear too.
 */
function clearLine(text: string, c: ImportCandidate, surely: boolean): boolean {
  const sized = HAS_SIZE.test(text) || /\d\s*X\s*(?:SCH|STD|XX?S)/i.test(text);
  if (!sized && !KIND_WORD.test(text)) return true;
  if ((text.match(SIZE_GROUP) ?? []).length > 1) return false;
  const left = figuresLeft(text);
  return surely || (c.qty == null ? left.length === 0 : sized && left.length === 1 && left[0] === c.qty);
}
const OUTSIDE = "This line is not in the file's table: check the item and its quantity.";

/** A line of text that is surely an item: a size with a wall or a kind of fitting, and its pieces. */
const SURE_LINE = new RegExp(`\\d[\\d,]*\\s*(?:${PCS_WORDS})\\b`, "i");

/** Reads the tables of a document (its sheets, or its pages in order) into item lines. */
export function readZones(zones: Zone[]): TableRead {
  const candidates: ImportCandidate[] = [];
  let tables = 0;
  let doubts = 0;
  let kept: Table | null = null;
  /** Each block's own total rows, and the pieces read in it. */
  const blocks: { totals: number[]; read: number }[] = [];
  /** Lines of text outside the tables, and rows that look like an item but gave no line: each with its place among the lines. */
  const loose: { c: ImportCandidate; at: number; clear: boolean }[] = [];
  const missed: { text: string; at: number }[] = [];
  const miss = (text: string, at = candidates.length) => missed.push({ text, at });
  let guessedQty = false;
  const wholeRow = (row: Cell[]) => clean(row.filter((x, k) => k === 0 || x.id !== row[k - 1].id).map((x) => x.t).join(" "));
  /** A title right above a table ("MS ELBOW B CLASS" over SIZE | QTY) heads its lines. */
  let title: string[] = [];

  for (const zone of zones) {
    if (!zone.cols) {
      // Plain text: a letter's lines, or the words around a table.
      for (const row of zone.rows) {
        const t = clean(row.map((c) => c.t).join(" "));
        const c = parseLine(t);
        const surely = HAS_SIZE.test(t) && (HAS_WALL.test(t) || KIND_WORD.test(t)) && SURE_LINE.test(t);
        if (c) loose.push({ c: { ...c, ...(surely ? {} : { weak: true }) }, at: candidates.length, clear: clearLine(t, c, surely) });
        if (!surely && looksAsked(t)) miss(t);
        if (t && !HAS_SIZE.test(t) && sectionOf(t)) title = [t];
        else if (t) title = [];
      }
      continue;
    }
    let r = 0;
    let first = true;
    while (r < zone.rows.length) {
      const found = nextHeading(zone.rows, r);
      // Rows before a heading, on a page after a table: the same table going on.
      const map = first && kept && !kept.ended && (found?.at ?? zone.rows.length) > r ? sameColumns(kept, zone) : null;
      if (map) read({ rows: zone.rows.slice(r, found?.at ?? undefined), heads: map, title, goesOn: true });
      else if (first && !found) {
        // A table without headings the reader knows: its columns from what is in them, else line by line.
        // After a table with headings it is mostly remarks and sums (the right half of a wide sheet): only its rows that name an item count.
        const rows = kept ? zone.rows.filter((row) => looksAsked(wholeRow(row)) || row.some((c) => TOTAL_ROW.test(clean(c.t)))) : zone.rows;
        const guessed = headsFromCells(rows);
        if (guessed) {
          guessedQty ||= guessed.some((h) => h.text === "QTY?");
          read({ rows, heads: guessed, title });
        } else for (const row of zone.rows) {
          const t = wholeRow(row);
          const c = parseLine(t);
          if (c) loose.push({ c: { ...c, weak: true }, at: candidates.length, clear: clearLine(t, c, false) });
          if (looksAsked(t)) miss(t);
        }
      } else if (first && found) for (const row of zone.rows.slice(r, found.at)) if (looksAsked(wholeRow(row))) miss(wholeRow(row));
      first = false;
      if (!found) break;
      const above = zone.rows.slice(Math.max(0, found.at - 1), found.at);
      const next = nextHeading(zone.rows, found.next);
      const end = next ? next.at : zone.rows.length;
      kept = { heads: found.heads, cols: zone.cols, ended: false };
      read({ rows: zone.rows.slice(found.next, end), heads: found.heads, title, above: above[0], headRow: zone.rows[found.at] });
      r = end;
      title = [];
    }
    title = [];
  }

  const inTables = candidates.length;
  const sure = !guessedQty && (inTables > 0 || (loose.length > 0 && loose.every((l) => l.clear)));
  // Lines of text count when the document has no table (then every one is offered, so none is missed), or when
  // one is surely an item ("also 2" SCH 40 ELBOW - 50 NOS"). A row that only looks like one comes in marked.
  const left = inTables ? [...new Map(missed.map((m) => [m.text, m])).values()] : [];
  const more = [
    ...loose.filter(({ c }) => !inTables || !c.weak),
    ...left.map(({ text, at }) => ({ c: { ...(parseLine(text) ?? { text, name: text, qty: null }), qtyConf: 50, qtyWhy: OUTSIDE }, at })),
  ];
  const lines = [...candidates, null].flatMap((c, k) => [...more.filter((m) => m.at === k).map((m) => m.c), ...(c ? [c] : [])]).map(({ weak, ...c }) => (void weak, c));
  const sum = checkSum(blocks, lines.reduce((n, c) => n + (c.qty ?? 0), 0));
  return { candidates: lines, tables, doubts, sure, missed: left.map((m) => m.text), ...(sum ? { sum } : {}) };

  /** One table's rows, block by block. */
  function read(t: { rows: Cell[][]; heads: Heads; title: string[]; above?: Cell[]; headRow?: Cell[]; goesOn?: boolean }) {
    tables++;
    const keep = withoutDoubles(t.headRow ? [t.headRow, ...t.rows] : t.rows);
    const heads = keep.map((k) => t.heads[k] ?? { text: "", role: null });
    const rows = t.rows.map((r) => keep.map((k) => r[k] ?? { t: "", id: `none.${k}` }));
    const above = t.above ? keep.map((k) => t.above![k] ?? { t: "", id: "" }) : null;
    const seen = new Set<number>();
    /** Where this table starts among the lines, and where each of its rows' lines end. */
    const start = candidates.length;
    const ends: number[] = [];
    for (const cols of sideBySide(heads)) {
      const got = readBlock(cols.map((k) => heads[k]), rows.map((r) => cols.map((k) => r[k])));
      got.seen.forEach((r) => seen.add(r));
      guessedQty ||= got.guessed;
      // The title over the block: the one cell above its columns, else the text line above the table.
      const over = above ? [...new Set(cols.map((k) => clean(above[k].t)).filter(Boolean))] : [];
      const head = [...(over.length === 1 ? over : []), ...t.title].find((s) => !HAS_SIZE.test(s) && sectionOf(s));
      // Each table starts under no heading of the table before it (a page that goes on stays under it).
      if (got.lines.length) candidates.push(...(head || !t.goesOn ? [{ text: head ?? "", name: head ?? "", qty: null, tableRow: true, heading: true }] : []), ...got.lines);
      got.rowOf.forEach((r, i) => (ends[r] = candidates.length - got.lines.length + i + 1));
      if (kept && got.ended) kept.ended = true;
      doubts += got.doubts;
      const read = got.lines.reduce((n, l) => n + (l.qty ?? 0), 0);
      // The total of a table that went on over the page is under its last part.
      const last = blocks[blocks.length - 1];
      if (t.goesOn && last && !last.totals.length) {
        last.read += read;
        last.totals.push(...got.totals);
      } else blocks.push({ totals: got.totals, read });
    }
    t.rows.forEach((row, r) => {
      if (!seen.has(r) && looksAsked(wholeRow(row))) miss(wholeRow(row), Math.max(start, ...ends.slice(0, r).filter((x) => x != null)));
    });
  }
}

/**
 * The file's total rows against the pieces read: a grand total against all of them, else each
 * block's total against its own lines (the first that doesn't agree is given).
 */
function checkSum(blocks: { totals: number[]; read: number }[], pieces: number): TableRead["sum"] {
  const all = blocks.flatMap((b) => b.totals);
  if (!all.length) return undefined;
  if (all.some((t) => t === pieces)) return { file: pieces, read: pieces };
  const own = blocks.filter((b) => b.totals.length);
  const wrong = own.find((b) => !b.totals.includes(b.read));
  if (!wrong) return { file: own.reduce((n, b) => n + b.read, 0), read: own.reduce((n, b) => n + b.read, 0) };
  return { file: wrong.totals.reduce((a, b) => (Math.abs(b - wrong.read) < Math.abs(a - wrong.read) ? b : a)), read: wrong.read };
}

function nextHeading(rows: Cell[][], from: number): { at: number; next: number; heads: Heads } | null {
  for (let r = from; r < rows.length; r++) {
    const h = headingAt(rows, r);
    if (h) return { at: r, ...h };
  }
  return null;
}

/** The headings of the table before for a page without its own, column by column where they stand on the page. */
function sameColumns(kept: Table, zone: Zone): Heads | null {
  if (!kept.cols || !zone.cols) return zone.rows[0]?.length === kept.heads.length ? kept.heads : null;
  const mid = (c: { x0: number; x1: number }) => (c.x0 + c.x1) / 2;
  // The same table stands at the same place on the page: most of its columns start or end where the ones before did.
  const edges = kept.cols.flatMap((c) => [c.x0, c.x1]);
  const near = (x: number) => edges.some((e) => Math.abs(e - x) <= 5);
  if (zone.cols.filter((c) => near(c.x0) || near(c.x1)).length < 0.7 * zone.cols.length) return null;
  const map = zone.cols.map((c) => kept.cols!.findIndex((k) => mid(c) >= k.x0 - 2 && mid(c) <= k.x1 + 2));
  if (new Set(map.filter((m) => m >= 0)).size < 2) return null;
  return map.map((m) => (m >= 0 ? kept.heads[m] : { text: "", role: null }));
}

/** The columns of a table printed without headings, from what is in them: the sizes, the running numbers, the pieces. */
function headsFromCells(rows: Cell[][]): Heads | null {
  const n = Math.max(0, ...rows.map((r) => r.length));
  if (n < 2) return null;
  const col = Array.from({ length: n }, (_, k) => rows.map((r) => (r[k] && (k === 0 || r[k].id !== r[k - 1]?.id) ? clean(r[k].t) : "")));
  const share = (k: number, test: (s: string) => boolean) => {
    const filled = col[k].filter(Boolean);
    return filled.length >= 2 ? filled.filter(test).length / filled.length : 0;
  };
  const itemAt = col.findIndex((_, k) => share(k, (s) => HAS_SIZE.test(s) && /[A-Z"]/i.test(s)) >= 0.6);
  if (itemAt < 0) return null;
  const whole = (s: string) => /^\d[\d,]*$/.test(s);
  const running = (k: number) => {
    const f = col[k].filter(whole).map(Number);
    return f.length >= 2 && f.every((x, i) => i === 0 || x === f[i - 1] + 1) && f[0] <= 1;
  };
  const pcs = new RegExp(`^\\d[\\d,]*(?:\\.0+)?\\s*(?:${PCS_WORDS})\\.?$`, "i");
  const figures = col.map((_, k) => k).filter((k) => k !== itemAt && !running(k) && share(k, (s) => figure(s) != null || pcs.test(s)) >= 0.7);
  const byWord = figures.find((k) => share(k, (s) => pcs.test(s)) >= 0.6);
  let qtyAt = byWord ?? (figures.length === 1 ? figures[0] : -1);
  let doubt = false;
  if (qtyAt < 0 && figures.length > 1) {
    // Pieces x rate = amount says which is which.
    for (const a of figures)
      for (const b of figures)
        for (const c of figures) {
          if (qtyAt >= 0 || a === b || c === a || c === b || share(a, whole) < 0.9) continue;
          const checked = rows.map((_, i) => [figure(col[a][i]), figure(col[b][i]), figure(col[c][i])]).filter((x): x is number[] => x.every((y) => y != null));
          if (checked.length >= 2 && checked.every(([q, p, t]) => Math.abs(q * p - t) <= Math.max(1, 0.005 * t))) qtyAt = a;
        }
    if (qtyAt < 0) {
      const wholes = figures.filter((k) => share(k, whole) >= 0.9);
      qtyAt = wholes.length ? wholes[0] : -1;
      doubt = wholes.length !== 1;
    }
  }
  if (qtyAt < 0) return null;
  return col.map((_, k): Heads[number] => (k === itemAt ? { text: "ITEM", role: "item" } : k === qtyAt ? { text: doubt ? "QTY?" : "QTY", role: "qty" } : running(k) ? { text: "NO", role: "serial" } : { text: "", role: null }));
}

/** One table's rows as item lines, in order, with the headings standing between them. */
function readBlock(heads: Heads, rows: Cell[][]): { lines: ImportCandidate[]; rowOf: number[]; totals: number[]; doubts: number; ended: boolean; seen: Set<number>; guessed: boolean } {
  const all = (role: Role) => heads.flatMap((h, k) => (h.role === role ? [k] : []));
  const cell = (row: Cell[], k: number) => clean(row[k]?.t);
  const column = (k: number) => rows.map((r) => cell(r, k)).filter(Boolean);
  const serialLike = (k: number) => {
    const f = column(k);
    return f.length > 0 && f.every((s) => /^\d{1,4}[.)]?$/.test(s) || TOTAL_ROW.test(s));
  };

  let itemCols = all("item");
  // "Item | Qty | Unit | Description": the first is the line's number.
  if (itemCols.length > 1) itemCols = itemCols.filter((k) => !serialLike(k) || itemCols.every(serialLike));
  const kindCols = all("kind");
  const odCols = all("od");
  const wallCols = all("wall");
  heads.forEach((h, k) => {
    if (h.role === "serial" && headText(h.text) === "S" && column(k).some((s) => /^\d{1,2}\.\d+/.test(s))) wallCols.push(k);
  });
  let sizeCols = all("size");
  const schCols = all("sch");
  // "OD | WT" with no unit: the wall, when its figures are thin next to the diameters (WT next to inches is a weight).
  const wt = odCols.length && !wallCols.length && !schCols.length ? heads.findIndex((h) => h.role === "weight" && /^W\.?\s?T$/.test(headText(h.text))) : -1;
  if (wt >= 0) {
    const pairs = rows.map((r) => [figure(cell(r, odCols[0])), figure(cell(r, wt))]).filter((p): p is number[] => p[0] != null && p[1] != null);
    if (pairs.length && pairs.every(([od, w]) => w >= 1 && w <= od * 0.2)) {
      wallCols.push(wt);
      heads = heads.map((h, k) => (k === wt ? { ...h, role: "wall" as const } : h));
    }
  }
  if (!itemCols.length && !sizeCols.length && !odCols.length && !kindCols.length) itemCols = heads[0]?.role == null ? [0] : [];
  // An empty heading right after the item's is the item going on (ITEM merged over 2" | FLANGE 30#).
  const lastHeaded = heads.reduce((m, h, k) => (h.text ? k : m), 0);
  for (const from of [...itemCols, ...(itemCols.length ? [] : sizeCols)]) {
    for (let k = from + 1; k <= from + 3 && k < lastHeaded && heads[k].role == null && !heads[k].text; k++) if (column(k).some((s) => /[A-Z]/i.test(s))) itemCols.push(k);
  }
  // Items without a size next to a column of sizes under no heading (SIZE set in the middle over
  // 2" | Flange 150#): one item in two columns. (The measured wall, "2.4-2.5MM", stands next to items that have theirs.)
  const most = (k: number, test: (s: string) => boolean) => column(k).length >= 2 && column(k).filter(test).length >= 0.6 * column(k).length;
  const words = (k: number) => most(k, (s) => !HAS_SIZE.test(s) && /[A-Z]/i.test(s));
  if (itemCols.length + sizeCols.length > 0 && [...itemCols, ...sizeCols].every(words)) {
    const bare = heads.flatMap((h, k) => (!h.text && !itemCols.includes(k) && most(k, (s) => HAS_SIZE.test(s)) ? [k] : []));
    if (bare.length) {
      itemCols.push(...bare, ...sizeCols);
      sizeCols = [];
    }
  }
  itemCols = [...new Set(itemCols)].sort((a, b) => a - b);
  // Walls or classes under a heading the reader doesn't know (SERIES: SCH 40, HEAVY, 3.91 MM), when nothing else gives them.
  if (!schCols.length && !wallCols.length && !itemCols.some((k) => column(k).some((s) => HAS_WALL.test(s)))) {
    const walls = (s: string) => /^(?:SCH?\s*[-./]?\s*\d{2,3}S?|STD|XX?S|(?:CLASS\s*[-.]?\s*)[A-D]|[A-D]\s*[-.]?\s*CLASS|MEDIUM|HEAVY|\d{1,2}\.\d+\s*MM)$/i.test(s);
    schCols.push(...heads.flatMap((h, k) => (h.role == null && !itemCols.includes(k) && column(k).length > 0 && column(k).every((s) => walls(s) || DITTO.test(s)) ? [k] : [])).slice(0, 1));
  }

  const qtyCols = all("qty");
  // No quantity the reader knows, and one column of whole numbers under another heading: that one, marked.
  const guess = qtyCols.length || all("variant").length || all("sizes").length ? -1 : qtyUnderAnotherName();
  if (guess >= 0) qtyCols.push(guess);
  // "QTY LOT 1 | QTY LOT 2 | TOTAL QTY": the total is what is ordered.
  const totalQty = qtyCols.length > 1 ? qtyCols.find((k) => /\bTOTAL\b/i.test(heads[k].text)) : undefined;
  const otherQty = all("otherqty");
  const variants = qtyCols.length ? [] : all("variant");
  const sizes = qtyCols.length ? [] : all("sizes");
  const rateCol = all("rate")[0];
  const amountCol = all("amount")[0];
  const unitCol = all("unit")[0];
  const weightCol = all("weight")[0];
  const noteCols = [...all("note"), ...all("extra")];
  const unit = new Map(sizeCols.map((k) => [k, sizeUnit(heads[k].text, column(k))]));
  // Under CONCENTRIC | ECCENTRIC a list of prices ("1.30") is not a list of pieces.
  const priced = [...variants, ...sizes].some((k) => column(k).some((s) => /^\D{0,4}\d[\d,]*\.\d*[1-9]\d*\s*$/.test(s)));

  const lines: ImportCandidate[] = [];
  /** The row each line is from. */
  const rowOf: number[] = [];
  /** The pieces of each total row under the lines (a block's total, the file's grand total). */
  const totals: number[] = [];
  let counted = 0;
  let doubts = 0;
  let ended = false;
  const above: string[] = [];
  /** The rows that gave a line, a heading or a total. */
  const seen = new Set<number>();
  for (const [r, row] of rows.entries()) {
    const before = lines.length + totals.length;
    if (r > 0 && before > counted) seen.add(r - 1);
    while (rowOf.length < lines.length) rowOf.push(r - 1);
    counted = before;
    const cells = row.filter((c, k) => clean(c.t) && (k === 0 || c.id !== row[k - 1].id)).map((c) => clean(c.t));
    if (!cells.length) continue;
    const whole = cells.join(" ");
    // A title merged over the row is not a quantity ("MS ELBOW SCH 40" across ITEM | QTY).
    const named0 = [...itemCols, ...sizeCols, ...kindCols];
    const qtyOf = (k: number): Qty => (named0.some((i) => i !== k && row[i].id === row[k].id) ? { n: null } : readQty(cell(row, k)));
    const q = pieces(row, qtyOf);

    const isTotal = cells.some((c) => TOTAL_ROW.test(c)) && !cells.some((c) => HAS_SIZE.test(c) && !TOTAL_ROW.test(c) && KIND_WORD.test(c));
    if (isTotal) {
      const t = q.n ?? (variants.length || sizes.length ? [...variants, ...sizes].reduce((s, k) => s + (qtyOf(k).n ?? 0), 0) || null : null);
      // A sub total is followed by the next block, a grand total by the terms.
      if (t != null && !("other" in q && q.other)) totals.push(t);
      ended = !/\bSUB\b/i.test(whole);
      continue;
    }

    // Ditto marks: the cell above.
    const text = (k: number) => {
      const t = cell(row, k);
      const v = DITTO.test(t) ? (above[k] ?? "") : t;
      if (v) above[k] = v;
      return v;
    };
    const base0 = joinCells([...itemCols, ...kindCols].sort((a, b) => a - b).map(text));
    const sizeCells = sizeCols.map((k) => withUnit(text(k), unit.get(k) ?? ""));
    // SIZE merged over 2" | Flange 150#: one item in two cells, not two sizes.
    const twoSizes = sizeCells.filter(Boolean).every((s) => HAS_SIZE.test(s) || /^[\d./\s½¼¾-]+$/.test(s));
    const size = twoSizes ? sizeCells.filter(Boolean) : [joinCells(sizeCells)].filter(Boolean);
    const od = odCols.map(text).find(Boolean)?.replace(/\s*MM$/i, "") ?? "";
    const wall0 = wallCols.map(text).find(Boolean)?.replace(/\s*MM$/i, "") ?? "";
    // THK with "SCH 40", "STD" or "MEDIUM" in its cells: a schedule or a class, not millimetres.
    const wallNamed = /^[A-Z]|^\d+S$/i.test(wall0);
    const wall = wallNamed ? "" : wall0;
    const sch = [...schCols.map((k) => schCell(text(k), heads[k].text)), ...(wallNamed ? [schCell(wall0, "SCH")] : [])];

    // A heading between the rows: one cell with words ("MS TEE", "MS ELBOW C CLASS" across the table).
    const single = cells.filter((c) => !/^\d{1,3}[.)]?$/.test(c)).length === 1;
    // A title or a remark merged from the item over the figures is no item, whatever sizes it names.
    const across = [...qtyCols, ...variants, ...sizes, ...(rateCol != null ? [rateCol] : [])].some((k) => named0.some((i) => i !== k && row[i].id === row[k].id));
    if (single && q.n == null && (across || !ITEM_SIZE.test(whole)) && ![...variants, ...sizes].some((k) => qtyOf(k).n != null)) {
      if (sectionOf(cells.find((c) => !/^\d{1,3}[.)]?$/.test(c))!) && !ended) lines.push({ text: whole, name: cells.find((c) => !/^\d{1,3}[.)]?$/.test(c))!, qty: null, tableRow: true, heading: true });
      continue;
    }

    const note0 = noteCols.map(text).filter((s) => s && !/^[-–—]+$/.test(s));
    // "2"" with NOTE "Q235 (Flange 150#)": the kind goes to the item.
    const named = base0 || size.length !== 1 ? withKindFromNote(base0, note0.join(", ")) : withKindFromNote(size[0], note0.join(", "));
    if (!base0 && size.length === 1) size[0] = named.item;
    const base = base0 ? named.item : "";
    const hasSize = HAS_SIZE.test(base);
    const wallText = sch.map((s) => s.wall).find(Boolean) ?? "";
    let sizeText = "";
    if (!hasSize) {
      if (od && /^\d/.test(od)) sizeText = wall && /^\d/.test(wall) ? `${od}X${wall}MM` : wallText ? `${od}X${wallText}` : `${od} MM OD`;
      else if (size.length) sizeText = `${size.join(" X ")}${wall && /^\d/.test(wall) && !HAS_WALL.test(size.join(" ")) ? ` X ${wall}MM` : ""}`;
    }
    const ownWall = HAS_WALL.test(`${base} ${sizeText}`);
    const name = [sizeText, !ownWall && wallText && !sizeText.includes(wallText) ? wallText : "", base].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
    if (!name || !/[\dA-Z]/i.test(name)) {
      // Figures under the quantities with nothing beside them: the total, without the word.
      if (q.n != null && lines.length && cells.length <= 4) totals.push(q.n);
      else if (q.n != null) doubts++;
      continue;
    }
    if (MONEY_ROW.test(name) && !HAS_SIZE.test(name)) continue;
    // Under the total only a line that is surely an item goes on (the terms and the bank details do not).
    const itemlike = HAS_SIZE.test(name) || KIND_WORD.test(name) || /\d\s*[X×*]\s*\d/.test(name);
    if (ended && !(itemlike && q.n != null)) continue;
    const asked = q.n != null || [...variants, ...sizes].some((k) => qtyOf(k).n != null) || (rateCol != null && figure(cell(row, rateCol)) != null);
    if (!asked && !HAS_SIZE.test(name) && !all("serial").some((k) => /^\d+[.)]?$/.test(cell(row, k)))) {
      // Words without a size, a quantity or a row number: a heading ("M.S ELBOW & FITTINGS"), or a remark printed in the table.
      if (sectionOf(name) && !ended) lines.push({ text: name, name, qty: null, tableRow: true, heading: true });
      // A container's line, a date or an address standing in the table is not an item either.
      if (!itemlike || sectionOf(name)) continue;
    }

    const weight = weightCol != null ? figure(cell(row, weightCol)) : null;
    const note = [named.note, ...sch.map((s) => s.note ?? "")].filter(Boolean).join(", ");
    const section = sch.map((s) => s.section).find(Boolean);
    const line = (n: string, x: Qty, more: Partial<ImportCandidate> = {}): ImportCandidate => {
      const why = doubtOf(row, x);
      if (why) doubts++;
      return {
        text: [n, note].filter(Boolean).join(" ").slice(0, 200),
        name: n.slice(0, 200),
        note: note || undefined,
        qty: x.n,
        ...(weight != null && weight > 0 ? { weight } : {}),
        ...(section ? { section } : {}),
        ...(why ? { qtyConf: 50, qtyWhy: why } : {}),
        qtyFromColumn: qtyCols.length > 0 || variants.length > 0 || sizes.length > 0,
        tableRow: true,
        ...more,
      };
    };

    if (sizes.length) {
      // The sizes across the top: "ELBOW SCH 40" | 800 | 600 is 1" ELBOW SCH 40 x 800, 11/2" ELBOW SCH 40 x 600.
      for (const k of sizes) {
        const x = qtyOf(k);
        if (x.n != null) lines.push(line(`${heads[k].text.replace(/^SIZE\s*/i, "")} ${name}`, priced ? { n: null } : x));
      }
      continue;
    }
    if (variants.length) {
      let any = false;
      for (const k of variants) {
        const x = qtyOf(k);
        if (x.n == null) continue;
        any = true;
        const known = sectionOf(heads[k].text.toUpperCase());
        lines.push(line(known ? name : `${name} ${heads[k].text}`, priced ? { n: null } : x, known ? { section: heads[k].text } : {}));
      }
      if (!any && itemlike && HAS_SIZE.test(name)) lines.push(line(name, { n: null }));
      continue;
    }
    lines.push(line(name, q));
  }
  if (lines.length + totals.length > counted) seen.add(rows.length - 1);
  while (rowOf.length < lines.length) rowOf.push(rows.length - 1);
  // Lines that say no wall or class next to a column nobody read: it may stand there.
  const unread = heads.some((h, k) => h.role == null && h.text && ![...itemCols, ...qtyCols, ...schCols].includes(k) && column(k).some((s) => /\d|\b(?:CLASS|MEDIUM|HEAVY|STD|XX?S)\b/i.test(s)));
  const bare = unread && lines.some((l) => !l.heading && !l.section && !HAS_WALL.test(l.text));
  return { lines, rowOf, totals, doubts, ended, seen, guessed: guess >= 0 || bare };

  /**
   * The one column that holds whole numbers (or pieces) and is not the lines' numbers, a code or a date; -1: none,
   * or more than one. In a table with prices such a column may be another price (a supplier's): there it must
   * give the amounts with the rates.
   */
  function qtyUnderAnotherName(): number {
    const pcs = new RegExp(`^\\d[\\d,]*(?:\\.0+)?\\s*(?:${PCS_WORDS})?\\.?$`, "i");
    const running = (k: number) => column(k).every((s, i, all) => i === 0 || Number.parseInt(s, 10) === Number.parseInt(all[i - 1], 10) + 1);
    const named = [...itemCols, ...sizeCols, ...kindCols, ...odCols, ...wallCols, ...schCols];
    const [rate, amount] = [all("rate")[0], all("amount")[0]];
    const money = (k: number | undefined) => k != null && column(k).some((s) => figure(s) != null);
    const pays = (k: number) => {
      const checked = rows.map((r) => [readQty(cell(r, k)).n, rate != null ? figure(cell(r, rate)) : null, amount != null ? figure(cell(r, amount)) : null]).filter((x): x is number[] => x.every((v) => v != null));
      return checked.length >= 2 && checked.every(([q, p, t]) => Math.abs(q * p - t) <= Math.max(1, 0.006 * t));
    };
    const found = heads.flatMap((h, k) => {
      if (h.role != null || named.includes(k) || running(k) || /\b(?:CODE|NOS?|NUM|NUMBER|ID|REF|ART|LINE|PAGE|TAG|DRG|YEAR)\b/.test(headText(h.text)) || !most(k, (s) => pcs.test(s))) return [];
      return (money(rate) || money(amount)) && !pays(k) ? [] : [k];
    });
    return found.length === 1 ? found[0] : -1;
  }

  /** A row's pieces: the total column, the only quantity, or lots added up (marked, as nothing in the file says so). */
  function pieces(row: Cell[], qtyOf: (k: number) => Qty): Qty {
    const total: Qty = totalQty != null ? qtyOf(totalQty) : { n: null };
    if (total.n != null) return total;
    const given = qtyCols.map((k) => ({ k, x: qtyOf(k) })).filter((g) => g.x.n != null);
    if (given.length < 2 || given.every((g) => g.x.n === given[0].x.n)) return given[0]?.x ?? { n: null };
    const said = given.map((g) => `${heads[g.k].text}: ${g.x.n}`).join(", ");
    const lots = given.every((g) => /\bLOT\b|\bPHASE\b|\bPART\b|\bSITE\b|\bDELIVERY\b|\bSCHEDULE\b|\bSET\b|\bUNIT\b|\d/i.test(heads[g.k].text));
    if (lots) return { n: given.reduce((n, g) => n + g.x.n!, 0), why: `The file has no total for this line; its quantities were added up (${said}).` };
    return { ...given[0].x, why: `The file has more than one quantity for this line (${said}).` };
  }

  /** Why this row's quantity must be looked at (null: it is clear). */
  function doubtOf(row: Cell[], x: Qty): string | null {
    if (x.n == null) {
      const k = otherQty.find((c) => readQty(cell(row, c)).n != null);
      return k != null && qtyCols.length === 0 ? `The file gives "${cell(row, k)}" under ${heads[k].text}, not pieces.` : null;
    }
    if (x.other) return `The file gives this in ${x.other}, not pieces.`;
    if (x.why) return x.why;
    const u = unitCol != null ? cell(row, unitCol) : "";
    if (new RegExp(`^(?:${OTHER_WORDS})\\.?$`, "i").test(u)) return `The file gives this in ${u.toUpperCase()}, not pieces.`;
    if (x.unclear) return "The quantity is written unclearly in the file.";
    if (qtyCols.some((k) => heads[k].text === "QTY?")) return "The table has no headings: check which column is the quantity.";
    if (guess >= 0) return heads[guess].text ? `The quantity was taken from the column "${heads[guess].text}": check it.` : "The quantity was taken from a column without a heading: check it.";
    const rate = rateCol != null ? figure(cell(row, rateCol)) : null;
    const amount = amountCol != null ? figure(cell(row, amountCol)) : null;
    if (rate && amount && qtyCols.length && Math.abs(x.n * rate - amount) > Math.max(1, 0.006 * amount)) {
      // A rate per kg, or an amount with tax: only a quantity that fits neither is doubtful.
      const w = weightCol != null ? figure(cell(row, weightCol)) : null;
      const fits = (y: number) => Math.abs(y - amount) <= Math.max(1, 0.006 * amount);
      if (!(w && fits(x.n * w * rate)) && ![1.05, 1.12, 1.18, 1.28].some((t) => fits(x.n! * rate * t)) && !/KG|MT|TON/i.test(`${heads[rateCol!].text} ${u}`)) {
        return `Quantity x rate is not the amount in the file (${x.n} x ${rate} is not ${amount}).`;
      }
    }
    return null;
  }
}

/** Rows of text cells (CSV, text copied out of Excel, a sheet) as one table. */
export function rowsToZone(rows: string[][]): Zone {
  const width = Math.max(1, ...rows.map((r) => r.length));
  return {
    rows: rows.map((r, y) => {
      const out: Cell[] = [];
      for (let k = 0; k < width; k++) {
        const t = r[k] ?? "";
        // A title merged across the row reads as the same words in every cell.
        const prev = out[k - 1];
        out.push({ t, id: prev && clean(t) && /[A-Z]{3}/i.test(t) && clean(prev.t) === clean(t) && y < rows.length ? prev.id : `${y}.${k}` });
      }
      return out;
    }),
    cols: Array.from({ length: width }, (_, k) => ({ x0: k, x1: k + 1 })),
    ys: rows.map((_, i) => i),
  };
}

/** Lines of plain text (a pasted message, a .txt file). */
export const linesToZone = (lines: string[]): Zone => ({ rows: lines.map((t, y) => [{ t, id: `${y}` }]), cols: null, ys: lines.map((_, y) => y) });

/** Every sheet of a workbook read as its own table, each with its own heading row and columns. */
export const parseSheets = (sheets: string[][][]) => sheets.flatMap((rows) => parseTable(rows));

/** Reads table rows (Excel / CSV); without a heading the reader knows, every row like a line of text. */
export const parseTable = (rows: string[][]): ImportCandidate[] => readZones([rowsToZone(rows)]).candidates.filter((c) => !(c.heading && !c.name));
