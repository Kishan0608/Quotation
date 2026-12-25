import "server-only";
import { createHash } from "node:crypto";
import { AI_MODELS } from "../import/ai-prompt";
import { MAX_PDF_PAGES, pdfPages, readPdf } from "../import/extract";
import { geminiJson, type GeminiLane, type GeminiPart } from "../import/gemini";
import type { Box } from "../import/layout";
import { ocrImage } from "../import/ocr";
import { readLoadingSheet } from "./china-file";
import { fixLostDecimals, lineKey, linesToGrid, ocrFix, pagesToGrid, rowKey, typedCell, withoutRepeats, type GridCell, type GridSheet } from "./file-formats";
import { zonesToSheets } from "./pdf-grid";
import { readQuotationSheets } from "./quotation-file";
import { checkRead, settleReads, type CheckedRead, type ScanCheck } from "./scan-check";

/** Pages and pictures OCR reads in one upload (each takes a few seconds). */
const MAX_SCANNED_PAGES = 10;
/**
 * Each AI read's whole time, its tries when Google is busy included (2 pictures: 6-20 s; the
 * bigger model 10-40 s, longer for a long list). OCR, the last resort, comes after it.
 */
const AI_TIMEOUT_MS = 100_000;
/** One try of a Flash model: when it hangs this long, its read goes on with the Lite model (never cut off). */
const AI_TRY_MS = 20_000;
/** The AI takes files of up to 20 MB in one question (base64 counted). */
const MAX_AI_BYTES = 19 * 1024 * 1024;
const MAX_ROWS = 2_000;
const MAX_COLS = 60;
/** Pictures larger than this (pixels per side) are shrunk before they go to the AI. */
const MAX_IMAGE_SIDE = 3_000;
/** Pictures the AI reads as they are; others (BMP, GIF, TIFF) are sent as PNG. */
const AI_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/heic", "image/heif"]);
/** OCR reads single words: the space between words of one cell, in line heights. */
const OCR_GAP = 0.6;
/**
 * The two AI reads run side by side (the user, 2026-12-08: "faster and 100% accurate"), the user's
 * models in their order (AI_MODELS: 3.8 Flash, 3.6 Flash, 3.5 Flash Lite, 3.1 Flash Lite): one read
 * asks 3.8 Flash, then 3.5 Flash Lite when it is busy or hangs (AI_TRY_MS); the other 3.6 Flash,
 * then 3.1 Flash Lite. On 2026-12-08 both Flash models were busy every time and the Lite ones read
 * the user's 2 pictures in 7-15 s, every line right. The first read whose lines all add up is
 * taken; a read with doubts waits for the other, and the two are settled line by line (scan-check.ts).
 */
const AI_LANES = [
  [AI_MODELS[0], AI_MODELS[2]],
  [AI_MODELS[1], AI_MODELS[3]],
];
/** After a first read with doubts, how long the other read is waited for (ms). */
const SECOND_WAIT_MS = 30_000;
/** Reads kept for the same files uploaded again (the China file, then Add quotation): instant. */
const CACHE_MS = 60 * 60_000;
const CACHE_MAX = 30;

/** How the file was read: the PDF's own text (exact), the AI, or OCR (both from a picture: to check). */
export type ScanRead = { sheets: GridSheet[]; how: "text" | "ai" | "ocr"; note?: string; check?: ScanCheck };

/** What the file is: a loading list (the China team's or a client's), or the quotation sent to the client. */
export type ScanPurpose = "loading" | "quotation";

const sheet = (rows: GridCell[][]): GridSheet[] => [{ name: "Sheet1", rows }];
/** How many item lines the reader for `purpose` finds in these sheets (0: not such a table). */
function itemsInSheets(sheets: GridSheet[], purpose: ScanPurpose): number {
  if (purpose === "quotation") return readQuotationSheets(sheets)?.lines.length ?? 0;
  return sheets.reduce((n, s) => n + readLoadingSheet(s.rows).items.length, 0);
}
const itemsIn = (rows: GridCell[][], purpose: ScanPurpose) => itemsInSheets(sheet(rows), purpose);

