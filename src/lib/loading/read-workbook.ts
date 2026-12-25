import type { Borders, CellValue, Workbook as ExcelWorkbook, Worksheet } from "exceljs";
import { cellToValue } from "../inventory/excel-import";
import { codeInTitle, DEFAULT_SERIES, loadingCode, parseLoadingCode } from "./code";
import { guessParty, titleCode } from "./defaults";
import { ACT, INVOICE_SHEETS, readActInv, withoutRateCell } from "./invoice-sheets";
import { sheet1Virtual } from "./sheet1";
import { DEFAULT_DESCRIPTION, type LoadingDoc, type SideCell } from "./types";
import { evaluate, mapRefs, parseAddr, unresolveNames, type Border, type CellStyle, type WbCell, type WbSheet, type Workbook } from "./workbook";
import { isBandLine, readLoadingSheet, type Cell, type LoadingSheet } from "./china-file";
import { clientInDetails } from "./consignee";

/** A worksheet as rows of plain values (row 0 = Excel row 1, column 0 = A). */
export function sheetRows(ws: Worksheet): Cell[][] {
  const rows: Cell[][] = [];
  ws.eachRow({ includeEmpty: true }, (row, r) => {
    const cells: Cell[] = [];
    row.eachCell({ includeEmpty: false }, (cell, c) => {
      cells[c - 1] = cellToValue(cell.value);
    });
    rows[r - 1] = cells;
  });
  return Array.from(rows, (r) => r ?? []);
}

/**
 * The loading sheet of an uploaded file: the China team's loading file (one sheet), or the item
 * sheet ("Sheet1") of a client loading file. The visible sheet with the most item lines wins.
 */
export function readLoadingWorkbook(wb: ExcelWorkbook): LoadingSheet | null {
  let best: LoadingSheet | null = null;
  let bestWs: Worksheet | null = null;
  for (const ws of wb.worksheets) {
    if (ws.state === "hidden" || ws.state === "veryHidden") continue;
    const sheet = readLoadingSheet(sheetRows(ws));
    if (sheet.items.length && (!best || sheet.items.length > best.items.length)) {
      best = sheet;
      bestWs = ws;
    }
  }
  if (best && bestWs) {
    const { side, widths } = sideCells(bestWs, best);
    best.containers = best.containers.map((c, i) => ({ ...c, ...(side[i]?.length ? { side: side[i] } : {}), ...(i === 0 && widths.length && side.some((s) => s.length) ? { side_widths: widths } : {}) }));
  }
  return best;
}

const SIDE_HEADING = /ACTUAL|THICK|WEIGHT/i;

/**
 * The file's cells around the item table (the user, 2026-12-07: "all text comes below and the side,
 * nothing left"): the client's lines, the shipping line / B/L / container type, ACTUAL WEIGHT on the
 * totals rows, "总货值： $45,646" under the table ... with their styles and merges, placed as on the
 * client's Sheet1: a China sheet's ITEMS..LENGTH become A..G and the columns after its TOTAL become H..,
 * as the user's staff copy them (SUPPLIER, ITEMS NO., LOADING CHARGES and TOTAL are the China
 * team's own and are left out, with "LOADING CHARGES AND TAKE WEIGHT+" under them). The table itself
 * (title, date lines, headings, lines, totals, the measured wall) is drawn from the loading.
 */
