import type { Workbook } from "exceljs";
import type { Box } from "../import/layout";

/**
 * The files a loading takes (the user, 2026-12-07: "not just Excel"). Each one is turned into an
 * Excel workbook, so the same reader finds the containers, items, prices and the client's details:
 * - Excel: .xlsx / .xlsm / .xls (and the .xltx / .xltm templates), read as they are;
 * - OpenDocument (.ods: LibreOffice, WPS), CSV / TSV / text (cells copied out of Excel): read in the
 *   browser into rows and cells;
 * - PDF and pictures (photos, screenshots, scans): read on the server (the PDF's own text, else the
 *   AI or OCR) into rows and cells.
 */
export type LoadingFileKind = "excel" | "ods" | "csv" | "text" | "pdf" | "image";

const IMAGE_EXT = ["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff", "heic", "heif"];

/** The file box's accept list (extensions and types). */
export const LOADING_FILE_ACCEPT = [
  ".xlsx,.xlsm,.xls,.xltx,.xltm,.ods,.csv,.tsv,.txt,.pdf",
  IMAGE_EXT.map((e) => `.${e}`).join(","),
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.ms-excel",
  "application/vnd.oasis.opendocument.spreadsheet,text/csv,text/tab-separated-values,text/plain,application/pdf,image/*",
].join(",");

/** What files the box takes, for its hint. */
export const LOADING_FILE_HINT = "Excel (.xlsx / .xls), .ods, CSV, PDF or a photo / screenshot";

/** What kind of loading file this is, from its name and type (null: not one the panel reads). */
export function loadingFileKind(name: string, type = ""): LoadingFileKind | null {
  // "~$file.xlsx": the lock file Excel keeps next to an open workbook, not the workbook.
  if (name.startsWith("~$")) return null;
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (["xlsx", "xlsm", "xls", "xltx", "xltm"].includes(ext) || type.includes("spreadsheetml") || type === "application/vnd.ms-excel") return "excel";
  if (ext === "ods" || type === "application/vnd.oasis.opendocument.spreadsheet") return "ods";
  if (ext === "csv" || ext === "tsv" || type === "text/csv" || type === "text/tab-separated-values") return "csv";
  if (ext === "txt" || type === "text/plain") return "text";
  if (ext === "pdf" || type === "application/pdf") return "pdf";
  if (IMAGE_EXT.includes(ext) || type.startsWith("image/")) return "image";
  return null;
}

// ---- rows and cells
export type GridCell = string | number | null;
/** One sheet as rows of cells (row 0 = Excel row 1, column 0 = A); merges as [r1, c1, r2, c2]. */
export type GridSheet = { name: string; rows: GridCell[][]; merges?: [number, number, number, number][] };

/** "1,234.50" / "12" / "-3.5" as a number; anything else (33X2.5MM, 0012, 2026-10-15) stays text. */
export function typedCell(raw: string): GridCell {
  const s = raw.trim();
  if (!s) return null;
  if (/^-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(s) && !/^-?0\d/.test(s)) return Number(s.replace(/,/g, ""));
  return s;
}

/**
 * The text of a text file: UTF-8 (with or without its mark), UTF-16 (Excel's "Unicode Text"),
 * else the Chinese GB18030 / GBK that Chinese Excel and WPS save CSV files in.
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  const body = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return new TextDecoder("gb18030").decode(body);
  }
}

/**
 * Rows of a CSV / TSV / copied-cells text: tab, semicolon or comma between cells (whichever the
 * first lines use most), quoted cells with commas or line breaks in them, numbers as numbers.
 */
export function parseDelimited(text: string): GridCell[][] {
  const sample = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 20);
  const count = (ch: string) => sample.reduce((s, l) => s + l.split(ch).length - 1, 0);
  const sep = count("\t") > 0 && count("\t") >= sample.length ? "\t" : count(";") > count(",") ? ";" : ",";
  const rows: GridCell[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row.map(typedCell));
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row.map(typedCell));
  }
  return trimGrid(rows);
}

