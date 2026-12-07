import type { Workbook, Worksheet } from "exceljs";

const END_OF_CHAIN = 0xfffffffe;
const FREE_SECT = 0xffffffff;
const ERR_TEXT: Record<number, string> = {
  0x00: "#NULL!",
  0x07: "#DIV/0!",
  0x0f: "#VALUE!",
  0x17: "#REF!",
  0x1d: "#NAME?",
  0x24: "#NUM!",
  0x2a: "#N/A",
};
const BUILTIN_DATE_FMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

function isDateFormat(numFmtId: number, custom?: string): boolean {
  if (BUILTIN_DATE_FMTS.has(numFmtId)) return true;
  if (!custom) return false;
  const cleaned = custom.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
  return /[ymd]|年|月|日/i.test(cleaned);
}

function excelSerialToDate(serial: number, date1904: boolean): Date {
  const s1900 = date1904 ? serial + 1462 : serial;
  const days = s1900 > 59 ? s1900 - 1 : s1900;
  return new Date(Math.round((days - 25568) * 86400 * 1000));
}

function decodeText(bytes: Uint8Array, encoding: string): string {
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return new TextDecoder("latin1").decode(bytes);
  }
}

function codepageEncoding(cp: number): string {
  switch (cp) {
    case 936:
      return "gbk";
    case 950:
      return "big5";
    case 932:
      return "shift_jis";
    case 949:
      return "euc-kr";
    case 1200:
      return "utf-16le";
    case 65001:
      return "utf-8";
    default:
      return "windows-1252";
  }
}

const rkScratch = new DataView(new ArrayBuffer(8));
function decodeRk(rk: number): number {
  let val: number;
  if (rk & 2) {
    val = (rk | 0) >> 2;
  } else {
    rkScratch.setUint32(0, 0, true);
    rkScratch.setUint32(4, (rk & 0xfffffffc) >>> 0, true);
    val = rkScratch.getFloat64(0, true);
  }
  return rk & 1 ? val / 100 : val;
}

