import assert from "node:assert/strict";
import { describe, it } from "node:test";
import ExcelJS from "exceljs";
import { blankLine } from "../../components/quotation/line-utils";
import { computeTotals } from "../quotation/calc";
import { chinaDocument } from "../quotation/china-document";
import { buildQuotationWorkbook } from "../quotation/export-excel";
import type { CompanyInfo, QuoteDocument, QuoteHeader, QuoteLine } from "../quotation/types";
import { readQuotationSheets } from "./quotation-file";
import { sheetRows } from "./read-workbook";

const company = { company_name: "Co", base_currency: "CNY", signature_image: null } as unknown as CompanyInfo;
const header = {
  adjustments: [],
  exchange_rate: 1,
  currency: "CNY",
  sheet_names: ["Ramesh", "Sheet 2"],
  extra_columns: [],
  hidden_columns: [],
  column_titles: {},
  customer_name: "Kamala Fittings",
  contact_person: "Ramesh",
  notes: "",
  terms: "",
} as unknown as QuoteHeader;
const line = (over: Partial<QuoteLine>): QuoteLine => ({ ...blankLine(0), description: '2"XSCH40', qty: 10, unit_weight_kg: 0.6, ...over });
const lines = [
  line({ base_price: 5.7, unit_price: 6.27, remarks: "标准", actual_weight: "3.4-3.6MM" }),
  line({ description: '3"XSCH40', base_price: 3.6, unit_price: 3.96, qty: 5 }),
  line({ sheet: 1, description: '4"XSCH40', base_price: 9, unit_price: 9.9, qty: 2 }),
];
const doc: QuoteDocument = { quoteNo: "QT-7", preparedBy: null, header, lines, totals: computeTotals(lines, header), company };

const sheetsOf = (wb: ExcelJS.Workbook) => wb.worksheets.map((ws) => ({ name: ws.name, rows: sheetRows(ws) }));

describe("the user's own quotation file (a loading's quotation prices)", () => {
  it("the panel's download, a price rounded in Excel: the customer sheets' lines at the file's prices, China prices from the China sheet", async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await buildQuotationWorkbook(doc, chinaDocument(doc)));
    // The user rounds 6.27 to 6.30 on the customer's sheet.
    const ramesh = wb.getWorksheet("Ramesh")!;
    ramesh.eachRow((row) => row.eachCell((cell) => {
      if (cell.value === 6.27) cell.value = 6.3;
    }));
    const q = readQuotationSheets(sheetsOf(wb));
    assert.ok(q);
    assert.equal(q.quoteNo, "QT-7");
    assert.equal(q.chinaOnly, false);
    assert.deepEqual(
      q.lines.map((l) => [l.description, l.price, l.qty, l.china_price]),
      [
        ['2"XSCH40', 6.3, 10, 5.7],
        ['3"XSCH40', 3.96, 5, 3.6],
        // The panel's China sheet has the first sheet's lines only.
        ['4"XSCH40', 9.9, 2, null],
      ],
    );
    assert.deepEqual([q.lines[0].length, q.lines[0].actual_weight, q.lines[0].weight_kg], ["标准", "3.4-3.6MM", 0.6]);
  });

  it("a quotation typed by hand: its own headings, a group heading, a total row; only a China price sheet", () => {
    const rows = [
      ["SKF IRON AND MINING"],
      ["Quotation No: SKF/Q/88"],
      [],
      ["S.NO", "DESCRIPTION", "LENGTH", "QUANTITY", "UNIT PRICE", "AMOUNT"],
      [null, "M.S PIPE FITTINGS"],
      [1, '6"XSCH40 TEE', "COMMERCIAL", 20, "¥ 34.50", 690],
      [2, "219X5.75MM", "", "46", "28.5", 1311],
      [null, "TOTAL", null, 66, null, 2001],
      [3, "after the total", "", 1, 1, 1],
    ];
    const q = readQuotationSheets([{ name: "Sheet1", rows }]);
    assert.ok(q);
    assert.equal(q.quoteNo, "SKF/Q/88");
    assert.deepEqual(q.lines.map((l) => [l.description, l.length, l.qty, l.price]), [
      ['6"XSCH40 TEE', "COMMERCIAL", 20, 34.5],
      ["219X5.75MM", "", 46, 28.5],
    ]);
    const china = readQuotationSheets([{ name: "China", rows }]);
    assert.ok(china?.chinaOnly);
    assert.deepEqual(china.lines.map((l) => [l.price, l.china_price]), [[null, 34.5], [null, 28.5]]);
    assert.equal(readQuotationSheets([{ name: "Notes", rows: [["just text"], ["no table here"]] }]), null);
  });
});

describe("readQuotationSheets: a quotation read from a picture (the user's screenshots, 2026-12-08)", () => {
  it("prices with the wide ￥ sign, with or without a space after it, are numbers", () => {
    const rows = [
      ["ITEMS", "WT IN KGS", "RMP/PCS", "QTY", "TOTAL KG", "AMOUNT", "NOTE"],
      ["457X5.8MM", 56, "￥245.00", 20, 1120, "￥4,900.00", "COMMERCIAL"],
      ["12\"XSTD", 50, "￥ 175.00", 21, 1050, "￥ 3,675.00", "ISS"],
      ["1\"XSCH40", 0.18, "¥0.97", 600, 108, "¥582.00", "ISS"],
    ];
    const q = readQuotationSheets([{ name: "Sheet1", rows }]);
    assert.deepEqual(q?.lines.map((l) => [l.description, l.weight_kg, l.price, l.qty, l.length]), [
      ["457X5.8MM", 56, 245, 20, "COMMERCIAL"],
      ['12"XSTD', 50, 175, 21, "ISS"],
      ['1"XSCH40', 0.18, 0.97, 600, "ISS"],
    ]);
  });

  it('the text reader\'s headings without spaces ("WTINKGS") still find the weights', () => {
    const rows = [
      ["ITEMS", "WTINKGS", "RMP/PCS", "QTY", "TOTALKG", "AMOUNT", "NOTE"],
      ["457X5.8MM", 56, "¥245.00", 20, 1120, "¥4,900.00", "COMMERCIAL"],
    ];
    assert.deepEqual(readQuotationSheets([{ name: "Sheet1", rows }])?.lines.map((l) => [l.weight_kg, l.price, l.qty]), [[56, 245, 20]]);
  });
});