/** Without empty cells at the ends of the rows and empty rows at the bottom. */
function trimGrid(rows: GridCell[][]): GridCell[][] {
  const out = rows.map((r) => {
    let n = r.length;
    while (n > 0 && (r[n - 1] == null || r[n - 1] === "")) n--;
    return r.slice(0, n);
  });
  while (out.length && !out[out.length - 1].length) out.pop();
  return out;
}

// ---- OpenDocument (.ods)
const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))) : (XML_ENTITIES[e] ?? all),
  );
const attrsOf = (raw: string) => {
  const out: Record<string, string> = {};
  for (const m of raw.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = unescapeXml(m[2]);
  return out;
};
/** Rows or columns written once with a repeat count: blank ones only move on; filled ones are capped. */
const MAX_REPEAT = 200;
const MAX_ROWS = 5_000;

/**
 * The sheets of an OpenDocument spreadsheet's content.xml (LibreOffice / WPS .ods): each cell's
 * value (numbers as numbers, dates as 2026-10-15), merged cells, repeated rows and columns.
 */
export function odsSheets(xml: string): GridSheet[] {
  const sheets: GridSheet[] = [];
  let sheet: GridSheet | null = null;
  let r = 0;
  let c = 0;
  let rowRepeat = 1;
  let rowCells: { c: number; v: GridCell; repeat: number }[] = [];
  let cellAttrs: Record<string, string> | null = null;
  let cellRepeat = 1;
  let paragraphs: string[] = [];
  let inP = false;
  // A cell's comment (office:annotation) is not its value.
  let inNote = 0;

  const endCell = () => {
    if (!cellAttrs || !sheet) return;
    const type = cellAttrs["office:value-type"];
    const textValue = paragraphs.join("\n");
    let v: GridCell = null;
    if (type === "float" || type === "percentage" || type === "currency") v = Number(cellAttrs["office:value"]);
    else if (type === "date") v = (cellAttrs["office:date-value"] ?? textValue).slice(0, 10);
    else if (type === "boolean") v = cellAttrs["office:boolean-value"] === "true" ? "TRUE" : "FALSE";
    else if (textValue.trim()) v = textValue;
    if (typeof v === "number" && !Number.isFinite(v)) v = textValue || null;
    const cs = Number(cellAttrs["table:number-columns-spanned"] ?? 1);
    const rs = Number(cellAttrs["table:number-rows-spanned"] ?? 1);
    if (v != null && v !== "") rowCells.push({ c, v, repeat: Math.min(cellRepeat, MAX_REPEAT) });
    if (cs > 1 || rs > 1) (sheet.merges ??= []).push([r, c, r + rs - 1, c + cs - 1]);
    c += cellRepeat;
    cellAttrs = null;
  };
  const endRow = () => {
    if (!sheet) return;
    if (rowCells.length) {
      const copies = Math.min(rowRepeat, MAX_REPEAT);
      for (let k = 0; k < copies && r + k < MAX_ROWS; k++) {
        const row: GridCell[] = (sheet.rows[r + k] = []);
        for (const cell of rowCells) for (let j = 0; j < cell.repeat; j++) row[cell.c + j] = cell.v;
      }
    }
    r += rowRepeat;
  };

  for (const m of xml.matchAll(/<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(\/?)>|([^<]+)/g)) {
    const [, close, tag, rawAttrs, selfClose, text] = m;
    if (tag === "office:annotation" && !selfClose) {
      inNote += close ? -1 : 1;
      continue;
    }
    if (inNote > 0) continue;
    if (text != null) {
      if (inP && cellAttrs) paragraphs[paragraphs.length - 1] += unescapeXml(text);
      continue;
    }
    if (tag === "table:table") {
      if (close) {
        if (sheet) sheets.push({ ...sheet, rows: trimGrid(Array.from(sheet.rows, (x) => Array.from(x ?? [], (v) => v ?? null))) });
        sheet = null;
      } else {
        sheet = { name: attrsOf(rawAttrs)["table:name"] ?? `Sheet${sheets.length + 1}`, rows: [] };
        r = 0;
      }
    } else if (tag === "table:table-row") {
      if (close) endRow();
      else {
        rowRepeat = Number(attrsOf(rawAttrs)["table:number-rows-repeated"] ?? 1);
        rowCells = [];
        c = 0;
        if (selfClose) endRow();
      }
    } else if (tag === "table:table-cell" || tag === "table:covered-table-cell") {
      if (close) endCell();
      else {
        const a = attrsOf(rawAttrs);
        cellRepeat = Number(a["table:number-columns-repeated"] ?? 1);
        if (tag === "table:covered-table-cell") {
          c += cellRepeat;
          continue;
        }
        cellAttrs = a;
        paragraphs = [];
        if (selfClose) endCell();
      }
    } else if (tag === "text:p" && cellAttrs) {
      if (close) inP = false;
      else {
        paragraphs.push("");
        inP = !selfClose;
      }
    } else if (cellAttrs && inP && !close) {
      // Spaces, tabs and line breaks written as elements inside a paragraph.
      const n = Math.min(Number(attrsOf(rawAttrs)["text:c"] ?? 1), 100);
      if (tag === "text:s") paragraphs[paragraphs.length - 1] += " ".repeat(n);
      else if (tag === "text:tab") paragraphs[paragraphs.length - 1] += "\t";
      else if (tag === "text:line-break") paragraphs[paragraphs.length - 1] += "\n";
    }
  }
  return sheets.filter((s) => s.rows.length);
}

/** The sheets of an .ods file (a zip holding content.xml). */
export async function readOds(data: ArrayBuffer | Uint8Array): Promise<GridSheet[]> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(data);
  const content = zip.file("content.xml");
  if (!content) throw new Error("Not an OpenDocument spreadsheet (no content.xml).");
  return odsSheets(await content.async("string"));
}