/** Extracts the "Workbook" (or BIFF5 "Book") stream from an OLE2 Compound File Binary (.xls). */
function extractWorkbookStream(data: ArrayBuffer): Uint8Array {
  const bytes = new Uint8Array(data);
  const dv = new DataView(data);
  if (bytes.length < 512) throw new Error("Invalid .xls file.");

  const sectorSize = 1 << dv.getUint16(30, true);
  const miniSectorSize = 1 << dv.getUint16(32, true);
  const numFat = dv.getUint32(44, true);
  const firstDir = dv.getUint32(48, true);
  const miniCutoff = dv.getUint32(56, true) || 4096;
  const firstMiniFat = dv.getUint32(60, true);
  const firstDifat = dv.getUint32(68, true);
  const numDifat = dv.getUint32(72, true);

  const sectorOffset = (s: number) => (s + 1) * sectorSize;
  const fatSectors: number[] = [];
  for (let i = 0; i < 109 && fatSectors.length < numFat; i++) {
    const s = dv.getUint32(76 + i * 4, true);
    if (s >= 0xfffffffc) break;
    fatSectors.push(s);
  }
  let difat = firstDifat;
  for (let d = 0; d < numDifat && difat < 0xfffffffc && fatSectors.length < numFat; d++) {
    const base = sectorOffset(difat);
    const per = sectorSize / 4 - 1;
    for (let i = 0; i < per && fatSectors.length < numFat; i++) {
      const s = dv.getUint32(base + i * 4, true);
      if (s === FREE_SECT || s >= 0xfffffffc) break;
      fatSectors.push(s);
    }
    difat = dv.getUint32(base + per * 4, true);
  }

  const fat = new Uint32Array(fatSectors.length * (sectorSize / 4));
  let fi = 0;
  for (const s of fatSectors) {
    const base = sectorOffset(s);
    for (let j = 0; j < sectorSize && base + j + 4 <= bytes.length; j += 4) {
      fat[fi++] = dv.getUint32(base + j, true);
    }
  }

  const readChain = (start: number, maxLen?: number): Uint8Array => {
    const parts: Uint8Array[] = [];
    const seen = new Set<number>();
    let total = 0;
    let s = start;
    while (s < 0xfffffff0 && s < fat.length && !seen.has(s)) {
      seen.add(s);
      const off = sectorOffset(s);
      if (off >= bytes.length) break;
      const chunk = bytes.subarray(off, Math.min(off + sectorSize, bytes.length));
      parts.push(chunk);
      total += chunk.length;
      if (maxLen != null && total >= maxLen) break;
      s = fat[s] ?? END_OF_CHAIN;
    }
    const len = maxLen != null ? Math.min(total, maxLen) : total;
    const out = new Uint8Array(len);
    let pos = 0;
    for (const p of parts) {
      const take = Math.min(p.length, len - pos);
      if (take <= 0) break;
      out.set(p.subarray(0, take), pos);
      pos += take;
    }
    return out;
  };

  const dir = readChain(firstDir);
  const dirDv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  let rootStart = FREE_SECT;
  let rootSize = 0;
  let target: { name: string; start: number; size: number } | null = null;

  for (let off = 0; off + 128 <= dir.length; off += 128) {
    const type = dir[off + 66];
    if (type !== 2 && type !== 5) continue;
    const nameBytes = Math.max(0, Math.min(62, dirDv.getUint16(off + 64, true) - 2));
    const name = decodeText(dir.subarray(off, off + nameBytes), "utf-16le").replace(/\0/g, "");
    const start = dirDv.getUint32(off + 116, true);
    const size = dirDv.getUint32(off + 120, true);
    if (type === 5) {
      rootStart = start;
      rootSize = size;
    } else if (/^(workbook|book)$/i.test(name)) {
      if (!target || name.toLowerCase() === "workbook") target = { name, start, size };
    }
  }

  if (!target) throw new Error("No Workbook stream found in .xls file.");
  if (target.size >= miniCutoff || firstMiniFat >= 0xfffffffc || rootStart >= 0xfffffffc) {
    return readChain(target.start, target.size);
  }

  const miniStream = readChain(rootStart, rootSize);
  const miniFatBuf = readChain(firstMiniFat);
  const miniFatDv = new DataView(miniFatBuf.buffer, miniFatBuf.byteOffset, miniFatBuf.byteLength);
  const miniFatLen = Math.floor(miniFatBuf.length / 4);
  const out = new Uint8Array(target.size);
  const seen = new Set<number>();
  let s = target.start;
  let pos = 0;
  while (s < 0xfffffff0 && s < miniFatLen && pos < target.size && !seen.has(s)) {
    seen.add(s);
    const off = s * miniSectorSize;
    const take = Math.min(miniSectorSize, target.size - pos, miniStream.length - off);
    if (take <= 0) break;
    out.set(miniStream.subarray(off, off + take), pos);
    pos += take;
    s = miniFatDv.getUint32(s * 4, true);
  }
  return out;
}

type BiffRecord = { op: number; off: number; chunks: Uint8Array[] };

function splitRecords(stream: Uint8Array): BiffRecord[] {
  const dv = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  const out: BiffRecord[] = [];
  let pos = 0;
  while (pos + 4 <= stream.length) {
    const off = pos;
    const op = dv.getUint16(pos, true);
    const len = dv.getUint16(pos + 2, true);
    pos += 4;
    const end = Math.min(pos + len, stream.length);
    const chunk = stream.subarray(pos, end);
    pos = end;
    if (op === 0x003c && out.length) out[out.length - 1].chunks.push(chunk);
    else out.push({ op, off, chunks: [chunk] });
  }
  return out;
}

/** Cursor across a BIFF record + any trailing CONTINUE (0x003C) chunks. */
class ChunkReader {
  private ci = 0;
  private pos = 0;
  constructor(private readonly chunks: Uint8Array[]) {}

  private ensureChunk(): boolean {
    while (this.ci < this.chunks.length && this.pos >= this.chunks[this.ci].length) {
      this.ci++;
      this.pos = 0;
    }
    return this.ci < this.chunks.length;
  }

  get hasMore(): boolean {
    return this.ensureChunk();
  }

  u8(): number {
    if (!this.ensureChunk()) return 0;
    return this.chunks[this.ci][this.pos++];
  }

  u16(): number {
    return this.u8() | (this.u8() << 8);
  }

