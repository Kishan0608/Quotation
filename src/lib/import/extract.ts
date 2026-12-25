import "server-only";
import { loadXlsx } from "../excel-load";
import { boxesToCandidates, groupLines, type Box } from "./layout";
import { ocrImage } from "./ocr";
import type { ImportCandidate } from "./parse-lines";
import { pageZones, type Zone } from "./pdf-cells";
import { pageMarks } from "./pdf-marks";
import { joinSplitPages, type PrintedPage } from "./split-pages";
import { linesToZone, readZones, rowsToZone, type TableRead } from "./tables";

export const IMPORT_MAX_BYTES = 10 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 300;
/** Pages of one PDF (it was 10, and the rest was left out without a word; 2026-12-24). */
export const MAX_PDF_PAGES = 40;
const MAX_SCANNED_PAGES = 5;
/** Scanned pages the AI copies. */
const MAX_COPIED_PAGES = 12;

export type ImportKind = "excel" | "csv" | "text" | "pdf" | "image";

/** What kind of file this is, from its name and type (null = not supported). */
export function importKind(name: string, type: string): ImportKind | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "xlsx" || type.includes("spreadsheetml")) return "excel";
  if (ext === "csv" || type === "text/csv") return "csv";
  if (ext === "txt" || type === "text/plain") return "text";
  if (ext === "pdf" || type === "application/pdf") return "pdf";
  if (["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff"].includes(ext) || type.startsWith("image/")) return "image";
  return null;
}

function splitCsv(line: string) {
  const sep = line.includes("\t") ? "\t" : line.split(";").length > line.split(",").length ? ";" : ",";
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else quoted = !quoted;
    } else if (ch === sep && !quoted) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * A cell's text. ExcelJS throws for the text of an empty merged cell (289 B18.xlsx could not be
 * imported at all) and gives "[object Object]" for styled text in one: its pieces are read here.
 */
function cellText(cell: { text?: unknown; value?: unknown }): string {
  if (cell.value == null) return "";
  const styled = (v: unknown): string | null => {
    if (!v || typeof v !== "object") return null;
    const o = v as { richText?: { text?: string }[]; text?: unknown; result?: unknown; error?: unknown };
    if (Array.isArray(o.richText)) return o.richText.map((t) => t.text ?? "").join("");
    if (o.error) return "";
    return styled(o.text) ?? styled(o.result) ?? (typeof o.text === "string" ? o.text : null);
  };
  try {
    return styled(cell.value) ?? String(cell.text ?? "").replace("[object Object]", "");
  } catch {
    return "";
  }
}

/** The cell text of every visible sheet, row by row (hidden sheets are left out, as Excel hides them too). */
export async function excelSheets(buf: Buffer): Promise<string[][][]> {
  const mod = (await import("exceljs")) as unknown as typeof import("exceljs") & { default?: typeof import("exceljs") };
  const ExcelJS = mod.default ?? mod;
  const wb = await loadXlsx(ExcelJS, buf as unknown as ArrayBuffer);
  return wb.worksheets
    .filter((ws) => ws.state !== "hidden" && ws.state !== "veryHidden")
    .map((ws) => {
      const rows: string[][] = [];
      ws.eachRow({ includeEmpty: false }, (row) => {
        const cells: string[] = [];
        row.eachCell({ includeEmpty: true }, (cell, col) => {
          cells[col - 1] = cellText(cell);
        });
        rows.push(Array.from(cells, (c) => c ?? ""));
      });
      return rows;
    });
}

/**
 * Every visible sheet as a table with its merged cells known as one (their text shows in each cell
 * they cover), so ITEM merged over two columns and a title across the sheet are told apart.
 */
async function excelZones(buf: Buffer): Promise<Zone[]> {
  const mod = (await import("exceljs")) as unknown as typeof import("exceljs") & { default?: typeof import("exceljs") };
  const ExcelJS = mod.default ?? mod;
  const wb = await loadXlsx(ExcelJS, buf as unknown as ArrayBuffer);
  return wb.worksheets
    .filter((ws) => ws.state !== "hidden" && ws.state !== "veryHidden")
    .map((ws) => {
      const zone = rowsToZone([]);
      const width = Math.max(1, ws.actualColumnCount ? ws.columnCount : 1);
      zone.cols = Array.from({ length: width }, (_, k) => ({ x0: k, x1: k + 1 }));
      ws.eachRow({ includeEmpty: false }, (row, r) => {
        zone.rows.push(
          Array.from({ length: width }, (_, k) => {
            const cell = row.getCell(k + 1);
            return { t: cellText(cell), id: cell.isMerged ? cell.master.address : cell.address };
          }),
        );
        zone.ys.push(r);
      });
      return zone;
    });
}

/** All visible sheets' rows one after another. */
export const excelRows = async (buf: Buffer) => (await excelSheets(buf)).flat();

type PdfDoc = Awaited<ReturnType<typeof import("unpdf").getDocumentProxy>>;