// ---- words with their positions (a PDF's text, OCR) -> rows and cells
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

/**
 * The page's text lines (words with positions, top to bottom) as rows and cells. Words close
 * together make one cell; the columns are where the table's rows (3 cells or more) have text, with
 * a few lines running over (a long item name) ignored, so every number stays under its heading.
 * A cell goes in the column where it starts, so a title or "2026-10-15 MSKU1234567 ..." stays whole
 * in its first column, as on the Excel sheet. `gap`: the space between words of one cell, in line
 * heights (wider for OCR's words than for a PDF's text pieces). Pages of one list: pagesToGrid.
 */
export function linesToGrid(lines: Box[][], gap = 0.35): GridCell[][] {
  return linesToTable(lines, gap).rows;
}

type Span = { x0: number; x1: number };
/** A page's rows and cells, where its columns stand (empty: no table found) and its letters' height. */
type PageTable = { rows: GridCell[][]; cols: Span[]; h: number };

function linesToTable(lines: Box[][], gap: number): PageTable {
  const h = median(lines.flat().map((b) => b.y1 - b.y0)) || 10;
  const phrases = lines.map((line) => {
    // The space between words grows with the letters: a title in a bigger font stays one cell.
    const lineH = median(line.map((b) => b.y1 - b.y0)) || h;
    const out: Box[] = [];
    for (const b of [...line].sort((p, q) => p.x0 - q.x0)) {
      const last = out[out.length - 1];
      if (last && b.x0 - last.x1 < gap * lineH) out[out.length - 1] = { ...last, text: `${last.text} ${b.text}`, x1: Math.max(last.x1, b.x1), y0: Math.min(last.y0, b.y0), y1: Math.max(last.y1, b.y1) };
      else out.push({ ...b });
    }
    return out;
  });
  const table = phrases.filter((l) => l.length >= 3);
  if (!table.length) return { rows: phrases.map((l) => (l.length ? [l.map((b) => b.text).join(" ")] : [])), cols: [], h };

  // How many table rows have text at each x (1-unit steps); a column is a run with enough of them.
  const left = Math.floor(Math.min(...table.flat().map((b) => b.x0)));
  const right = Math.ceil(Math.max(...table.flat().map((b) => b.x1)));
  const cover = new Array<number>(right - left + 1).fill(0);
  for (const line of table) for (const b of line) for (let x = Math.floor(b.x0); x <= Math.ceil(b.x1); x++) cover[x - left]++;
  const need = Math.max(1, Math.ceil(table.length * 0.08));
  const cols: Span[] = [];
  cover.forEach((n, i) => {
    if (n < need) return;
    const last = cols[cols.length - 1];
    if (last && last.x1 === left + i - 1) last.x1 = left + i;
    else cols.push({ x0: left + i, x1: left + i });
  });
  const colOf = (b: Box) => {
    const at = cols.findIndex((c) => b.x0 >= c.x0 - 1 && b.x0 <= c.x1 + 1);
    if (at >= 0) return at;
    // Starting in a gap: the next column; right of the whole table (the client's details): one more.
    const next = cols.findIndex((c) => c.x0 > b.x0);
    return next >= 0 ? next : cols.length;
  };
  const rows = phrases.map((line) => {
    const row: GridCell[] = [];
    let fits = line.length > 0;
    for (const b of line) {
      const c = Math.max(0, colOf(b));
      // Inside its column (not running on into the next one, not right of the table).
      if (c >= cols.length || b.x1 > (cols[c + 1]?.x0 ?? Infinity) + 1) fits = false;
      const prev = row[c];
      row[c] = prev == null || prev === "" ? typedCell(b.text) : `${prev} ${b.text}`;
    }
    return { cells: Array.from(row, (v) => v ?? null), y: median(line.map((b) => (b.y0 + b.y1) / 2)), fits };
  });
  return { rows: joinWrapped(rows, h), cols, h };
}