const WHAT: Record<ScanPurpose, string> = {
  loading: "a shipment loading list (pipe fittings loaded into containers)",
  quotation: "a price quotation for pipe fittings",
};
const LINES: Record<ScanPurpose, string> = {
  loading: `- Title lines, date / container lines (e.g. "2026-10-15 MSKU1234567 FOR CUSTOMER", "箱号：... 铅封：..."), notes and totals: the whole line's text in the first cell of its row, or in the cells where it stands when it is in the table's columns.
- The headings as written (SUPPLIER, ITEMS NO., ITEMS, WT IN KGS, RMB/PCS, QTY, TOTAL KG, AMOUNT, LENGTH, LOADING CHARGES, TOTAL ...).`,
  quotation: `- The lines above the table (company, "Quotation No: ...", date, customer), notes and totals: the whole line's text in the first cell of its row, or "Quotation No" and its number in two cells.
- The headings as written (No., ITEMS, WT IN KGS, RMB/PCS or INR/PCS or Unit price, QTY, AMOUNT, NOTE / LENGTH, Actual Thickness ...).`,
};
const aiSystem = (purpose: ScanPurpose) => `You copy ${WHAT[purpose]} from a picture or a PDF into rows and cells, exactly as it is written there.
- One row per line of the document, top to bottom, the cells left to right as the document's columns are. A cell with nothing in it is "", so every value stays under its heading in every row.
${LINES[purpose]}
- Copy every word and number exactly as printed, Chinese too (标准). Do not translate, correct, round, calculate, add or leave out anything. Thousands separators may be dropped.
- Several pages or pictures: one entry in "pages" for each page or picture, in order, each copied whole as it is (its headings and totals too).`;
const AI_SCHEMA = {
  type: "object",
  properties: {
    pages: {
      type: "array",
      items: { type: "object", properties: { rows: { type: "array", items: { type: "array", items: { type: "string" } } } }, required: ["rows"] },
    },
  },
  required: ["pages"],
};

/** The AI's copy of each page / picture as rows and cells; null when the AI is not set up, fails or is cancelled. */
async function aiPages(parts: GeminiPart[], purpose: ScanPurpose, lane: GeminiLane): Promise<GridCell[][][] | null> {
  try {
    const answer = (await geminiJson(aiSystem(purpose), parts, AI_SCHEMA, AI_TIMEOUT_MS, "low", AI_TRY_MS, lane)) as { pages?: unknown } | null;
    if (!answer || !Array.isArray(answer.pages)) return null;
    let left = MAX_ROWS;
    return answer.pages.map((page) => {
      const rows = page && typeof page === "object" && Array.isArray((page as { rows?: unknown }).rows) ? ((page as { rows: unknown[] }).rows) : [];
      const out = rows.slice(0, Math.max(0, left)).map((r) => (Array.isArray(r) ? r.slice(0, MAX_COLS).map((c) => typedCell(String(c ?? ""))) : []));
      left -= out.length;
      return out;
    });
  } catch (e) {
    if (!lane.signal?.aborted) console.error(`loading file: the AI (${lane.models[0]}) could not read it:`, e instanceof Error ? e.message : e);
    return null;
  }
}

const summary = (c: CheckedRead, reads: number): ScanCheck => ({ lines: c.lines, added: c.added, doubts: c.doubts, fixed: c.fixed, reads });
/** Every line's sums checked and add up, nothing put right: no need to wait for another read. */
const clean = (c: CheckedRead) => c.lines > 0 && c.added === c.lines && !c.doubts.length && !c.fixed.length;

/**
 * The AI's read of the files: two models side by side. The first read whose lines all add up is
 * taken at once (the other is cancelled); a read with doubts waits up to SECOND_WAIT_MS for the
 * other, and the two are settled. `rows` without `check`: a read with no item table (for the
 * "no item table" message); null when the AI is not set up or both reads failed.
 */