/** The words of each PDF page with their positions (top-left origin), as text lines. */
export async function pdfPages(pdf: PdfDoc): Promise<Box[][][]> {
  const pages: Box[][][] = [];
  for (let p = 1; p <= Math.min(pdf.numPages, MAX_PDF_PAGES); p++) {
    const page = await pdf.getPage(p);
    const { height } = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const boxes: Box[] = [];
    for (const item of content.items) {
      if (!("str" in item) || !item.str.trim()) continue;
      const [, , , d, e, f] = item.transform as number[];
      const h = Math.abs(item.height || d || 8);
      boxes.push({ text: item.str.trim(), x0: e, x1: e + item.width, y0: height - f - h, y1: height - f, conf: 100 });
    }
    pages.push(groupLines(boxes));
  }
  return pages;
}

/**
 * A PDF read as its own tables: every page's cells where its lines are (pdf-cells.ts), and its text.
 * `pictures`: the pages that are a scan or whose letters can't be told, to be read as a picture.
 */
export async function readPdf(pdf: PdfDoc): Promise<{ pages: Zone[][]; text: string; pictures: number[]; left: number }> {
  const { getResolvedPDFJS } = await import("unpdf");
  const { OPS } = (await getResolvedPDFJS()) as unknown as { OPS: Record<string, number> };
  const pages: PrintedPage[] = [];
  const texts: string[] = [];
  const pictures: number[] = [];
  const count = Math.min(pdf.numPages, MAX_PDF_PAGES);
  for (let p = 1; p <= count; p++) {
    const page = await pdf.getPage(p);
    const marks = await pageMarks(page, OPS);
    if (marks.trust === "picture") {
      pictures.push(p);
      pages.push({ marks: null, zones: [] });
      continue;
    }
    pages.push({ marks, zones: pageZones(marks, p) });
    texts.push(groupLines(marks.boxes).map((l) => l.map((b) => b.text).join(" ")).join("\n"));
  }
  return { pages: joinSplitPages(pages), text: texts.join("\n\n"), pictures, left: pdf.numPages - count };
}

export type Extracted = {
  candidates: ImportCandidate[];
  text: string;
  note?: string;
  ocr: boolean;
  /** Pages copied from a picture by the AI (0: the file's own text). */
  copied?: number;
  /** The pieces the file's own total row gives, against the pieces read. */
  sum?: TableRead["sum"];
  /** The file has a table the reader knows (its headings), so its columns are sure. */
  table?: boolean;
  /** Every line comes from known columns, or says its size and pieces itself. */
  sure?: boolean;
  /** Rows that look like an item but gave no line. */
  missed?: string[];
};

/** The first lines when there are more than the import takes, and the message that says so. */
function capped(read: TableRead, notes: string[] = []): Pick<Extracted, "candidates" | "note" | "sum" | "table" | "sure" | "missed"> {
  const items = read.candidates.filter((c) => !c.heading).length;
  let left = IMPORT_MAX_ROWS;
  const candidates = read.candidates.filter((c) => c.heading || left-- > 0);
  if (items > IMPORT_MAX_ROWS) notes.push(`Only the first ${IMPORT_MAX_ROWS} of ${items} items were read.`);
  return {
    candidates,
    ...(notes.length ? { note: notes.join(" ") } : {}),
    ...(read.sum && items <= IMPORT_MAX_ROWS ? { sum: read.sum } : {}),
    table: read.tables > 0,
    sure: read.sure,
    missed: read.missed,
  };
}

/** Copies pages that are pictures into rows of cells, one list of rows a page (`pages`: their numbers, of `count`); null when it can't. */
export type CopyPages = (pages: number[], count: number) => Promise<string[][][] | null>;

/**
 * Reads the item lines (text + quantity) out of an uploaded enquiry list. `judge` scores a set
 * of candidates (how many inventory items they find), so the OCR keeps its better read. `copy` reads
 * the pages that are pictures (the AI, ai-copy.ts); without it, or when it fails, OCR does, or with
 * `ocr: false` nothing.
 */