  u32(): number {
    return (this.u8() | (this.u8() << 8) | (this.u8() << 16) | (this.u8() << 24)) >>> 0;
  }

  readRaw(n: number): Uint8Array {
    const out = new Uint8Array(n);
    let at = 0;
    while (at < n && this.ensureChunk()) {
      const c = this.chunks[this.ci];
      const take = Math.min(n - at, c.length - this.pos);
      out.set(c.subarray(this.pos, this.pos + take), at);
      this.pos += take;
      at += take;
    }
    return at === n ? out : out.subarray(0, at);
  }

  skip(n: number): void {
    let rem = n;
    while (rem > 0 && this.ensureChunk()) {
      const c = this.chunks[this.ci];
      const take = Math.min(rem, c.length - this.pos);
      this.pos += take;
      rem -= take;
    }
  }

  readBiff8String(len16 = true): string {
    if (!this.ensureChunk()) return "";
    const cch = len16 ? this.u16() : this.u8();
    const flags = this.u8();
    let utf16 = (flags & 0x01) !== 0;
    const hasAsian = (flags & 0x04) !== 0;
    const hasRich = (flags & 0x08) !== 0;
    const cRun = hasRich ? this.u16() : 0;
    const cbExt = hasAsian ? this.u32() : 0;

    let text = "";
    let rem = cch;
    while (rem > 0) {
      if (this.pos >= this.chunks[this.ci].length) {
        if (!this.ensureChunk()) break;
        // A BIFF8 string crossing into a CONTINUE chunk begins with 1-byte compression flag.
        utf16 = (this.chunks[this.ci][this.pos++] & 0x01) !== 0;
      }
      const c = this.chunks[this.ci];
      const step = utf16 ? 2 : 1;
      const availChars = Math.floor((c.length - this.pos) / step);
      if (availChars <= 0) {
        this.pos = c.length;
        continue;
      }
      const takeChars = Math.min(rem, availChars);
      const byteLen = takeChars * step;
      text += decodeText(c.subarray(this.pos, this.pos + byteLen), utf16 ? "utf-16le" : "latin1");
      this.pos += byteLen;
      rem -= takeChars;
    }

    if (cRun) this.skip(cRun * 4);
    if (cbExt) this.skip(cbExt);
    return text;
  }
}

/**
 * Reads an Excel 97-2003 (.xls) binary file into a fresh ExcelJS Workbook with all visible/hidden
 * sheets, values, cached formula values, dates, column widths, row heights, and merged cells.
 */