async function aiRead(parts: GeminiPart[], purpose: ScanPurpose): Promise<{ rows: GridCell[][]; check?: ScanCheck } | null> {
  const started = Date.now();
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  type Got = { k: number; rows: GridCell[][] | null } | null;
  const pending = new Map<number, Promise<Got>>(
    AI_LANES.map((models, k) => [k, aiPages(parts, purpose, { models, signal: stop.signal }).then((pages) => ({ k, rows: pages ? withoutRepeats(pages, rowKey).flat() : null }))]),
  );
  const good: GridCell[][][] = [];
  let empty: GridCell[][] | null = null;
  let late: Promise<Got> | null = null;
  try {
    while (pending.size) {
      const got = await Promise.race(late ? [...pending.values(), late] : pending.values());
      if (!got) break;
      pending.delete(got.k);
      if (!got.rows) continue;
      if (itemsIn(got.rows, purpose) === 0) {
        empty ??= got.rows;
        continue;
      }
      good.push(got.rows);
      console.info(`loading file: read (${AI_LANES[got.k].join(" / ")}) in ${((Date.now() - started) / 1000).toFixed(1)} s`);
      if (good.length > 1) break;
      const c = checkRead(got.rows);
      if (clean(c)) return { rows: c.rows, check: summary(c, 1) };
      late = new Promise<Got>((resolve) => (timer = setTimeout(() => resolve(null), SECOND_WAIT_MS)));
    }
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
  if (good.length > 1) {
    const s = settleReads(good[0], good[1]);
    return { rows: s.rows, check: summary(s, 2) };
  }
  if (good.length) {
    const c = checkRead(good[0]);
    return { rows: c.rows, check: summary(c, 1) };
  }
  return empty ? { rows: empty } : null;
}

const cache = new Map<string, { at: number; read: ScanRead }>();
const cacheKey = (files: ScanFile[], purpose: ScanPurpose) => {
  const h = createHash("sha256").update(purpose);
  for (const f of files) h.update(createHash("sha256").update(f.buf).digest("hex"));
  return h.digest("hex");
};
/** Keeps a read that needs no second look (the PDF's own text, or an AI read without doubts). */
function remember(key: string, read: ScanRead): ScanRead {
  if (read.how === "text" || (read.how === "ai" && read.check && !read.check.doubts.length)) {
    for (const [k, v] of cache) if (Date.now() - v.at > CACHE_MS || cache.size >= CACHE_MAX) cache.delete(k);
    cache.set(key, { at: Date.now(), read });
  }
  return read;
}

/** One uploaded PDF or picture. */
export type ScanFile = { buf: Buffer; kind: "pdf" | "image"; mime: string };
type PdfDoc = Awaited<ReturnType<typeof import("unpdf").getDocumentProxy>>;

/** A picture as the AI takes it: shrunk when very large, PNG when the AI can't read its type. */
async function aiImage(f: ScanFile): Promise<{ mimeType: string; data: string }> {
  const sharp = (await import("sharp")).default;
  const meta = await sharp(f.buf)
    .metadata()
    .catch(() => null);
  if (AI_IMAGE_TYPES.has(f.mime) && !(meta && Math.max(meta.width ?? 0, meta.height ?? 0) > MAX_IMAGE_SIDE)) return { mimeType: f.mime, data: f.buf.toString("base64") };
  const png = await sharp(f.buf).rotate().resize({ width: MAX_IMAGE_SIDE, height: MAX_IMAGE_SIDE, fit: "inside", withoutEnlargement: true }).png().toBuffer();
  return { mimeType: "image/png", data: png.toString("base64") };
}

/**
 * PDFs and pictures of one loading list or quotation, read as ONE document, its pages in the
 * order given (the user, 2026-12-07: several screenshots or photos of one long list): the PDFs' own
 * text (exact) when every file is a PDF with text, else the AI's read of all of them at once, else
 * OCR page by page. Headings and the title printed again at the top of a later page are left out,
 * so a page without its own headings reads under the first page's.
 */
export async function readScanned(files: ScanFile[], purpose: ScanPurpose): Promise<ScanRead> {
  const key = cacheKey(files, purpose);
  const kept = cache.get(key);
  if (kept && Date.now() - kept.at <= CACHE_MS) return kept.read;
  return remember(key, await readFresh(files, purpose));
}

/**
 * PDFs' own tables, cell by cell, as the sheets they were printed from; null when a page is a
 * picture (a scan) or has no text: then the AI or OCR reads them all.
 */
export async function pdfSheets(pdfs: PdfDoc[], purpose: ScanPurpose): Promise<GridSheet[] | null> {
  const read = await Promise.all(pdfs.map((pdf) => readPdf(pdf)));
  if (read.some((r) => r.pictures.length || !r.pages.some((zones) => zones.length))) return null;
  return zonesToSheets(read.flatMap((r) => r.pages), purpose);
}

async function readFresh(files: ScanFile[], purpose: ScanPurpose): Promise<ScanRead> {
  const { getDocumentProxy, renderPageAsImage } = await import("unpdf");
  const pdfs = await Promise.all(files.map((f) => (f.kind === "pdf" ? getDocumentProxy(new Uint8Array(f.buf)) : Promise.resolve(null as PdfDoc | null))));

  let textRows: GridCell[][] = [];
  if (pdfs.every((p) => p != null)) {
    // The PDFs' own cells first: every value in its row and column, the title and the containers too.
    const sheets = await pdfSheets(pdfs as PdfDoc[], purpose);
    if (sheets && itemsInSheets(sheets, purpose) > 0) {
      const long = (pdfs as PdfDoc[]).find((p) => p.numPages > MAX_PDF_PAGES);
      return { sheets, how: "text", ...(long ? { note: `Only the first ${MAX_PDF_PAGES} of ${long.numPages} pages were read.` } : {}) };
    }
    // Else the columns from where the words stand.
    const perFile = await Promise.all(pdfs.map((p) => pdfPages(p!)));
    // A PDF without text (a scan) would leave its lines out: then the AI or OCR reads them all.
    if (perFile.every((pages) => pages.some((lines) => lines.length > 0))) {
      textRows = pagesToGrid(withoutRepeats(perFile.flat(), lineKey));
      if (itemsIn(textRows, purpose) > 0) return { sheets: sheet(textRows), how: "text" };
    }
  }

  // The AI: every file at once, so a page without headings reads under the first page's (one
  // question with all the pictures was twice as quick as one per picture: 6 s against 12.8 s).
  const what = purpose === "loading" ? "loading list" : "quotation";
  const parts: GeminiPart[] = [{ text: files.length > 1 ? `The ${what} is attached: ${files.length} files (pages / pictures) in order.` : `The ${what} is attached.` }];
  for (const f of files) parts.push({ inlineData: f.kind === "pdf" ? { mimeType: "application/pdf", data: f.buf.toString("base64") } : await aiImage(f) });
  const inline = parts.reduce((n, p) => n + ("inlineData" in p ? p.inlineData.data.length : 0), 0);
  const read = inline <= MAX_AI_BYTES ? await aiRead(parts, purpose) : null;
  if (read?.check) return { sheets: sheet(read.rows), how: "ai", check: read.check };
  const ai = read?.rows ?? null;

  // OCR, page by page (it keeps the read that finds the most table lines).
  const judge = (l: Box[][]) => {
    const grid = linesToGrid(l, OCR_GAP);
    return itemsIn(grid, purpose) * 100 + grid.filter((r) => r.filter((v) => v != null && v !== "").length >= 3).length;
  };
  const pages: Box[][][] = [];
  let left = false;
  for (const [i, f] of files.entries()) {
    const pdf = pdfs[i];
    const count = pdf ? pdf.numPages : 1;
    for (let p = 1; p <= count; p++) {
      if (pages.length >= MAX_SCANNED_PAGES) {
        left = true;
        break;
      }
      const picture = pdf ? Buffer.from(await renderPageAsImage(pdf, p, { canvasImport: () => import("@napi-rs/canvas"), scale: 3 })) : f.buf;
      pages.push((await ocrImage(picture, judge)).lines);
    }
  }
  const ocrCheck = checkRead(fixLostDecimals(pagesToGrid(withoutRepeats(pages, lineKey), OCR_GAP).map((row) => row.map((v) => (typeof v === "string" ? ocrFix(v) : v)))));
  const ocrRows = ocrCheck.rows;
  const busy = read == null && Boolean(process.env.GEMINI_API_KEY?.trim()) ? "The AI could not be reached, so the text reader was used: check every number." : "";
  const note = [busy, left ? `Only the first ${MAX_SCANNED_PAGES} pages / pictures were read.` : ""].filter(Boolean).join(" ") || undefined;
  if (itemsIn(ocrRows, purpose) > 0) return { sheets: sheet(ocrRows), how: "ocr", note, check: summary(ocrCheck, 0) };
  // Nothing found: what was read, for the "no item table" message.
  if (ai?.length) return { sheets: sheet(ai), how: "ai" };
  if (textRows.length) return { sheets: sheet(textRows), how: "text" };
  return { sheets: sheet(ocrRows), how: "ocr", note };
}
