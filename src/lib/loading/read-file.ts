import type { Workbook } from "exceljs";
import { loadXlsx } from "../excel-load";
import { decodeText, gridToWorkbook, loadingFileKind, parseDelimited, readOds, typedCell, type GridCell, type GridSheet, type LoadingFileKind } from "./file-formats";
import type { ScanCheck } from "./scan-check";

/** What the file is: a loading list (the China team's or a client's), or the quotation sent to the client. */
export type FilePurpose = "loading" | "quotation";

/**
 * A loading file read into an Excel workbook. `how`: "file" (an Excel / .ods / CSV file's own
 * cells), "text" (a PDF's own text), "ai" or "ocr" (read from a picture: the numbers are to check).
 */
export type LoadingFileRead = {
  wb: Workbook;
  how: "file" | "text" | "ai" | "ocr";
  note?: string;
  /** A read from a picture: what its sums came to (all add up, put right, lines to check). */
  check?: ScanCheck;
  /** The files it came from, and how to name them in a message ("FPP290.xlsx", "the PDF", "the 3 pictures"). */
  names: string[];
  label: string;
};

/** Several files read: what could be read (in the order given), and each file that could not, with why. */
export type LoadingFilesRead = { reads: LoadingFileRead[]; failed: { name: string; why: string }[] };

/** A file the panel can't read; its message is for the user. */
export class LoadingFileError extends Error {
  override name = "LoadingFileError";
}

const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** PDFs / pictures in one upload, and their size together (the server's limits). */
const MAX_SCANS = 12;
const MAX_SCAN_TOTAL = 30 * 1024 * 1024;
/** Photos larger than this are made smaller (at most SHRINK_SIDE pixels a side) before they are sent. */
const SHRINK_FROM = 1.5 * 1024 * 1024;
const SHRINK_SIDE = 3_000;

const startsWith = (buf: ArrayBuffer, bytes: number[]) => {
  const b = new Uint8Array(buf, 0, Math.min(bytes.length, buf.byteLength));
  return b.length === bytes.length && bytes.every((x, i) => b[i] === x);
};
const isZip = (buf: ArrayBuffer) => startsWith(buf, [0x50, 0x4b]);
const isOle = (buf: ArrayBuffer) => startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0]);

/**
 * The tables of an HTML page, as sheets: many programs (ERP and web exports) save "Excel" files
 * that are HTML tables named .xls. Merged cells (colspan / rowspan) keep their place.
 */
function htmlSheets(html: string): GridSheet[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const sheets: GridSheet[] = [];
  doc.querySelectorAll("table").forEach((table, t) => {
    const rows: GridCell[][] = [];
    const merges: GridSheet["merges"] = [];
    const taken: boolean[][] = [];
    Array.from(table.rows).forEach((tr, r) => {
      rows[r] ??= [];
      let c = 0;
      for (const cell of Array.from(tr.cells)) {
        while (taken[r]?.[c]) c++;
        const text = (cell.innerText || cell.textContent || "").replace(/\u00a0/g, " ").trim();
        rows[r][c] = text.includes("\n") ? text : typedCell(text);
        const across = Math.max(1, cell.colSpan || 1);
        const down = Math.max(1, cell.rowSpan || 1);
        for (let dr = 0; dr < down; dr++) for (let dc = 0; dc < across; dc++) (taken[r + dr] ??= [])[c + dc] = true;
        if (across > 1 || down > 1) merges.push([r, c, r + down - 1, c + across - 1]);
        c += across;
      }
    });
    if (rows.some((r) => r.some((v) => v != null && v !== ""))) sheets.push({ name: `Sheet${t + 1}`, rows: Array.from(rows, (r) => Array.from(r ?? [], (v) => v ?? null)), merges });
  });
  return sheets;
}

/** A text file's cells: CSV / TSV / text copied out of Excel, or an HTML table saved as .xls. */
function textSheets(buf: ArrayBuffer, name: string): GridSheet[] {
  const text = decodeText(new Uint8Array(buf));
  if (/<table[\s>]/i.test(text)) {
    const html = htmlSheets(text);
    if (html.length) return html;
  }
  return [{ name: name.replace(/\.[^.]+$/, "") || "Sheet1", rows: parseDelimited(text) }];
}

const isScan = (k: LoadingFileKind | null): k is "pdf" | "image" => k === "pdf" || k === "image";
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "the PDF", "the picture", "the 3 pictures", "the 2 PDFs and 1 picture". */
function scanLabel(kinds: ("pdf" | "image")[]): string {
  if (kinds.length === 1) return kinds[0] === "pdf" ? "the PDF" : "the picture";
  const pdfs = kinds.filter((k) => k === "pdf").length;
  const pictures = kinds.length - pdfs;
  return `the ${[pdfs ? plural(pdfs, "PDF") : "", pictures ? plural(pictures, "picture") : ""].filter(Boolean).join(" and ")}`;
}

