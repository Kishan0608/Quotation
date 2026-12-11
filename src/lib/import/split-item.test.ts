import assert from "node:assert/strict";
import { describe, it } from "node:test";
import ExcelJS from "exceljs";
import { readLoadingSheet } from "../loading/china-file";
import { readQuotationSheets } from "../loading/quotation-file";
import { sheetRows } from "../loading/read-workbook";
import { itemColsAround, joinCells, withKindFromNote } from "./item-cells";
import { boxesToCandidates, type Box } from "./layout";
import { parseSheets } from "./parse-lines";

// The user, 2026-12-08: under the ITEM heading the item is in two cells, 2" | FLANGE 30#, and it
// was read as "2"" alone. Every reader now takes the cells together: "2" FLANGE 30#".

/** An Excel file with ITEM merged over two columns (B:C), as the user's enquiry has it. */
async function mergedItemFile() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Enquiry");
  ws.addRow(["S.NO", "ITEM", "", "QTY"]);
  ws.mergeCells("B1:C1");
  ws.addRow([1, '2"', "FLANGE 30#", 10]);
  ws.addRow([2, '4"', "BLIND FLANGE 150#", 4]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** The rows as extract.ts's excelSheets reads them (each cell's shown text; server-only there). */
async function excelSheets(buf: Buffer): Promise<string[][][]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb.worksheets.map((ws) => {
    const rows: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        cells[col - 1] = (cell.text ?? "").toString();
      });
      rows.push(Array.from(cells, (c) => c ?? ""));
    });
    return rows;
  });
}

describe("an item written over two cells under one ITEM heading", () => {
  it("the quotation import (Excel): a merged ITEM heading takes both cells", async () => {
    const lines = parseSheets(await excelSheets(await mergedItemFile()));
    assert.deepEqual(
      lines.map((l) => [l.name, l.qty]),
      [
        ['2" FLANGE 30#', 10],
        ['4" BLIND FLANGE 150#', 4],
      ],
    );
  });

  it("the quotation import: an empty heading next to ITEM inside the table, or SIZE | DESCRIPTION; a second heading line is skipped", () => {
    const empty = parseSheets([[["ITEM", "", "QTY"], ['2"', "FLANGE 30#", "10"]]]);
    assert.deepEqual(empty.map((l) => l.name), ['2" FLANGE 30#']);
    const sized = parseSheets([[["SIZE", "DESCRIPTION", "QTY"], ['2"', "FLANGE 30#", "10"]]]);
    assert.deepEqual(sized.map((l) => l.name), ['2" FLANGE 30#']);
    const twoLines = parseSheets([[["ITEM", "ITEM", "QTY"], ["SIZE", "DESCRIPTION", ""], ['2"', "FLANGE 30#", "10"]]]);
    assert.deepEqual(twoLines.map((l) => l.name), ['2" FLANGE 30#']);
  });

  it("the quotation import: a column after the last heading is not joined; another heading stops it", () => {
    assert.deepEqual(parseSheets([[["QTY", "ITEM"], ["10", '2" FLANGE', "call me"]]]).map((l) => l.name), ['2" FLANGE']);
    assert.deepEqual(parseSheets([[["ITEM", "NOTE", "QTY"], ['2" FLANGE', "CL150", "10"]]]).map((l) => [l.name, l.note]), [['2" FLANGE', "CL150"]]);
  });

  it("the quotation import (PDF): SIZE and DESCRIPTION columns are read as one item", () => {
    const line = (y: number, words: [string, number][]): Box[] => words.map(([text, x]) => ({ text, x0: x, x1: x + text.length * 5, y0: y, y1: y + 10, conf: 100 }));
    const page = [line(40, [["SIZE", 100], ["DESCRIPTION", 200], ["QTY", 400]]), line(60, [['2"', 100], ["FLANGE", 200], ["30#", 240], ["10", 405]])];
    assert.deepEqual(
      boxesToCandidates(page).candidates.map((c) => [c.name, c.qty]),
      [['2" FLANGE 30#', 10]],
    );
  });

  it("the China loading file and Sheet1: ITEMS merged over two cells", async () => {
    const file = new ExcelJS.Workbook();
    const ws = file.addWorksheet("Sheet1");
    ws.addRow(["SUPPLIER", "ITEMS", "", "QTY", "RMB/PCS"]);
    ws.mergeCells("B1:C1");
    ws.addRow(["S1", '2"', "FLANGE 30#", 10, 45]);
    ws.addRow([null, null, null, 10]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await file.xlsx.writeBuffer());
    const sheet = readLoadingSheet(sheetRows(wb.worksheets[0]));
    assert.deepEqual(
      sheet.items.map((i) => [i.description, i.qty, i.price]),
      [['2" FLANGE 30#', 10, 45]],
    );
  });

  it("a second cell that only gives the size again in mm is left out (SKL PIPE FPP209: 1\"XSCH40 | 33.4X3.38MM)", () => {
    assert.equal(joinCells(['1"XSCH40', "33.4X3.38MM"]), '1"XSCH40');
    assert.equal(joinCells(['2"', "FLANGE 30#"]), '2" FLANGE 30#');
    assert.equal(joinCells(["PIPE", "33.4X3.38MM"]), "PIPE 33.4X3.38MM");
  });

  it("the loading's quotation file: ITEM over two cells (merged, or an empty heading)", () => {
    const q = readQuotationSheets([
      {
        name: "Sheet1",
        rows: [
          ["ITEM", "ITEM", "QTY", "RMB/PCS"],
          ['2"', "FLANGE 30#", 10, 45],
          ['4"', "", 4, 60],
        ],
      },
    ]);
    assert.deepEqual(q?.lines.map((l) => [l.description, l.price]), [
      ['2" FLANGE 30#', 45],
      ['4"', 60],
    ]);
    const blank = readQuotationSheets([{ name: "Sheet1", rows: [["ITEMS", "", "RMB/PCS"], ['2"', "FLANGE 30#", 45]] }]);
    assert.deepEqual(blank?.lines.map((l) => l.description), ['2" FLANGE 30#']);
  });
});