export function sideCells(ws: Worksheet, sheet: LoadingSheet): { side: SideCell[][]; widths: number[] } {
  const { heads, totals, grand, table, side } = sheet.frame;
  const out: SideCell[][] = sheet.containers.map(() => []);
  if (!heads.length || side == null) return { side: out, widths: [] };
  const colOf = (sc: number): number | null => {
    const k = table.indexOf(sc);
    if (k >= 0) return k;
    return sc >= side ? 7 + (sc - side) : null;
  };
  const last = heads.length - 1;
  // Under this row the table's columns hold free text (总货值 ...).
  const tableEnd = grand ?? totals[last] ?? null;
  const anchorOf = (R: number): { b: number; at: SideCell["at"]; r: number } => {
    if (R < heads[0]) return { b: 0, at: "head", r: R - heads[0] };
    let b = 0;
    heads.forEach((h, i) => {
      if (h <= R) b = i;
    });
    const t = totals[b];
    return t != null && R >= t ? { b, at: "total", r: R - t } : { b, at: "head", r: R - heads[b] };
  };
  const merges = new Map<string, { r1: number; c1: number; r2: number; c2: number }>();
  const rawMerges = (ws.model as { merges?: unknown } | undefined)?.merges;
  for (const m of Array.isArray(rawMerges) ? rawMerges : []) {
    const [a, b] = String(m).toUpperCase().split(":");
    const p = parseAddr(a ?? "");
    const q = parseAddr(b ?? "");
    if (p && q) merges.set(a, { r1: p.r - 1, c1: p.c, r2: q.r - 1, c2: q.c });
  }
  let maxCol = -1;
  ws.eachRow({ includeEmpty: false }, (row, rn) => {
    const R = rn - 1;
    if (R > 600) return;
    // A line of its own between the title and the date line ("KUPARAMJI ORDER", FPP314; the user,
    // 2026-12-25): the date line and the band take the 4 rows over the heading, this stands above
    // them. Kept over A:G, as the title.
    if (R >= 1 && R < heads[0] - 4) {
      const parts: { text: string; cell: typeof row extends { getCell(n: number): infer C } ? C : never }[] = [];
      for (let cn = 1; cn <= Math.min(side, 60); cn++) {
        const cell = row.getCell(cn);
        if (cell.isMerged && cell.master.address !== cell.address) continue;
        const shown = cellToValue(cell.value);
        const text = shown == null ? "" : String(shown).trim();
        if (text) parts.push({ text, cell });
      }
      const text = parts.map((p) => p.text).join(" ").slice(0, 2000);
      if (text && !isBandLine(text)) {
        const x: SideCell = { at: "head", r: R - heads[0], c: 0, v: text, cs: 7 };
        const s = readCellStyle(parts[0].cell as Parameters<typeof readCellStyle>[0]);
        if (s) x.s = s;
        const m = merges.get(parts[0].cell.address.toUpperCase());
        const rs = m ? Math.min(m.r2, heads[0] - 5) - m.r1 + 1 : 1;
        if (rs > 1) x.rs = rs;
        out[0].push(x);
      }
    }
    row.eachCell({ includeEmpty: false }, (cell, cn) => {
      if (cell.isMerged && cell.master.address !== cell.address) return;
      const c = colOf(cn - 1);
      if (c == null || c > 59) return;
      const pos = anchorOf(R);
      if (pos.r < -60 || pos.r > 500 || out[pos.b].length >= 400) return;
      const shown = cellToValue(cell.value);
      const textOf = typeof shown === "string" ? shown.trim() : "";
      if (shown == null || shown === "" || (typeof shown === "string" && !textOf)) return;
      // The table itself comes from the loading; its columns are free only under it.
      if (c < 7 && !(tableEnd != null && R > tableEnd)) return;
      // H on the heading row and the lines is the measured wall (the lines' own).
      if (c === 7 && pos.at === "head" && pos.r >= 0 && (pos.r > 0 || SIDE_HEADING.test(textOf))) return;
      let rs = 1;
      let cs = 1;
      const m = merges.get(cell.address.toUpperCase());
      if (m) {
        const c2 = colOf(m.c2);
        // A merge over the China team's own columns ("LOADING CHARGES AND TAKE WEIGHT+") stays out.
        if (c2 == null || c2 - c !== m.c2 - m.c1) return;
        rs = m.r2 - m.r1 + 1;
        cs = m.c2 - m.c1 + 1;
      }
      const x: SideCell = { at: pos.at, r: pos.r, c };
      const { f } = readCellValue(cell.value);
      const formula = f ? sideFormula(f, pos, colOf, anchorOf) : null;
      if (formula) x.f = formula;
      else x.v = typeof shown === "string" ? shown.slice(0, 2000) : shown;
      const s = readCellStyle(cell as Parameters<typeof readCellStyle>[0]);
      if (s) x.s = s;
      if (rs > 1) x.rs = Math.min(rs, 60);
      if (cs > 1) x.cs = Math.min(cs, 60);
      out[pos.b].push(x);
      maxCol = Math.max(maxCol, c + cs - 1);
    });
  });
  const widths: number[] = [];
  for (let c = 7; c <= maxCol; c++) {
    const w = ws.getColumn(side + (c - 7) + 1).width;
    widths.push(typeof w === "number" && Number.isFinite(w) ? Math.min(255, Math.max(0, w)) : 9.1);
  }
  return { side: out, widths };
}