/** A large photo made smaller for sending (the server reads up to 3,000 pixels a side anyway). */
async function smaller(file: File): Promise<File> {
  if (file.size < SHRINK_FROM || typeof createImageBitmap !== "function" || typeof OffscreenCanvas === "undefined") return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, SHRINK_SIDE / Math.max(bmp.width, bmp.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * scale)), Math.max(1, Math.round(bmp.height * scale)));
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
    return blob.size < file.size ? new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "picture"}.jpg`, { type: "image/jpeg" }) : file;
  } catch {
    // A type the browser can't open (HEIC): sent as it is.
    return file;
  }
}

/** PDFs and pictures, read on the server as ONE document, pages in order (the PDFs' text, else the AI, else OCR). */
async function readScans(files: File[], kinds: ("pdf" | "image")[], purpose: FilePurpose, ExcelJS: ExcelJsModule): Promise<LoadingFileRead> {
  if (files.length > MAX_SCANS) throw new LoadingFileError(`Send at most ${MAX_SCANS} PDFs / pictures at once.`);
  const ready = await Promise.all(files.map((f, i) => (kinds[i] === "image" ? smaller(f) : f)));
  const big = ready.find((f) => f.size > MAX_FILE_BYTES);
  if (big) throw new LoadingFileError(`${big.name || "The picture"} is larger than 10 MB.`);
  if (ready.reduce((n, f) => n + f.size, 0) > MAX_SCAN_TOTAL) throw new LoadingFileError("The PDFs / pictures are larger than 30 MB together: send fewer at a time.");
  const form = new FormData();
  for (const f of ready) form.append("file", f);
  form.set("purpose", purpose);
  let res: Response;
  try {
    res = await fetch("/api/loadings/read-file", { method: "POST", body: form });
  } catch {
    throw new LoadingFileError("The file could not be sent. Check the connection and try again.");
  }
  const body = (await res.json().catch(() => null)) as { sheets?: GridSheet[]; how?: "text" | "ai" | "ocr"; note?: string; check?: ScanCheck; error?: string } | null;
  if (!res.ok || !body?.sheets) throw new LoadingFileError(body?.error || "This file could not be read.");
  return { wb: gridToWorkbook(ExcelJS, body.sheets), how: body.how ?? "ocr", note: body.note, check: body.check, names: files.map((f) => f.name), label: scanLabel(kinds) };
}

type ExcelJsModule = { Workbook: new () => Workbook };

/** An Excel, .ods, CSV or text file, read in the browser. */
async function readSheetFile(file: File, kind: LoadingFileKind, ExcelJS: ExcelJsModule): Promise<LoadingFileRead> {
  const done = (wb: Workbook): LoadingFileRead => ({ wb, how: "file", names: [file.name], label: file.name });
  if (file.size > 5 * MAX_FILE_BYTES) throw new LoadingFileError("The file is larger than 50 MB.");
  const buf = await file.arrayBuffer();
  if (!buf.byteLength) throw new LoadingFileError("The file is empty.");
  let sheets: GridSheet[];
  if (kind === "excel" && (isZip(buf) || isOle(buf))) {
    try {
      return done(await loadXlsx(ExcelJS, buf));
    } catch (e) {
      // An .ods named .xlsx (saved by LibreOffice / WPS under the wrong name).
      if (!isZip(buf)) throw e;
      sheets = await readOds(buf).catch(() => {
        throw e;
      });
    }
  } else if (kind === "ods") {
    sheets = await readOds(buf);
  } else {
    // CSV / text, or an "Excel" file that is really text (an HTML table or CSV named .xls).
    sheets = textSheets(buf, file.name);
  }
  if (!sheets.some((s) => s.rows.length)) throw new LoadingFileError("The file has no cells with text.");
  return done(gridToWorkbook(ExcelJS, sheets));
}

const whyNot = (e: unknown) => (e instanceof LoadingFileError ? e.message : "It could not be read: check that it isn't damaged or password-protected.");

/**
 * Loading files, one or several at once (the user, 2026-12-07), each as an Excel workbook for the
 * loading readers: Excel (.xlsx, .xlsm, .xls), OpenDocument (.ods), CSV / TSV / text, an HTML table
 * saved as .xls, PDFs and pictures (photos, screenshots, scans). All the PDFs and pictures make
 * ONE workbook (pages of one list); every other file makes its own. A file that can't be read is
 * listed in `failed` and the others go on; throws LoadingFileError when none can be read.
 */
export async function readLoadingFiles(files: File[], purpose: FilePurpose): Promise<LoadingFilesRead> {
  const kinds = files.map((f) => loadingFileKind(f.name, f.type));
  const failed: LoadingFilesRead["failed"] = [];
  const { default: ExcelJS } = await import("exceljs");
  const scanAt = kinds.findIndex(isScan);
  const scanKinds = kinds.filter(isScan);
  const jobs = files.map((f, i): Promise<LoadingFileRead> | null => {
    const kind = kinds[i];
    if (!kind) return null;
    if (isScan(kind)) return i === scanAt ? readScans(files.filter((_, j) => isScan(kinds[j])), scanKinds, purpose, ExcelJS) : null;
    return readSheetFile(f, kind, ExcelJS);
  });
  const settled = await Promise.allSettled(jobs.map((j) => j ?? Promise.resolve(null)));
  const reads: LoadingFileRead[] = [];
  settled.forEach((s, i) => {
    if (!kinds[i]) failed.push({ name: files[i].name, why: "This kind of file isn't read here. Use Excel (.xlsx / .xls), .ods, CSV, PDF or a photo / screenshot." });
    else if (!jobs[i]) return;
    else if (s.status === "fulfilled" && s.value) reads.push(s.value);
    else failed.push({ name: isScan(kinds[i]) ? scanLabel(scanKinds) : files[i].name, why: whyNot(s.status === "rejected" ? s.reason : null) });
  });
  if (!reads.length) {
    const why = failed.length === 1 ? failed[0].why : `None of the files could be read. ${failed.map((f) => `${f.name}: ${f.why}`).join(" ")}`;
    throw new LoadingFileError(why || "Choose a file to read.");
  }
  return { reads, failed };
}