/**
 * Pages of one list (a PDF's pages, several screenshots or photos) as one sheet: each page's
 * columns are found on that page (pictures differ in size and crop), then lined up with the page
 * that has the most columns (usually the first, with the headings) by where they stand across the
 * table, in order, so a page without headings or with an empty column still puts every value under
 * its heading.
 */
export function pagesToGrid(pages: Box[][][], gap = 0.35): GridCell[][] {
  const tables = pages.map((p) => linesToTable(p, gap));
  const ref = tables.reduce<PageTable | null>((best, t) => (t.cols.length > (best?.cols.length ?? 0) ? t : best), null);
  if (!ref) return tables.flatMap((t) => t.rows);
  const out: GridCell[][] = [];
  for (const t of tables) {
    const map = t === ref ? ref.cols.map((_, c) => c) : alignColumns(t, ref);
    for (const row of t.rows) {
      if (!t.cols.length) {
        out.push(row);
        continue;
      }
      const next: GridCell[] = [];
      row.forEach((v, c) => {
        if (v == null || v === "") return;
        // Right of the table (the client's details): right of the first page's table too.
        const to = c < map.length ? map[c] : ref.cols.length + (c - map.length);
        next[to] = next[to] == null || next[to] === "" ? v : `${next[to]} ${v}`;
      });
      out.push(Array.from(next, (v) => v ?? null));
    }
  }
  return out;
}

/**
 * Each column of a page (in order) to a different column of the reference page, where it stands
 * the same: either both tables span the same columns (stretched to the same width), or the page is
 * the same table bigger or smaller (scaled by the letters' height, from the item column on the
 * left: a page with an empty last column). The guess that fits best wins.
 */
