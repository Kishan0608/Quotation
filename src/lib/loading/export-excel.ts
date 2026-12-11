import type { Borders, Cell, Font, Worksheet } from "exceljs";
import { buildInvoiceSheets } from "./invoice-sheets";
import { buildSheet1, sheet1Virtual } from "./sheet1";
import type { LoadingDoc } from "./types";
import { evaluate, isErr, resolveNames, type Border, type CellStyle, type WbSheet, type Workbook as Sheets } from "./workbook";

/**
 * The loading Excel, as the user's own loading files: Performa, ACT INV, INVOICE, Packing List and
 * C.O exactly as they are on the screen (values, formulas, styles, merged cells), then Sheet1 made
 * from the items (one block per container). Formulas stay formulas, so the file works on in Excel.
 */


const argb = (hex: string) => `FF${hex.replace("#", "").toUpperCase()}`;
const edge = (b?: Border) => (b ? { style: b } : undefined);

function applyStyle(c: Cell, s: CellStyle | undefined) {
  if (!s) return;
  const f: Partial<Font> = {};
  if (s.font) f.name = s.font;
  if (s.size) f.size = s.size;
  if (s.b) f.bold = true;
  if (s.i) f.italic = true;
  if (s.u) f.underline = s.u === "double" ? "double" : true;
  if (s.color) f.color = { argb: argb(s.color) };
  if (Object.keys(f).length) c.font = f;
  c.alignment = {
    ...(s.h ? { horizontal: s.h } : {}),
    vertical: s.v ?? "middle",
    ...(s.wrap ? { wrapText: true } : {}),
    ...(s.indent ? { indent: s.indent } : {}),
    ...(s.rot != null ? { textRotation: s.rot === "v" ? ("vertical" as const) : s.rot } : {}),
  };
  if (s.fmt) c.numFmt = s.fmt;
  if (s.fill) c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(s.fill) } };
  const border: Partial<Borders> = {};
  if (s.bt) border.top = edge(s.bt);
  if (s.bb) border.bottom = edge(s.bb);
  if (s.bl) border.left = edge(s.bl);
  if (s.br) border.right = edge(s.br);
  if (Object.keys(border).length) c.border = border;
}

/** One invoice sheet as the user left it on the screen. */
function writeSheet(ws: Worksheet, sheet: WbSheet, value: (sheet: string, a: string) => unknown, names: Parameters<typeof resolveNames>[1], page = true) {
  ws.columns = sheet.widths.map((width) => ({ width }));
  for (const [r, h] of Object.entries(sheet.heights ?? {})) ws.getRow(Number(r)).height = h;
  for (const m of sheet.merges) ws.mergeCells(m);
  let lastRow = 0;
  for (const [a, cell] of Object.entries(sheet.cells)) {
    const c = ws.getCell(a);
    if (cell.f) {
      const v = value(sheet.name, a);
      const result = isErr(v) ? undefined : typeof v === "number" || typeof v === "string" ? v : undefined;
      c.value = { formula: resolveNames(cell.f, names).replace(/^=/, ""), ...(result !== undefined ? { result } : {}) } as Cell["value"];
    } else if (cell.v != null && cell.v !== "") {
      c.value = typeof cell.v === "string" && /mmm/i.test(cell.s?.fmt ?? "") && /^\d{4}-\d{2}-\d{2}$/.test(cell.v) ? new Date(`${cell.v}T00:00:00Z`) : cell.v;
    }
    applyStyle(c, cell.s);
    lastRow = Math.max(lastRow, Number(a.replace(/^[A-Z]+/, "")));
  }
  if (!page) return;
  ws.pageSetup = {
    paperSize: 9,
    orientation: "portrait",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 1,
    printArea: `A1:E${Math.max(lastRow, 46)}`,
    margins: { left: 0.27, right: 0.12, top: 0.15, bottom: 0.12, header: 0, footer: 0 },
  };
}

/** The whole loading file; `sheets` = the invoice sheets as on the screen (made from the fields when missing). */
export async function buildLoadingWorkbook(doc: LoadingDoc, sheets?: Sheets | null): Promise<ArrayBuffer> {
  const mod = (await import("exceljs")) as unknown as typeof import("exceljs") & { default?: typeof import("exceljs") };
  const ExcelJS = mod.default ?? mod;
  const wb = new ExcelJS.Workbook();
  wb.creator = "CANZGHOU SIKAI STEEL PIPE COMPANY LIMITED";
  wb.created = new Date();
  wb.calcProperties.fullCalcOnLoad = true;

  const model = sheets ?? buildInvoiceSheets(doc);
  const virtual = [sheet1Virtual(doc)];
  const value = evaluate(model, virtual);
  // The file's sheets in its order (Performa ... C.O), then Sheet1, then the sheets the user added.
  const own = ["Performa", "ACT INV", "INVOICE", "Packing List", "C.O"];
  const added = model.sheets.filter((s) => !own.includes(s.name));
  for (const s of model.sheets.filter((x) => own.includes(x.name))) writeSheet(wb.addWorksheet(s.name), s, value, virtual);
  // The B/L no. under the shipping line is ACT INV's D9, as on the screen.
  const blCell = model.sheets.find((s) => s.name === "ACT INV")?.cells.D9?.v;
  const sheet1 = buildSheet1({ ...doc, bl_no: (blCell != null && String(blCell).trim()) || doc.bl_no }).sheet;
  writeSheet(wb.addWorksheet("Sheet1"), sheet1, evaluate({ sheets: [sheet1] }), [], false);
  for (const s of added) writeSheet(wb.addWorksheet(s.name), s, value, virtual, false);
  const actIndex = model.sheets.findIndex((s) => s.name === "ACT INV");
  wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: Math.max(0, actIndex), visibility: "visible" }];
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

/** "FPP258_NIKHIL_(DEEPAK)_2026-10-15.xlsx" */
export function loadingFileName(doc: Pick<LoadingDoc, "loading_no" | "series" | "party" | "loading_date">) {
  const party = doc.party.trim().replace(/[\\/:*?"<>|]+/g, "").replace(/\s+/g, "_");
  return [`${doc.series || "FPP"}${doc.loading_no}`, party, doc.loading_date ?? ""].filter(Boolean).join("_") + ".xlsx";
}
