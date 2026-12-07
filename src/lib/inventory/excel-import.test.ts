import assert from "node:assert/strict";
import { describe, it } from "node:test";
import ExcelJS from "exceljs";
import { parseInventoryWorkbook } from "./excel-import";

/** A price list like 2026-6-4 GROUP WISE ITEM.xlsx: one sheet per group, "Particulars | RATE". */
function groupWiseWorkbook() {
  const wb = new ExcelJS.Workbook();
  const sheet = (name: string, rows: (string | number)[][]) => {
    const ws = wb.addWorksheet(name);
    rows.forEach((r) => ws.addRow(r));
    return ws;
  };
  sheet("1D", [
    ["Particulars", "RATE"],
    ['8" B/w Elbow S-20 1D', 45],
    ['10" B/w Elbow S-20 1D', 75],
  ]);
  // Heading on the second row, under a title.
  sheet("U BEND", [["180°"], ["Particulars", "RATE"], ['2" U Bend S-40', 7]]);
  sheet("Notes", [["Prices valid till Dec"]]);
  sheet("Old", [
    ["Particulars", "RATE"],
    ["Hidden item", 1],
  ]).state = "hidden";
  return wb;
}

describe("inventory Excel with several sheets", () => {
  it("reads every visible sheet with an item heading (Particulars too), not only the first", () => {
    const r = parseInventoryWorkbook(groupWiseWorkbook());
    assert.deepEqual(r.sheets, ["1D", "U BEND"]);
    assert.deepEqual(
      r.rows.map((x) => [x.sheet, x.data.description, x.data.unit_price]),
      [
        ["1D", '8" B/w Elbow S-20 1D', 45],
        ["1D", '10" B/w Elbow S-20 1D', 75],
        ["U BEND", '2" U Bend S-40', 7],
      ],
    );
  });

  it("a one-sheet file reads as before, rows without a sheet label", () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Sheet1");
    ws.addRow(["ITEMS", "WT IN KGS", "RMB/PCS", "QTY"]);
    ws.addRow(["114X3.5MM", 1.65, 6.9, 100]);
    const r = parseInventoryWorkbook(wb);
    assert.equal(r.sheetName, "Sheet1");
    assert.deepEqual(r.rows.map((x) => [x.sheet, x.data.description, x.data.stock_qty]), [[undefined, "114X3.5MM", 100]]);
  });
});

describe("the actual thickness column (renamed from Actual Weight, 2026-12-05)", () => {
  it("is read under either title: the app's own download says ACTUAL THICKNESS, older files Actual Weight", () => {
    for (const title of ["ACTUAL THICKNESS", "Actual Weight", "Actual Wt"]) {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("Sheet1");
      ws.addRow(["ITEMS", "WT IN KGS", "RMB/PCS", "QTY", title, "NOTE"]);
      ws.addRow(["165X4.75MM", 5.1, 18.7, 10, "4.4-4.6MM", "440MM"]);
      const r = parseInventoryWorkbook(wb);
      assert.equal(r.rows[0]?.data.actual_weight, "4.4-4.6MM", title);
    }
  });
});