function alignColumns(t: PageTable, ref: PageTable): number[] {
  const n = t.cols.length;
  const m = ref.cols.length;
  if (!n) return [];
  if (n > m) return t.cols.map((_, c) => c);
  const mid = (c: Span) => (c.x0 + c.x1) / 2;
  const refLeft = ref.cols[0].x0;
  const refWidth = Math.max(1, ref.cols[m - 1].x1 - refLeft);
  const b = ref.cols.map((c) => (mid(c) - refLeft) / refWidth);
  const left = t.cols[0].x0;
  const stretched = t.cols.map((c) => (mid(c) - left) / Math.max(1, t.cols[n - 1].x1 - left));
  const scale = t.h > 0 && ref.h > 0 ? ref.h / t.h : 1;
  const scaled = t.cols.map((c) => ((mid(c) - left) * scale) / refWidth);
  const one = matchInOrder(stretched, b);
  const two = matchInOrder(scaled, b);
  return (one.cost <= two.cost ? one : two).map;
}

/** Each of `a` (in order) to a different one of `b` (in order), as close as can be in all. */
function matchInOrder(a: number[], b: number[]): { map: number[]; cost: number } {
  const n = a.length;
  const m = b.length;
  const cost: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(Infinity));
  for (let j = 0; j <= m; j++) cost[0][j] = 0;
  for (let i = 1; i <= n; i++)
    for (let j = i; j <= m; j++) cost[i][j] = Math.min(cost[i][j - 1], cost[i - 1][j - 1] + Math.abs(a[i - 1] - b[j - 1]));
  const map = new Array<number>(n);
  for (let i = n, j = m; i > 0; j--) {
    if (j > i && cost[i][j] === cost[i][j - 1]) continue;
    map[i - 1] = j - 1;
    i--;
  }
  return { map, cost: cost[n][m] };
}

const filled = (v: GridCell) => v != null && v !== "";
const CJK = /[　-〿㐀-鿿豈-﫿＀-￯]/;
/** A wrapped cell's lines as one text: Chinese runs on without a space, as does "100-" + "150MM". */
const joinLines = (a: GridCell, b: GridCell) => {
  const x = String(a);
  const y = String(b);
  return (CJK.test(x.slice(-1)) && CJK.test(y[0])) || /[-~/]$/.test(x) ? `${x}${y}` : `${x} ${y}`;
};
/** A date or a container number: a line of its own (a container block's line), never part of another. */
const DATE_OR_CONTAINER = /\d{4}\s*[-/.年]\s*\d{1,2}|[A-Z]{4}\s?\d{6,7}/i;

/**
 * Cells that wrap onto 2 or 3 lines (a "WT IN KGS" heading in a narrow column, a long item name)
 * come as short lines above and below their row's line: each goes back into the nearest line with
 * at least twice its cells (within about two lines), top to bottom, so the heading reads "WT IN
 * KGS" and the item stays one line. A short line whose numbers would land on another line's
 * numbers (a totals line, a line with few values) stays a line of its own.
 */
function joinWrapped(lines: { cells: GridCell[]; y: number; fits: boolean }[], h: number): GridCell[][] {
  const count = lines.map((l) => l.cells.filter(filled).length);
  const numbers = lines.map((l) => l.cells.some((v) => typeof v === "number"));
  const piece = lines.map((l, i) => l.fits && count[i] > 0 && !DATE_OR_CONTAINER.test(l.cells.filter(filled).join(" ")));
  const into = lines.map((l, i) => {
    if (!piece[i]) return -1;
    const near: number[] = [];
    for (const step of [-1, 1]) {
      for (let j = i + step; j >= 0 && j < lines.length && Math.abs(lines[j].y - l.y) <= 2.2 * h; j += step) {
        if (count[j] >= Math.max(3, 2 * count[i])) near.push(j);
        if (!piece[j]) break;
      }
    }
    near.sort((a, b) => Math.abs(lines[a].y - l.y) - Math.abs(lines[b].y - l.y));
    const fitsInto = (j: number) => l.cells.every((v, c) => !filled(v) || !filled(lines[j].cells[c]) || (!numbers[i] && !numbers[j]));
    return near.find(fitsInto) ?? -1;
  });
  const root = (i: number): number => (into[i] < 0 ? i : root(into[i]));
  const groups = new Map<number, number[]>();
  lines.forEach((_, i) => {
    const r = root(i);
    groups.set(r, [...(groups.get(r) ?? []), i]);
  });
  const out: GridCell[][] = [];
  lines.forEach((_, i) => {
    const members = groups.get(i);
    if (!members) return;
    if (members.length === 1) {
      out.push(lines[i].cells);
      return;
    }
    members.sort((a, b) => lines[a].y - lines[b].y);
    const row: GridCell[] = [];
    for (const m of members)
      lines[m].cells.forEach((v, c) => {
        if (filled(v)) row[c] = filled(row[c]) ? joinLines(row[c], v) : v;
      });
    out.push(Array.from(row, (v) => v ?? null));
  });
  return out;
}

