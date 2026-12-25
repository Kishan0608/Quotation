import "server-only";
import type { PickerItem } from "@/lib/inventory/types";
import { copyPages } from "./ai-copy";
import { AI_MODELS, AI_RESPONSE_SCHEMA, buildCatalog, resolveRequests, systemInstruction, textRequests } from "./ai-prompt";
import { aiAnswerSchema, resolveRows, toImportRows, type AiLine } from "./ai-rows";
import { excelRows, extractCandidates, IMPORT_MAX_ROWS, type Extracted, type ImportKind } from "./extract";
import { geminiJson, type GeminiLane, type GeminiPart } from "./gemini";
import { matchCandidates, type ImportRow } from "./match";
import type { ImportCandidate } from "./parse-lines";
import { alignRows, settleRows } from "./two-reads";

/**
 * The whole AI read, retries included; after that the standard reader takes over. Text and tables
 * get longer (the standard reader is instant for them); a PDF or photo leaves time for OCR.
 */
const TIMEOUT_MS = { text: 95_000, scan: 75_000 };
/** When the file's own lines are read, how long the second reading of it is waited for. */
const SECOND_WAIT_MS = 35_000;
// Two parts at a time: the free tier allows 15 requests a minute (see gemini-limit.ts).
const PARALLEL_REQUESTS = 2;
const MAX_LINES = 1_000;
const MAX_LINE_CHARS = 500;
/** About 500k tokens: an inventory too big for one request is left to the standard reader. */
const MAX_PROMPT_CHARS = 2_000_000;
/** Pictures larger than this (pixels per side) are shrunk, to stay well within the request size. */
const MAX_IMAGE_SIDE = 3_000;
/** Pictures Gemini reads as they are; others (BMP, GIF, TIFF) are sent as PNG. */
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/heic", "image/heif"]);
/**
 * A scan is read twice, by other models (the user's, in their order): one copies its cells for the
 * reader's own rules, the other names the items asked for. Each goes on with its Lite model when its
 * Flash model is busy or hangs.
 */
const COPY_MODELS = [AI_MODELS[0], AI_MODELS[2]];
const READ_MODELS = [AI_MODELS[1], AI_MODELS[3]];

/** What the reading came to, for the import window: `ok` = something in the file (or a second reading) proves it. */
export type ReadCheck = { ok: boolean; text: string };
/** `ai`: the AI took part (false: the standard reader's lines, with no AI answer needed or to be had). */
export type ImportRead = { rows: ImportRow[]; text: string; note?: string; ai: boolean; check?: ReadCheck };

type Own = Extracted & { rows: ImportRow[] };

/** The reader's own lines of a file (its text; a picture's cells as copied), matched to the inventory; null when it finds none. */
async function ownRead(buf: Buffer, kind: ImportKind, inventory: PickerItem[], copy: (pages: number[], count: number) => Promise<string[][][] | null>): Promise<Own | null> {
  const judge = (c: ImportCandidate[]) => matchCandidates(c, inventory).reduce((s, r) => s + (r.status === "matched" ? 2 : r.status === "check" ? 1 : 0), 0);
  const read = await extractCandidates(buf, kind, judge, { ocr: false, copy });
  if (read.ocr || !read.candidates.length) return null;
  return { ...read, rows: matchCandidates(read.candidates, inventory) };
}

/** A line as the AI is given it: the item as written, then its length and the customer's note. */
const describeRow = (r: ImportRow) => [r.text, r.length ? `length: ${r.length}` : "", r.note ? `note: ${r.note}` : ""].filter(Boolean).join(" | ");

const cleanLines = (lines: string[]) =>
  lines
    .map((l) => l.replace(/\t/g, " | ").replace(/\s+/g, " ").trim().slice(0, MAX_LINE_CHARS))
    .filter((l) => /[a-z0-9]/i.test(l.replace(/\|/g, "")))
    .slice(0, MAX_LINES);

/** A PDF or picture as the AI takes it. */
async function filePart(buf: Buffer, kind: ImportKind, mime: string): Promise<GeminiPart> {
  let type = kind === "pdf" ? "application/pdf" : mime;
  let data = buf;
  if (kind === "image" && !IMAGE_TYPES.has(type)) {
    const sharp = (await import("sharp")).default;
    data = await sharp(buf).resize({ width: MAX_IMAGE_SIDE, height: MAX_IMAGE_SIDE, fit: "inside", withoutEnlargement: true }).png().toBuffer();
    type = "image/png";
  }
  return { inlineData: { mimeType: type, data: data.toString("base64") } };
}