/**
 * A side cell's formula with its references written {{r:c}} (a row from the same anchor, a Sheet1
 * column), so it follows the block: N22 "=M22" -> "={{0:8}}" -> "=I23" when the totals row is 23.
 * null (the value is kept instead) when it points into the table or another block.
 */
function sideFormula(f: string, pos: { b: number; at: SideCell["at"] }, colOf: (sc: number) => number | null, anchorOf: (R: number) => { b: number; at: SideCell["at"]; r: number }): string | null {
  let ok = true;
  const one = (ref: string) => {
    const p = parseAddr(ref.replace(/\$/g, "").toUpperCase());
    const c = p ? colOf(p.c) : null;
    const at = p ? anchorOf(p.r - 1) : null;
    if (!p || c == null || !at || at.b !== pos.b || at.at !== pos.at) {
      ok = false;
      return ref;
    }
    return `{{${at.r}:${c}}}`;
  };
  const out = mapRefs(f, (sheet, ref) => {
    if (sheet) ok = false;
    return ref.split(":").map(one).join(":");
  });
  return ok ? out.slice(0, 2000) : null;
}

const VALID_ADDR = /^[A-Z]{1,3}\d{1,4}$/;
const VALID_MERGE = /^[A-Z]{1,3}\d{1,4}:[A-Z]{1,3}\d{1,4}$/;
const VALID_ROT = new Set([45, -45, 90, -90, "v"]);
const GENERIC_FOLDER = /^(client\s*loading\s*details?|loadings?|files?|data|excel|sheets?)$/i;