// ---- pages of one list
export const lineKey = (l: Box[]) => l.map((b) => b.text).join(" ").replace(/\s+/g, " ").trim().toUpperCase();
export const rowKey = (r: GridCell[]) => r.map((v) => (v == null ? "" : String(v))).join(" ").replace(/\s+/g, " ").trim().toUpperCase();
export const isHeading = (key: string) => /\b(?:ITEMS?|DESCRIPTION|PRODUCTS?)\b/.test(key) && /\bQTY|\/\s*PCS|PRICE|\bRATE\b/.test(key);
/** A totals line: two figures or more (QTY, KG, AMOUNT sums) and the word TOTAL / 合计 at most, no item name (a page number is not one). */
export const isTotals = (key: string) => (key.match(/\d+(?:[.,]\d+)*/g) ?? []).length >= 2 && !/[A-Z㐀-鿿]/.test(key.replace(/\b(?:GRAND\s*|SUB\s*-?\s*)?TOTALS?\b|合计|总计/g, ""));

/**
 * The pages (or pictures) as tables: a page that goes on with the previous page's table leaves out
 * the title and headings printed again at its top (Excel's "rows to repeat"), so its lines stay in
 * the same container block. A page whose previous page ended with its totals line is a table of its
 * own (the next container, e.g. a screenshot per container), and keeps its headings.
 */
export function withoutRepeats<L>(pages: L[][], keyOf: (line: L) => string): L[][] {
  const [first = [], ...rest] = pages;
  const keys = first.map(keyOf);
  const head = keys.findIndex(isHeading);
  const repeated = new Set(keys.slice(0, head + 1).filter(Boolean));
  const out: L[][] = [first];
  for (const page of rest) {
    const prev = out[out.length - 1];
    const lastKey = prev.map(keyOf).filter(Boolean).pop() ?? "";
    if (isTotals(lastKey)) {
      out.push(page);
      continue;
    }
    let skip = 0;
    while (skip < page.length && (repeated.has(keyOf(page[skip])) || !keyOf(page[skip]))) skip++;
    out.push(page.slice(skip));
  }
  return out;
}

/**
 * OCR's usual misreads in a loading list (it reads English letters only), from the user's
 * screenshots: "18S" for ISS, "219X5.75SMM", "406XSMM", "457XS5.8MM", "1"XSCHS80", "60X4 MM",
 * '6" XSCH40', "¥ 175.00". Only OCR's read is changed; the AI copies the picture as it is.
 */
export function ocrFix(text: string): string {
  if (/^(?:18S|1SS|I8S|IS5|lSS|I5S)$/i.test(text.trim())) return "ISS";
  return text
    .replace(/([¥￥])\s+(?=\d)/g, "$1")
    .replace(/(\d)XSMM\b/g, "$1X5MM")
    .replace(/(\d)XS(\d)/g, "$1X$2")
    // "4.7SMM": the S is the 5 of 4.75 (walls end in .25 / .5 / .75); "3.5SMM", "5.75SMM": an S too many.
    .replace(/(\d+\.\d)SMM\b/g, (_, d: string) => `${d}${/[27]$/.test(d) ? "5" : ""}MM`)
    .replace(/(\d)SMM\b/g, "$1MM")
    .replace(/SCHS(\d)/g, "SCH$1")
    .replace(/(\d) MM\b/g, "$1MM")
    .replace(/" X(?=S|\d)/g, '"X');
}

export const figure = (v: GridCell): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v ?? "").replace(/[,￥¥]|\s+/g, "");
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
};