export function readLegacyXls(ExcelJS: { Workbook: new () => Workbook }, data: ArrayBuffer): Workbook {
  const stream = extractWorkbookStream(data);
  const records = splitRecords(stream);
  const wb = new ExcelJS.Workbook();

  let biff8 = true;
  let codepage = 1252;
  let date1904 = false;
  const sst: string[] = [];
  const formats = new Map<number, string>();
  const xfs: number[] = [];
  const sheetByOff = new Map<number, { name: string; hidden: boolean }>();
  const sheetList: { name: string; hidden: boolean }[] = [];

  // Pass 1: parse workbook globals (up to the first EOF).
  let bodyStart = 0;
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const buf = rec.chunks[0];
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    if (rec.op === 0x0809 && buf.length >= 4) {
      const ver = dv.getUint16(0, true);
      if (i === 0) biff8 = ver >= 0x0600;
    } else if (rec.op === 0x0042 && buf.length >= 2) {
      codepage = dv.getUint16(0, true);
    } else if (rec.op === 0x0022 && buf.length >= 2) {
      date1904 = dv.getUint16(0, true) === 1;
    } else if (rec.op === 0x041e && buf.length >= 4) {
      const ifmt = dv.getUint16(0, true);
      if (biff8) {
        const cr = new ChunkReader(rec.chunks);
        cr.skip(2);
        formats.set(ifmt, cr.readBiff8String(true));
      } else {
        const len = buf[2];
        formats.set(ifmt, decodeText(buf.subarray(3, 3 + len), codepageEncoding(codepage)));
      }
    } else if (rec.op === 0x00e0 && buf.length >= 4) {
      xfs.push(dv.getUint16(2, true));
    } else if (rec.op === 0x0085 && buf.length >= 7) {
      const sheetOff = dv.getUint32(0, true);
      const hsState = buf[4] & 0x03;
      const cr = new ChunkReader(rec.chunks);
      cr.skip(6);
      const name = biff8 ? cr.readBiff8String(false) : decodeText(buf.subarray(7, 7 + buf[6]), codepageEncoding(codepage));
      const info = { name: name || `Sheet${sheetList.length + 1}`, hidden: hsState !== 0 };
      sheetByOff.set(sheetOff, info);
      sheetList.push(info);
    } else if (rec.op === 0x00fc && rec.chunks[0].length >= 8) {
      const cr = new ChunkReader(rec.chunks);
      cr.skip(4); // cstTotal
      const unique = cr.u32();
      for (let s = 0; s < unique && cr.hasMore; s++) sst.push(cr.readBiff8String(true));
    } else if (rec.op === 0x000a) {
      bodyStart = i + 1;
      break;
    }
  }

  const enc = codepageEncoding(codepage);
  const dateFor = (xfIdx: number, n: number): { val: number | Date; fmt?: string } => {
    const ifmt = xfs[xfIdx] ?? 0;
    const fmt = formats.get(ifmt);
    if (n >= 1 && n < 2958466 && isDateFormat(ifmt, fmt)) return { val: excelSerialToDate(n, date1904), fmt: fmt || "yyyy-mm-dd" };
    return { val: n, fmt };
  };

  // Pass 2: parse each worksheet stream cleanly between BOF (0x0809) and EOF (0x000A).
  let wsIdx = -1;
  let ws: Worksheet | null = null;
  let lastFormula: { r: number; c: number } | null = null;

  for (let i = bodyStart; i < records.length; i++) {
    const rec = records[i];
    const buf = rec.chunks[0];
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

    if (rec.op === 0x0809 && buf.length >= 4) {
      const type = dv.getUint16(2, true);
      if (type === 0x0010) {
        wsIdx++;
        const info = sheetByOff.get(rec.off) ?? sheetList[wsIdx];
        const rawName = (info?.name ?? `Sheet${wsIdx + 1}`).replace(/[*?:\\/[\]]/g, " ").trim().slice(0, 31) || `Sheet${wsIdx + 1}`;
        try {
          ws = wb.addWorksheet(rawName, info?.hidden ? { state: "hidden" } : undefined);
        } catch {
          ws = wb.addWorksheet(`Sheet${wsIdx + 1}`, info?.hidden ? { state: "hidden" } : undefined);
        }
      } else {
        ws = null;
      }
      lastFormula = null;
      continue;
    }
    if (rec.op === 0x000a) {
      ws = null;
      lastFormula = null;
      continue;
    }
    if (!ws) continue;

    if (rec.op === 0x007d && buf.length >= 6) {
      // COLINFO: cFirst, cLast, width256
      const c1 = dv.getUint16(0, true);
      const c2 = dv.getUint16(2, true);
      const w = dv.getUint16(4, true) / 256;
      for (let c = c1; c <= c2 && c <= 255; c++) ws.getColumn(c + 1).width = w;
    } else if (rec.op === 0x0208 && buf.length >= 8) {
      // ROW: r, cFirst, cLast, miyRw (height in 1/20 pt, bit 15 = default)
      const r = dv.getUint16(0, true);
      const miy = dv.getUint16(6, true);
      if ((miy & 0x8000) === 0 && miy > 0) ws.getRow(r + 1).height = miy / 20;
    } else if (rec.op === 0x00e5 && buf.length >= 2) {
      // MERGECELLS
      const count = dv.getUint16(0, true);
      for (let m = 0; m < count && 2 + m * 8 + 8 <= buf.length; m++) {
        const off = 2 + m * 8;
        const r1 = dv.getUint16(off, true);
        const r2 = dv.getUint16(off + 2, true);
        const c1 = dv.getUint16(off + 4, true);
        const c2 = dv.getUint16(off + 6, true);
        try {
          ws.mergeCells(r1 + 1, c1 + 1, r2 + 1, c2 + 1);
        } catch {
          // Ignore overlapping merges in malformed files.
        }
      }
    } else if (rec.op === 0x00fd && buf.length >= 10) {
      // LABELSST
      const r = dv.getUint16(0, true);
      const c = dv.getUint16(2, true);
      const idx = dv.getUint32(6, true);
      ws.getCell(r + 1, c + 1).value = sst[idx] ?? "";
    } else if ((rec.op === 0x0204 || rec.op === 0x00d6) && buf.length >= 8) {
      // LABEL / RSTRING
      const r = dv.getUint16(0, true);
      const c = dv.getUint16(2, true);
      if (biff8) {
        const cr = new ChunkReader(rec.chunks);
        cr.skip(6);
        ws.getCell(r + 1, c + 1).value = cr.readBiff8String(true);
      } else {
        const len = dv.getUint16(6, true);
        ws.getCell(r + 1, c + 1).value = decodeText(buf.subarray(8, 8 + len), enc);
      }
    } else if (rec.op === 0x0203 && buf.length >= 14) {
      // NUMBER
      const r = dv.getUint16(0, true);
      const c = dv.getUint16(2, true);
      const xf = dv.getUint16(4, true);
      const { val, fmt } = dateFor(xf, dv.getFloat64(6, true));
      const cell = ws.getCell(r + 1, c + 1);
      cell.value = val;
      if (fmt) cell.numFmt = fmt;
    } else if (rec.op === 0x027e && buf.length >= 10) {
      // RK
      const r = dv.getUint16(0, true);
      const c = dv.getUint16(2, true);
      const xf = dv.getUint16(4, true);
      const { val, fmt } = dateFor(xf, decodeRk(dv.getUint32(6, true)));
      const cell = ws.getCell(r + 1, c + 1);
      cell.value = val;
      if (fmt) cell.numFmt = fmt;
    } else if (rec.op === 0x00bd && buf.length >= 6) {
      // MULRK
      const r = dv.getUint16(0, true);
      const cFirst = dv.getUint16(2, true);
      const cLast = dv.getUint16(buf.length - 2, true);
      for (let c = cFirst; c <= cLast; c++) {
        const off = 4 + (c - cFirst) * 6;
        if (off + 6 > buf.length - 2) break;
        const xf = dv.getUint16(off, true);
        const { val, fmt } = dateFor(xf, decodeRk(dv.getUint32(off + 2, true)));
        const cell = ws.getCell(r + 1, c + 1);
        cell.value = val;
        if (fmt) cell.numFmt = fmt;
      }
    } else if (rec.op === 0x0205 && buf.length >= 8) {
      // BOOLERR
      const r = dv.getUint16(0, true);
      const c = dv.getUint16(2, true);
      const bVal = buf[6];
      const isErr = buf[7] === 1;
      ws.getCell(r + 1, c + 1).value = isErr ? (ERR_TEXT[bVal] ?? "#VALUE!") : Boolean(bVal);
    } else if (rec.op === 0x0006 && buf.length >= 14) {
      // FORMULA (cached result)
      const r = dv.getUint16(0, true);
      const c = dv.getUint16(2, true);
      const xf = dv.getUint16(4, true);
      const cell = ws.getCell(r + 1, c + 1);
      if (dv.getUint16(12, true) === 0xffff) {
        const kind = buf[6];
        if (kind === 0) {
          lastFormula = { r, c };
          continue;
        }
        if (kind === 1) cell.value = Boolean(buf[8]);
        else if (kind === 2) cell.value = ERR_TEXT[buf[8]] ?? "#VALUE!";
        else if (kind === 3) cell.value = "";
      } else {
        const { val, fmt } = dateFor(xf, dv.getFloat64(6, true));
        cell.value = val;
        if (fmt) cell.numFmt = fmt;
      }
    } else if (rec.op === 0x0207 && lastFormula) {
      // STRING (cached string result following a FORMULA record)
      const cr = new ChunkReader(rec.chunks);
      const s = biff8 ? cr.readBiff8String(true) : decodeText(buf.subarray(2, 2 + dv.getUint16(0, true)), enc);
      ws.getCell(lastFormula.r + 1, lastFormula.c + 1).value = s;
    }

    if (rec.op !== 0x0006 && rec.op !== 0x04bc && rec.op !== 0x0221 && rec.op !== 0x0236) lastFormula = null;
  }

  return wb;
}
