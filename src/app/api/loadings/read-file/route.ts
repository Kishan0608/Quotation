import { NextResponse, type NextRequest } from "next/server";
import { authorize } from "@/lib/auth/dal";
import { IMPORT_MAX_BYTES } from "@/lib/import/extract";
import { loadingFileKind } from "@/lib/loading/file-formats";
import { readScanned, type ScanFile, type ScanPurpose, type ScanRead } from "@/lib/loading/read-scan";

export const dynamic = "force-dynamic";
// The AI read (up to 100 s when Google is busy) and, when it fails, OCR of photos or a scanned PDF
// (page by page) can take a while.
export const maxDuration = 240;

const NO_STORE = { "Cache-Control": "private, no-store" };
/** Files in one upload, and their size together (next.config.ts lets the proxy take 32 MB). */
const SCAN_MAX_FILES = 12;
const SCAN_MAX_TOTAL = 30 * 1024 * 1024;

/**
 * Reads a loading list or a quotation sent as PDFs or pictures (photos, screenshots, scans) into
 * rows and cells, for the loading page's "China loading file" and "Add quotation" uploads. Several
 * files are one document, pages in the order sent. Excel, .ods and CSV files are read in the
 * browser; this route only reads what needs the server (PDF text, the AI, OCR). Nothing is saved.
 */
export async function POST(request: NextRequest) {
  const auth = await authorize();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: 401, headers: NO_STORE });

  let files: File[] = [];
  let purpose: ScanPurpose = "loading";
  try {
    const form = await request.formData();
    files = form.getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
    if (form.get("purpose") === "quotation") purpose = "quotation";
  } catch {
    return NextResponse.json({ error: "Could not read the upload." }, { status: 400, headers: NO_STORE });
  }
  if (!files.length) return NextResponse.json({ error: "Choose a file to read." }, { status: 400, headers: NO_STORE });
  if (files.length > SCAN_MAX_FILES) return NextResponse.json({ error: `Send at most ${SCAN_MAX_FILES} PDFs / pictures at once.` }, { status: 413, headers: NO_STORE });
  const big = files.find((f) => f.size > IMPORT_MAX_BYTES);
  if (big) return NextResponse.json({ error: `${big.name} is larger than 10 MB.` }, { status: 413, headers: NO_STORE });
  if (files.reduce((n, f) => n + f.size, 0) > SCAN_MAX_TOTAL) return NextResponse.json({ error: "The files are larger than 30 MB together." }, { status: 413, headers: NO_STORE });
  const kinds = files.map((f) => loadingFileKind(f.name, f.type));
  if (kinds.some((k) => k !== "pdf" && k !== "image")) {
    return NextResponse.json({ error: "Only PDFs and pictures are read here." }, { status: 415, headers: NO_STORE });
  }

  const scans: ScanFile[] = await Promise.all(files.map(async (f, i) => ({ buf: Buffer.from(await f.arrayBuffer()), kind: kinds[i] as "pdf" | "image", mime: f.type })));
  let read: ScanRead;
  try {
    read = await readScanned(scans, purpose);
  } catch (e) {
    console.error("loading file: could not read", e);
    const what = files.length > 1 ? "These files" : kinds[0] === "pdf" ? "This PDF" : "This picture";
    return NextResponse.json({ error: `${what} could not be read. Check that ${files.length > 1 ? "they aren't" : "it isn't"} damaged or password-protected.` }, { status: 422, headers: NO_STORE });
  }
  return NextResponse.json(read, { headers: NO_STORE });
}