describe("a price list like PLATE_FLANGE_Q235_PRICE_LIST.xlsx (the user's example, 2026-12-08)", () => {
  // Title merged over A:F, SIZE merged over A:B (2" | Flange 150#), MIN PRICE (=MIN of the suppliers),
  // NOTE, one column per supplier; a second block (title, heading) under it; on another sheet one
  // line has its kind in the note: 2" | (empty) | ... | Q235 (Flange 150#).
  async function priceList() {
    const file = new ExcelJS.Workbook();
    const ws = file.addWorksheet("Plate Flange");
    const block = (title: string, rows: [string, string, number, string][]) => {
      const t = ws.addRow([title, title, title, title, title, title]).number;
      ws.mergeCells(t, 1, t, 6);
      const h = ws.addRow(["SIZE", "", "MIN PRICE", "NOTE", "HUAQIANG", "ZHONGYI"]).number;
      ws.mergeCells(h, 1, h, 2);
      for (const [size, kind, price, note] of rows) {
        const r = ws.addRow([size, kind, null, note, price, null]).number;
        ws.getCell(r, 3).value = { formula: `IF(COUNT(E${r}:F${r})=0,"",MIN(E${r}:F${r}))`, result: price } as ExcelJS.CellFormulaValue;
      }
    };
    block("PLATE no tolerance, Q235, rasied face:1.6mm", [
      ['2"', "Flange 150#", 9.6, "Q235"],
      ['2 1/2"', "Flange 150#", 14.6, "Q235"],
      ['3"', "", 15.4, "Q235 (Flange 150#)"],
    ]);
    ws.addRow([]);
    block("PLATE no tolerance, Q235, rasied face:1.6mm", [['2"', "Flange 300#", 16, "Q235"]]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await file.xlsx.writeBuffer());
    return wb;
  }
  const want = [
    ['2" Flange 150#', 9.6, "Q235"],
    ['2 1/2" Flange 150#', 14.6, "Q235"],
    ['3" Flange 150#', 15.4, "Q235"],
    ['2" Flange 300#', 16, "Q235"],
  ];

  it("the inventory import: the item over A:B, the price from MIN PRICE, no title or heading lines", async () => {
    const { detectInventoryColumns, parseInventoryWorkbook } = await import("../inventory/excel-import");
    const wb = await priceList();
    assert.deepEqual(detectInventoryColumns(wb)[0].columns, { description: 1, unit_price: 3, note: 4 });
    const read = parseInventoryWorkbook(wb);
    assert.deepEqual(read.issues, []);
    assert.deepEqual(
      read.rows.map((r) => [r.data.description, r.data.unit_price, r.data.note]),
      want,
    );
  });

  it("the inventory import: B (the merge's second cell) picked by the AI or by hand reads the same", async () => {
    const { parseInventoryWorkbook } = await import("../inventory/excel-import");
    const wb = await priceList();
    const read = parseInventoryWorkbook(wb, [{ sheet: "Plate Flange", headerRow: 2, columns: { description: 2, unit_price: 3, note: 4 } }]);
    assert.deepEqual(read.rows.slice(0, 3).map((r) => r.data.description), ['2" Flange 150#', '2 1/2" Flange 150#', '3" Flange 150#']);
  });

  it("the quotation's enquiry import and the loading's quotation file read it the same way", async () => {
    const wb = await priceList();
    const [rows] = await excelSheets(Buffer.from(await wb.xlsx.writeBuffer()));
    assert.deepEqual(
      parseSheets([rows]).map((c) => [c.name, c.note]),
      want.map(([n, , note]) => [n, note]),
    );
    const q = readQuotationSheets([{ name: "Plate Flange", rows: sheetRows(wb.worksheets[0]) }]);
    assert.deepEqual(
      q?.lines.map((l) => [l.description, l.price, l.length]),
      want,
    );
  });

  it("item-cells: back over a merged heading; the kind from the note only after a bare size", () => {
    assert.deepEqual(itemColsAround(["SIZE", "SIZE", "MIN PRICE"], 1, 2), [0, 1]);
    assert.deepEqual(withKindFromNote('2"', "Q235 (Flange 150#)"), { item: '2" Flange 150#', note: "Q235" });
    assert.deepEqual(withKindFromNote('2" Flange 150#', "Q235 (A105)"), { item: '2" Flange 150#', note: "Q235 (A105)" });
    assert.deepEqual(withKindFromNote('2"', "Q235 (A105)"), { item: '2"', note: "Q235 (A105)" });
    assert.equal(joinCells(["PLATE no tolerance", "PLATE no tolerance"]), "PLATE no tolerance");
  });
});