function argbToHex(argb: unknown): string | undefined {
  if (typeof argb !== "string") return undefined;
  const s = argb.trim().replace(/^#/, "");
  if (/^[0-9a-f]{8}$/i.test(s)) return `#${s.slice(2).toUpperCase()}`;
  if (/^[0-9a-f]{6}$/i.test(s)) return `#${s.toUpperCase()}`;
  return undefined;
}

function readBorder(b: Partial<Borders["top"]> | undefined): Border | undefined {
  if (!b?.style) return undefined;
  if (b.style === "double") return "double";
  if (b.style === "medium" || b.style === "thick") return "medium";
  return "thin";
}

function readCellStyle(wsCell: { font?: Partial<{ name?: string; size?: number; bold?: boolean; italic?: boolean; underline?: boolean | string; color?: { argb?: string } }>; alignment?: Partial<{ horizontal?: string; vertical?: string; wrapText?: boolean; indent?: number; textRotation?: number | string }>; numFmt?: string; fill?: { type?: string; pattern?: string; fgColor?: { argb?: string } }; border?: Partial<Borders> }): CellStyle | undefined {
  const s: CellStyle = {};
  const f = wsCell.font;
  if (f?.name) s.font = f.name.slice(0, 40);
  if (typeof f?.size === "number" && f.size >= 4 && f.size <= 96) s.size = f.size;
  if (f?.bold) s.b = true;
  if (f?.italic) s.i = true;
  if (f?.underline === "double") s.u = "double";
  else if (f?.underline) s.u = true;
  const color = argbToHex(f?.color?.argb);
  if (color) s.color = color;

  const al = wsCell.alignment;
  if (al?.horizontal === "left" || al?.horizontal === "center" || al?.horizontal === "right") s.h = al.horizontal;
  if (al?.vertical === "top" || al?.vertical === "middle" || al?.vertical === "bottom") s.v = al.vertical;
  if (al?.wrapText) s.wrap = true;
  if (typeof al?.indent === "number" && al.indent >= 1 && al.indent <= 15) s.indent = Math.round(al.indent);
  if (al?.textRotation === "vertical") s.rot = "v";
  else if (typeof al?.textRotation === "number" && VALID_ROT.has(al.textRotation)) s.rot = al.textRotation as CellStyle["rot"];

  if (typeof wsCell.numFmt === "string" && wsCell.numFmt.trim() && wsCell.numFmt !== "General") s.fmt = wsCell.numFmt.slice(0, 80);
  if (wsCell.fill?.type === "pattern" && wsCell.fill.pattern === "solid") {
    const fill = argbToHex(wsCell.fill.fgColor?.argb);
    if (fill && fill !== "#FFFFFF") s.fill = fill;
  }

  const bt = readBorder(wsCell.border?.top);
  const bb = readBorder(wsCell.border?.bottom);
  const bl = readBorder(wsCell.border?.left);
  const br = readBorder(wsCell.border?.right);
  if (bt) s.bt = bt;
  if (bb) s.bb = bb;
  if (bl) s.bl = bl;
  if (br) s.br = br;

  return Object.keys(s).length ? s : undefined;
}

function readCellValue(val: CellValue): Pick<WbCell, "v" | "f"> {
  if (val && typeof val === "object" && "formula" in val && typeof (val as { formula?: unknown }).formula === "string") {
    const raw = (val as { formula: string }).formula.trim();
    if (raw) return { f: `=${raw.replace(/^=/, "")}`.slice(0, 2000) };
  }
  const v = cellToValue(val);
  if (v == null || v === "") return {};
  return { v: typeof v === "string" ? v.slice(0, 2000) : v };
}

/** Reads an ExcelJS worksheet into a WbSheet (values, formulas, styles, widths, heights, merges). */
function readWbSheet(ws: Worksheet, canonicalName: string): WbSheet {
  const widths = (ws.columns ?? []).slice(0, 60).map((col) => {
    const w = typeof col?.width === "number" && Number.isFinite(col.width) ? col.width : 9.1;
    return Math.min(255, Math.max(0, w));
  });
  const heights: Record<string, number> = {};
  const cells: Record<string, WbCell> = {};
  let maxRow = 1;
  let maxCol = Math.max(1, widths.length);

  ws.eachRow({ includeEmpty: false }, (row, r) => {
    if (r < 1 || r > 500) return;
    maxRow = Math.max(maxRow, r);
    if (typeof row.height === "number" && Number.isFinite(row.height) && row.height >= 0 && row.height <= 409) {
      heights[String(r)] = row.height;
    }
    row.eachCell({ includeEmpty: false }, (cell, c) => {
      if (c < 1 || c > 60 || Object.keys(cells).length >= 5000) return;
      const a = cell.address?.toUpperCase();
      if (!a || !VALID_ADDR.test(a)) return;
      const p = parseAddr(a);
      if (!p || p.r > 500 || p.c >= 60) return;
      maxCol = Math.max(maxCol, c);
      const val = readCellValue(cell.value);
      const s = readCellStyle(cell as Parameters<typeof readCellStyle>[0]);
      if (val.f != null || (val.v != null && val.v !== "") || s) {
        cells[a] = { ...val, ...(s ? { s } : {}) };
      }
    });
  });

  const rawMerges = (ws.model as { merges?: unknown } | undefined)?.merges;
  const merges = Array.isArray(rawMerges)
    ? rawMerges
        .map((m) => String(m).toUpperCase())
        .filter((m) => VALID_MERGE.test(m))
        .slice(0, 300)
    : [];

  return {
    name: canonicalName.slice(0, 31),
    widths,
    ...(Object.keys(heights).length ? { heights } : {}),
    merges,
    cells,
    rows: Math.min(500, Math.max(maxRow, 46)),
    cols: Math.min(60, Math.max(maxCol, 10)),
  };
}

const SHEET_ALIAS: Record<string, (typeof INVOICE_SHEETS)[number]> = {
  performa: "Performa",
  proforma: "Performa",
  performainvoice: "Performa",
  proformainvoice: "Performa",
  actinv: "ACT INV",
  partyinvoice: "ACT INV",
  invoice: "INVOICE",
  commercialinvoice: "INVOICE",
  packinglist: "Packing List",
  packing: "Packing List",
  pl: "Packing List",
  co: "C.O",
  certificateoforigin: "C.O",
};

/** Extracts the invoice sheets (Performa, ACT INV, INVOICE, Packing List, C.O) when present in the file. */
export function readInvoiceWorkbookSheets(wb: ExcelWorkbook): Workbook | null {
  const byLower = new Map<string, Worksheet>();
  const byNorm = new Map<string, Worksheet>();
  for (const ws of wb.worksheets) {
    const raw = ws.name.trim().toLowerCase();
    byLower.set(raw, ws);
    const canon = SHEET_ALIAS[raw.replace(/[^a-z0-9]/g, "")];
    if (canon && !byNorm.has(canon)) byNorm.set(canon, ws);
  }
  const sheets: WbSheet[] = [];
  for (const name of INVOICE_SHEETS) {
    const ws = byLower.get(name.toLowerCase()) ?? byNorm.get(name);
    if (ws) sheets.push(readWbSheet(ws, name));
  }
  return sheets.length ? { sheets } : null;
}

/** Extracts loading series + number from a filename like "FPP289 B18.xlsx" or "289 B18.xlsx". */
export function codeFromFileName(fileName: string): { series: string; loading_no: number } | null {
  const base = fileName.replace(/\.[^.]+$/, "").trim();
  const inTitle = codeInTitle(base);
  if (inTitle) {
    const parsed = parseLoadingCode(inTitle);
    if (parsed) return parsed;
  }
  const leading = base.match(/^(\d{1,6})(?:\b|[_\s-])/);
  if (leading) {
    const n = Number(leading[1]);
    if (n >= 1) return { series: DEFAULT_SERIES, loading_no: n };
  }
  return parseLoadingCode(base);
}

/** Extracts the party name from folder path ("Client Loading Details/MAYANK/FPP51.xlsx" -> "MAYANK") or filename. */
function folderParty(relativePath: string | undefined, fileName: string): string {
  if (relativePath) {
    const parts = relativePath.replace(/\\/g, "/").split("/").filter(Boolean);
    if (parts.length >= 2) {
      const folder = parts[parts.length - 2].trim();
      if (folder && !GENERIC_FOLDER.test(folder)) return folder;
    }
  }
  const base = fileName
    .replace(/\.[^.]+$/, "")
    .replace(/^\s*[A-Za-z][A-Z0-9-]{0,19}\s?\d{1,6}\s*[-_]?\s*/i, "")
    .replace(/^\s*\d{1,6}\s*[-_]?\s*/, "")
    .replace(/\b\d{4}[-_.]\d{1,2}[-_.]\d{1,2}\b/g, "")
    // "212 ROYAL REVISED_2", "224 REVISED B18": a later copy of the same party's loading.
    .replace(/\bREVISED?(?:[\s_-]*\d+)?\b/gi, " ")
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return base.slice(0, 120);
}

export type ParsedLoadingFile = {
  record: LoadingDoc & { source_file: string; quotation_id: null };
  needsCode: boolean;
  hasInvoiceSheets: boolean;
};

/**
 * Reads any client loading or China loading .xlsx file into a complete LoadingDoc ready for import:
 * Sheet1 / China item table, containers, invoice sheets (Performa .. C.O), ACT INV details, and party.
 */
export function parseLoadingExcelFile(
  wb: ExcelWorkbook,
  opts: {
    fileName: string;
    relativePath?: string;
    parties?: { party: string; title: string; customer_name: string }[];
  },
): ParsedLoadingFile | null {
  const itemSheet = readLoadingWorkbook(wb);
  const rawSheets = readInvoiceWorkbookSheets(wb);
  if (!itemSheet && !rawSheets) return null;

  const fromName = codeFromFileName(opts.fileName);
  const series = itemSheet?.series || fromName?.series || DEFAULT_SERIES;
  const loadingNo = itemSheet?.loadingNo ?? fromName?.loading_no ?? 0;
  const title = itemSheet?.title || loadingCode({ series, loading_no: loadingNo || 1 });
  const customerName = clientInDetails(itemSheet?.clientInfo.join("\n") ?? "");
  const guessed = opts.parties?.length ? guessParty(opts.parties, title, customerName) : null;
  const party = guessed || folderParty(opts.relativePath, opts.fileName) || titleCode(title) || customerName;

  const items = (itemSheet?.items ?? []).map(({ sheetLength, ...rest }) => {
    void sheetLength;
    return rest;
  });
  const containers = itemSheet?.containers ?? [];
  const loadingDate = itemSheet?.date ?? containers.find((c) => c.date)?.date ?? null;

  let sheets = rawSheets ? withoutRateCell(rawSheets, null) : null;
  const v = sheet1Virtual({ containers, items, loading_date: loadingDate, title });
  if (sheets) {
    sheets = {
      sheets: sheets.sheets.map((s) =>
        s.name === ACT
          ? {
              ...s,
              cells: Object.fromEntries(
                Object.entries(s.cells).map(([a, c]) => [a, c.f ? { ...c, f: unresolveNames(c.f, [v]) } : c]),
              ),
            }
          : s,
      ),
    };
  }
  const act = sheets ? readActInv(sheets, evaluate(sheets, [v])) : null;

  return {
    needsCode: loadingNo < 1,
    hasInvoiceSheets: Boolean(sheets),
    record: {
      loading_no: loadingNo > 0 ? loadingNo : 1,
      series,
      title: title.slice(0, 200),
      party: party.slice(0, 120),
      loading_date: loadingDate,
      customer_name: (customerName || act?.consignee.split(/\r?\n/)[0] || "").slice(0, 200),
      client_info: (itemSheet?.clientInfo ?? []).join("\n").slice(0, 2000),
      client_info_2: (itemSheet?.clientInfo2 ?? []).join("\n").slice(0, 2000),
      shipping_line: (itemSheet?.shippingLine ?? "").slice(0, 200),
      container_type: (itemSheet?.containerType ?? "").slice(0, 200),
      consignee: (act?.consignee ?? (itemSheet?.clientInfo ?? []).join("\n")).slice(0, 1000),
      invoice_no: (act?.invoice_no ?? "").slice(0, 100),
      invoice_date: act?.invoice_date ?? null,
      bl_no: (act?.bl_no || itemSheet?.blNo || "").slice(0, 200),
      payment_term: (act?.payment_term ?? "").slice(0, 200),
      terms: (act?.terms ?? "").slice(0, 200),
      shipped_per: (act?.shipped_per ?? "").slice(0, 300),
      notify: (act?.notify || "AS ABOVE").slice(0, 500),
      description: (act?.description || DEFAULT_DESCRIPTION).slice(0, 200),
      currency: act?.currency ?? "RMB",
      usd_rate: act?.usd_rate ?? null,
      usd_amount: act?.usd_amount ?? null,
      items_total_override: null,
      quotation_id: null,
      items,
      containers,
      charges: act?.charges ?? [],
      sheets,
      source_file: (opts.relativePath || opts.fileName).slice(0, 300),
    },
  };
}