/**
 * Decimal points OCR lost ("3.55" read as 355, "16.5" as 165), put back where the line itself
 * shows them: a price whose price x QTY is 10, 100 or 1000 times the AMOUNT, a weight whose weight
 * x QTY is that many times the TOTAL KG (or the other way round: the total lost its point). Lines
 * whose figures differ in any other way (a per-ton price) are left as they are.
 */
export function fixLostDecimals(rows: GridCell[][]): GridCell[][] {
  let cols: { qty?: number; price?: number; amount?: number; wt?: number; kg?: number } | null = null;
  return rows.map((row) => {
    if (isHeading(rowKey(row))) {
      const found: NonNullable<typeof cols> = {};
      row.forEach((v, c) => {
        const h = String(v ?? "").toUpperCase().replace(/\s+/g, "");
        if (/^QTY/.test(h)) found.qty ??= c;
        else if (/^AMOUNT/.test(h)) found.amount ??= c;
        else if (/^TOTAL(KG|T)/.test(h)) found.kg ??= c;
        else if (/^(WTIN|WEIGHT)/.test(h) || h === "WT") found.wt ??= c;
        else if (/\/(PCS|PC)$|^PRICE|^RATE$|^UNITPRICE/.test(h)) found.price ??= c;
      });
      cols = found;
      return row;
    }
    const qty = cols?.qty != null ? figure(row[cols.qty]) : null;
    if (!cols || !qty || qty <= 0) return row;
    const out = [...row];
    const fix = (each: number | undefined, total: number | undefined) => {
      if (each == null || total == null) return;
      const v = figure(row[each]);
      const t = figure(row[total]);
      if (v == null || t == null || v <= 0 || t <= 0) return;
      const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.01, b * 0.002);
      if (near(v * qty, t)) return;
      for (const f of [10, 100, 1000]) {
        if (near((v / f) * qty, t)) out[each] = Number((v / f).toFixed(4));
        else if (near(v * qty, t / f)) out[total] = Number((t / f).toFixed(4));
        else continue;
        return;
      }
    };
    fix(cols.price, cols.amount);
    fix(cols.wt, cols.kg);
    return out;
  });
}

// ---- rows and cells -> an Excel workbook (the loading reader reads workbooks)
const SHEET_NAME_BAD = /[[\]:*?/\\]/g;

/** An Excel workbook of the sheets (values only; merges kept, columns as wide as their text). */
export function gridToWorkbook(ExcelJS: { Workbook: new () => Workbook }, sheets: GridSheet[]): Workbook {
  const wb = new ExcelJS.Workbook();
  const used = new Set<string>();
  for (const s of sheets) {
    let name = (s.name.replace(SHEET_NAME_BAD, " ").trim() || "Sheet").slice(0, 31);
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${name.slice(0, 27)} (${n})`;
    used.add(name.toLowerCase());
    const ws = wb.addWorksheet(name);
    const widths: number[] = [];
    s.rows.forEach((row, r) =>
      row.forEach((v, c) => {
        if (v == null || v === "") return;
        ws.getCell(r + 1, c + 1).value = v;
        const len = Math.max(...String(v).split("\n").map((l) => l.length));
        widths[c] = Math.max(widths[c] ?? 8, Math.min(len + 2, 60));
      }),
    );
    widths.forEach((w, c) => {
      if (w) ws.getColumn(c + 1).width = w;
    });
    for (const [r1, c1, r2, c2] of s.merges ?? []) {
      try {
        ws.mergeCells(r1 + 1, c1 + 1, r2 + 1, c2 + 1);
      } catch {
        // Overlapping merges in a damaged file: the cells stay apart.
      }
    }
  }
  return wb;
}