/** The document as requests to the AI: text is split into parts, a PDF or picture goes whole. */
async function documentRequests(buf: Buffer, kind: ImportKind, file: () => Promise<GeminiPart>): Promise<GeminiPart[][]> {
  if (kind === "pdf" || kind === "image") return [[{ text: "The customer's document is attached." }, await file()]];
  const lines = kind === "excel" ? (await excelRows(buf)).map((r) => r.map((c) => c.trim()).join(" | ")) : buf.toString("utf8").split(/\r?\n/);
  return textRequests(cleanLines(lines)).map((t) => [{ text: t }]);
}

/**
 * Runs `fn` over `items`, a few at a time, keeping their order. The first failure stops the rest
 * (their requests are cancelled): one unread part means the AI's reading is not used at all.
 */
async function inParallel<T, R>(items: T[], limit: number, signal: AbortSignal, fn: (item: T, signal: AbortSignal) => Promise<R>): Promise<R[]> {
  const stop = new AbortController();
  const both = AbortSignal.any([signal, stop.signal]);
  const out: R[] = new Array(items.length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < items.length && !both.aborted) {
      const i = next++;
      out[i] = await fn(items[i], both);
      done++;
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  } catch (e) {
    stop.abort();
    throw e;
  }
  if (done < items.length) throw new Error("The AI read was stopped (time limit).");
  return out;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const count = (n: number) => n.toLocaleString("en-US");

/**
 * What a reading came to: the file's own total against the quantities, else whether two readings
 * agree. Nothing to say about a file whose table is known and that has no total. `differs`: the lines
 * two readings differ on (null: it was read once).
 */
export function readCheck(read: Pick<Extracted, "sum" | "sure" | "copied"> & { rows: ImportRow[] }, differs: number | null): ReadCheck | undefined {
  const pieces = read.rows.reduce((n, r) => n + (r.qty ?? 0), 0);
  const sum = read.sum && read.sum.file !== read.sum.read && read.sum.file === pieces ? { file: pieces, read: pieces } : read.sum;
  if (sum && sum.file === sum.read) return { ok: true, text: `The quantities add up to the file's own total: ${count(sum.file)} pcs.` };
  if (sum) {
    const again = differs === 0 ? " Two readings agree on every line, so the total in the file may be wrong." : " Check the quantities: one may be wrong, or a line missing.";
    return { ok: false, text: `The quantities read add up to ${count(sum.read)} pcs, but the file's own total says ${count(sum.file)}.${again}` };
  }
  if (differs === 0) return { ok: true, text: "Read twice: both readings are the same." };
  if (differs) return { ok: false, text: `Read twice: ${differs === 1 ? "1 line differs" : `${differs} lines differ`} between the two readings, shown in red with both values.` };
  if (read.copied) return { ok: false, text: "This is a picture, read only once: compare the quantities with it." };
  return read.sure ? undefined : { ok: false, text: "The file has no table with clear headings: compare the lines with it." };
}

/**
 * Reads an enquiry and matches it to the inventory, the AI (Gemini) helping. Null when the AI is not
 * set up, or nothing could be read with it: the caller then reads the file without it.
 *
 * - A file with text and a table the reader knows: its own lines, exact; the AI only matches the
 *   items it could not match for sure. It can't change what the customer wrote.
 * - A scan or a photo: the AI copies its cells for the same reader, and another model reads it on its
 *   own; what the two differ on is red (two-reads.ts).
 * - A file whose table isn't clear, or whose quantities don't add up to its own total: read a second
 *   time by the AI as a whole, and settled the same way.
 */
export async function readWithAi(buf: Buffer, kind: ImportKind, mime: string, inventory: PickerItem[]): Promise<ImportRead | null> {
  if (!process.env.GEMINI_API_KEY?.trim() || !inventory.length) return null;
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const catalog = buildCatalog(inventory);
    const system = systemInstruction(catalog);
    if (system.length > MAX_PROMPT_CHARS) return null;
    const timeout = kind === "pdf" || kind === "image" ? TIMEOUT_MS.scan : TIMEOUT_MS.text;
    const ask = async (parts: GeminiPart[], signal: AbortSignal, models: string[] = []): Promise<AiLine[]> =>
      // "low" gave different verdicts for the same line from run to run; "medium" was steady.
      aiAnswerSchema.parse(await geminiJson(system, parts, AI_RESPONSE_SCHEMA, timeout, "medium", undefined, { models, signal })).lines;

    let attached: Promise<GeminiPart> | null = null;
    const file = () => (attached ??= filePart(buf, kind, mime));
    /** The AI's own reading of the whole document, asked for once; null when it fails. */
    let second: Promise<AiLine[] | null> | null = null;
    const readWhole = (lane: GeminiLane = { models: [] }) =>
      (second ??= documentRequests(buf, kind, file)
        .then((requests) => inParallel(requests, PARALLEL_REQUESTS, stop.signal, (parts, signal) => ask(parts, signal, lane.models)))
        .then((parts) => parts.flat().slice(0, IMPORT_MAX_ROWS + 1))
        .catch((e) => {
          if (!stop.signal.aborted) console.error("import: the AI could not read the document:", message(e));
          return null;
        }));

    const own = await ownRead(buf, kind, inventory, async (pages, all) => {
      // A picture: both readings at once, side by side.
      void readWhole({ models: READ_MODELS });
      return copyPages(await file(), pages, all, { models: COPY_MODELS, signal: stop.signal }, timeout);
    }).catch((e) => {
      console.error("import: the file could not be read as text:", message(e));
      return null;
    });

    const adds = own?.sum && own.sum.file === own.sum.read;
    const clear = own && own.sure && !own.missed?.length && (!own.sum || adds) && (!own.copied || adds);
    if (own && clear) {
      const reds = own.rows.flatMap((r, i) => (r.status === "matched" ? [] : [i]));
      const done = (rows: ImportRow[], ai: boolean): ImportRead => ({ rows, text: own.text, note: own.note, ai, check: readCheck({ ...own, rows }, null) });
      if (!reds.length) return done(own.rows, Boolean(own.copied));
      if (!own.copied) {
        try {
          const requests = resolveRequests(reds.map((i) => `${i + 1}: ${describeRow(own.rows[i])}`)).map((t): GeminiPart[] => [{ text: t }]);
          const answers = (await inParallel(requests, PARALLEL_REQUESTS, stop.signal, (parts, signal) => ask(parts, signal))).flat();
          return done(resolveRows(own.rows, answers, catalog), true);
        } catch (e) {
          console.error("import: AI matching failed, the standard reader's lines are used:", message(e));
          return done(own.rows, false);
        }
      }
    }

    // The second reading: waited for as long as it takes when it is the only one.
    const waited = own ? new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), SECOND_WAIT_MS))) : null;
    const answer = (await (waited ? Promise.race([readWhole(), waited]) : readWhole())) ?? [];
    const kept = answer.slice(0, IMPORT_MAX_ROWS);
    const note = [own?.note, answer.length > kept.length ? `Only the first ${IMPORT_MAX_ROWS} items were read.` : ""].filter(Boolean).join(" ") || undefined;
    const theirs = toImportRows(kept, catalog);
    if (!own) {
      if (!theirs.length) return null;
      const text = kept.map((l) => (l.qty != null ? `${l.source}  ${l.qty}` : l.source)).join("\n");
      return { rows: theirs, text, note, ai: true, check: readCheck({ rows: theirs, copied: kind === "pdf" || kind === "image" ? 1 : 0 }, null) };
    }
    if (!theirs.length) return { rows: own.rows, text: own.text, note, ai: Boolean(own.copied), check: readCheck(own, null) };

    // The AI's picks for the lines both have, checked against what this reader read on them.
    const pairs = alignRows(own.rows, theirs);
    const mine = resolveRows(own.rows, pairs.flatMap((p) => (p.a != null && p.b != null ? [{ ...kept[p.b], line: p.a + 1 }] : [])), catalog);
    // The reader that knows the table goes first; for a letter or a chat, the AI.
    const settled = own.table ? settleRows(mine, theirs, pairs, own.sum?.file) : settleRows(theirs, mine, pairs.map((p) => ({ a: p.b, b: p.a })), own.sum?.file);
    return { rows: settled.rows, text: own.text, note, ai: true, check: readCheck({ ...own, rows: settled.rows }, settled.differs) };
  } catch (e) {
    console.error("import: AI reader failed, the standard reader is used:", message(e));
    return null;
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}