export async function extractCandidates(buf: Buffer, kind: ImportKind, judge: (c: ImportCandidate[]) => number, options: { ocr?: boolean; copy?: CopyPages } = {}): Promise<Extracted> {
  const limit = (c: ImportCandidate[]) => c.slice(0, IMPORT_MAX_ROWS);
  const scoreLines = (lines: Box[][]) => judge(boxesToCandidates(lines).candidates);
  const fromOcr = async (image: Buffer) => {
    const { lines, text } = await ocrImage(image, scoreLines);
    return { candidates: boxesToCandidates(lines).candidates, text };
  };

  if (kind === "excel") {
    // Each sheet is its own table: the sheets of one file may have their columns in other places.
    const zones = await excelZones(buf);
    const text = zones.flatMap((z) => z.rows.map((r) => r.filter((c, k) => c.t && (k === 0 || c.id !== r[k - 1].id)).map((c) => c.t).join("  "))).join("\n");
    const reads = zones.map((z) => readZones([z]));
    const sums = reads.map((r) => r.sum).filter((x) => x != null);
    // With a table on one sheet, the words of a sheet without one (a letterhead, terms) are not items.
    const tables = reads.some((r) => r.tables > 0);
    const surely = (c: ImportCandidate) => c.qty != null && /\d\s*(?:"|MM\b|NB\b)/i.test(c.text) && /SCH|STD|MM|ELBOW|TEE|CAP|REDUCER|BEND|FLANGE/i.test(c.text);
    const used = tables ? reads.filter((r) => r.tables > 0) : reads;
    const all: TableRead = {
      candidates: reads.flatMap((r) => (r.tables > 0 || !tables ? r.candidates : r.candidates.filter(surely))),
      tables: reads.reduce((n, r) => n + r.tables, 0),
      doubts: reads.reduce((n, r) => n + r.doubts, 0),
      sure: used.every((r) => r.sure || !r.candidates.length),
      missed: reads.flatMap((r) => r.missed),
      // The sheet whose lines don't add up, else the only one with a total.
      ...(sums.length ? { sum: sums.find((x) => x.file !== x.read) ?? sums[0] } : {}),
    };
    return { ...capped(all), text, ocr: false };
  }
  if (kind === "csv") {
    const rows = buf.toString("utf8").split(/\r?\n/).map(splitCsv);
    return { ...capped(readZones([rowsToZone(rows)])), text: buf.toString("utf8"), ocr: false };
  }
  if (kind === "text") {
    const text = buf.toString("utf8");
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    // Cells copied from Excel come with tabs: read them as a table (item / QTY columns).
    if (lines.length && lines.filter((l) => l.includes("\t")).length >= lines.length / 2) {
      return { ...capped(readZones([rowsToZone(lines.map((l) => l.split("\t")))])), text, ocr: false };
    }
    return { ...capped(readZones([linesToZone(lines)])), text, ocr: false };
  }
  const rowsText = (rows: string[][]) => rows.map((r) => r.filter(Boolean).join("  ")).join("\n");
  // Without OCR (options.ocr false) a picture or a scanned PDF gives no lines: the caller reads it another way.
  if (kind === "image") {
    const copied = (await options.copy?.([1], 1))?.[0];
    if (copied) return { ...capped(readZones([rowsToZone(copied)])), text: rowsText(copied), ocr: false, copied: 1 };
    if (options.ocr === false) return { candidates: [], text: "", ocr: true };
    const r = await fromOcr(buf);
    return { candidates: limit(r.candidates), text: r.text, ocr: true };
  }

  // PDF: its own tables, cell by cell (exact); a scan (pictures only) is read another way.
  const { getDocumentProxy, renderPageAsImage } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const own = await readPdf(pdf);
  const pagesNote = own.left > 0 ? [`Only the first ${MAX_PDF_PAGES} of ${pdf.numPages} pages were read.`] : [];
  if (!own.pictures.length) return { ...capped(readZones(own.pages.flat()), pagesNote), text: own.text, ocr: false };
  // Some pages (or all) are pictures: copied by the AI and read in their place among the others, so a table goes on over them.
  const scans = own.pictures.slice(0, MAX_COPIED_PAGES);
  const copied = await options.copy?.(scans, pdf.numPages);
  if (copied) {
    const rows = new Map(scans.map((p, k) => [p, copied[k] ?? []]));
    if (own.pictures.length > scans.length) pagesNote.push(`Only the first ${MAX_COPIED_PAGES} scanned pages of this PDF were read.`);
    return {
      ...capped(readZones(own.pages.flatMap((zones, k) => (rows.has(k + 1) ? [rowsToZone(rows.get(k + 1)!)] : zones))), pagesNote),
      text: [own.text, ...copied.map(rowsText)].filter(Boolean).join("\n\n"),
      ocr: false,
      copied: scans.length,
    };
  }
  if (options.ocr === false) return { candidates: [], text: "", ocr: true };

  const scanned: ImportCandidate[] = [];
  const texts: string[] = [];
  const textPages = own.pages.flatMap((zones, k) => (own.pictures.includes(k + 1) ? [] : zones));
  if (textPages.length) {
    scanned.push(...readZones(textPages).candidates);
    texts.push(own.text);
  }
  for (const p of own.pictures.slice(0, MAX_SCANNED_PAGES)) {
    const png = await renderPageAsImage(pdf, p, { canvasImport: () => import("@napi-rs/canvas"), scale: 3 });
    const r = await fromOcr(Buffer.from(png));
    scanned.push(...r.candidates);
    texts.push(r.text);
  }
  return {
    candidates: limit(scanned),
    text: texts.join("\n\n"),
    ocr: true,
    note: own.pictures.length > MAX_SCANNED_PAGES ? `Only the first ${MAX_SCANNED_PAGES} scanned pages of this PDF were read.` : pagesNote[0],
  };
}
