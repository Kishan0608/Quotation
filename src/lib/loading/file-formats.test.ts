import assert from "node:assert/strict";
import { describe, it } from "node:test";
import ExcelJS from "exceljs";
import type { Box } from "../import/layout";
import { readLoadingSheet } from "./china-file";
import { decodeText, fixLostDecimals, gridToWorkbook, linesToGrid, loadingFileKind, ocrFix, odsSheets, pagesToGrid, parseDelimited, rowKey, typedCell, withoutRepeats } from "./file-formats";
import { readLoadingWorkbook } from "./read-workbook";

describe("loadingFileKind: the files a loading takes", () => {
  it("by the name, and by the type when the name says nothing (a pasted screenshot)", () => {
    assert.equal(loadingFileKind("FPP258 DEEPAK.xlsx"), "excel");
    assert.equal(loadingFileKind("old.XLS"), "excel");
    assert.equal(loadingFileKind("list.ods"), "ods");
    assert.equal(loadingFileKind("list.csv"), "csv");
    assert.equal(loadingFileKind("cells.txt"), "text");
    assert.equal(loadingFileKind("scan.PDF"), "pdf");
    assert.equal(loadingFileKind("photo.jpeg"), "image");
    assert.equal(loadingFileKind("", "image/png"), "image");
  });
  it("not Excel's lock file, nor a Word file", () => {
    assert.equal(loadingFileKind("~$FPP258 DEEPAK.xlsx"), null);
    assert.equal(loadingFileKind("letter.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), null);
  });
});

describe("typedCell", () => {
  it("numbers as numbers, sizes and codes as text", () => {
    assert.equal(typedCell("1,234.50"), 1234.5);
    assert.equal(typedCell(" 92 "), 92);
    assert.equal(typedCell("-3.5"), -3.5);
    assert.equal(typedCell("0012"), "0012");
    assert.equal(typedCell("33X2.5MM"), "33X2.5MM");
    assert.equal(typedCell("2026-10-15"), "2026-10-15");
    assert.equal(typedCell("  "), null);
  });
});

describe("decodeText: UTF-8, UTF-16 and the Chinese GB18030 of Chinese Excel / WPS", () => {
  it("UTF-8 with and without its mark", () => {
    const body = new TextEncoder().encode("标准,92");
    assert.equal(decodeText(body), "标准,92");
    assert.equal(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, ...body])), "标准,92");
  });
  it("UTF-16 LE (Excel's Unicode Text)", () => {
    const text = "ITEMS\tQTY";
    const bytes = new Uint8Array(2 + text.length * 2);
    bytes.set([0xff, 0xfe]);
    for (let i = 0; i < text.length; i++) bytes[2 + i * 2] = text.charCodeAt(i);
    assert.equal(decodeText(bytes), text);
  });
  it("GB18030 / GBK", () => {
    assert.equal(decodeText(new Uint8Array([0xb1, 0xea, 0xd7, 0xbc, 0x2c, 0x39, 0x32])), "标准,92");
  });
});

describe("parseDelimited", () => {
  it("CSV with quoted commas and a line break in a cell", () => {
    const rows = parseDelimited('ITEMS,RMB/PCS,QTY\r\n"219X5.75MM","1,086.50",92\r\n"NOTE ""A""\nTWO LINES",,\r\n');
    assert.deepEqual(rows, [
      ["ITEMS", "RMB/PCS", "QTY"],
      ["219X5.75MM", 1086.5, 92],
      ['NOTE "A"\nTWO LINES'],
    ]);
  });
  it("cells copied out of Excel (tabs), and semicolons (European Excel)", () => {
    assert.deepEqual(parseDelimited("ITEMS\tQTY\n60X4MM\t10\n"), [
      ["ITEMS", "QTY"],
      ["60X4MM", 10],
    ]);
    assert.deepEqual(parseDelimited("ITEMS;QTY\n60X4MM;10"), [
      ["ITEMS", "QTY"],
      ["60X4MM", 10],
    ]);
  });
});

describe("odsSheets: a LibreOffice / WPS .ods sheet", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content><office:body><office:spreadsheet>
<table:table table:name="Loading"><table:table-column table:number-columns-repeated="3"/>
<table:table-row><table:table-cell table:number-columns-spanned="3" office:value-type="string"><text:p>FPP1 TEST &amp; CO</text:p></table:table-cell><table:covered-table-cell table:number-columns-repeated="2"/></table:table-row>
<table:table-row><table:table-cell office:value-type="string"><text:p>A<text:s text:c="2"/>B</text:p><office:annotation><text:p>a comment</text:p></office:annotation></table:table-cell><table:table-cell office:value-type="float" office:value="1234.5"><text:p>1,234.50</text:p></table:table-cell><table:table-cell office:value-type="date" office:date-value="2026-10-15T00:00:00"><text:p>15/10/26</text:p></table:table-cell><table:table-cell table:number-columns-repeated="1020"/></table:table-row>
<table:table-row table:number-rows-repeated="2"><table:table-cell office:value-type="string"><text:p>SAME</text:p></table:table-cell></table:table-row>
<table:table-row table:number-rows-repeated="1048570"><table:table-cell table:number-columns-repeated="1024"/></table:table-row>
</table:table></office:spreadsheet></office:body></office:document-content>`;
  it("values (numbers, dates, spaces), merges, repeated rows; comments and the empty rest left out", () => {
    const [s] = odsSheets(xml);
    assert.equal(s.name, "Loading");
    assert.deepEqual(s.rows, [["FPP1 TEST & CO"], ["A  B", 1234.5, "2026-10-15"], ["SAME"], ["SAME"]]);
    assert.deepEqual(s.merges, [[0, 0, 0, 2]]);
  });
});

// A word as a PDF / OCR gives it: 6 units a letter, 10 high, words 3 apart (one cell).
function line(y: number, cells: [number, string][]): Box[] {
  const out: Box[] = [];
  for (const [x, text] of cells) {
    let at = x;
    for (const w of text.split(" ")) {
      out.push({ text: w, x0: at, x1: at + w.length * 6, y0: y, y1: y + 10, conf: 90 });
      at += w.length * 6 + 3;
    }
  }
  return out;
}

describe("linesToGrid: a PDF's or a photo's words as the sheet's rows and cells", () => {
  const cols = [10, 150, 220, 290, 340, 410, 480];
  const row = (y: number, texts: string[]) => line(y, texts.map((t, i): [number, string] => [cols[i] + (i ? 5 : 0), t]).filter(([, t]) => t));
  const lines = [
    line(0, [[10, "FPP290 BALAJI 5TH SHIPMENT"]]),
    line(20, [[10, "2026-11-19 MSKU1234567 FOR CUSTOMER BALAJI"]]),
    line(40, cols.map((x, i): [number, string] => [x, ["ITEMS", "WT IN KGS", "RMB/PCS", "QTY", "TOTAL KG", "AMOUNT", "LENGTH"][i]])),
    row(60, ["325X5.75MM", "24", "86", "92", "2208", "7912", "840MM"]),
    row(80, ["219X5.75MM", "24", "86", "92", "2208", "", "标准"]),
  ];
  const grid = linesToGrid(lines);

  it("the title and the date line whole in A; every number under its heading", () => {
    assert.deepEqual(grid[0], ["FPP290 BALAJI 5TH SHIPMENT"]);
    assert.deepEqual(grid[1], ["2026-11-19 MSKU1234567 FOR CUSTOMER BALAJI"]);
    assert.deepEqual(grid[2], ["ITEMS", "WT IN KGS", "RMB/PCS", "QTY", "TOTAL KG", "AMOUNT", "LENGTH"]);
    assert.deepEqual(grid[3], ["325X5.75MM", 24, 86, 92, 2208, 7912, "840MM"]);
    assert.deepEqual(grid[4], ["219X5.75MM", 24, 86, 92, 2208, null, "标准"]);
  });

  it("the loading reader finds the container and the lines in it", () => {
    const sheet = readLoadingSheet(grid);
    assert.equal(sheet.items.length, 2);
    assert.equal(sheet.items[0].qty, 92);
    assert.equal(sheet.containers[0]?.number, "MSKU1234567");
  });
});

describe("linesToGrid: cells wrapped onto 2 or 3 lines go back into their row", () => {
  // A PDF of the China file: narrow heading cells wrap (centred), as does a long item name.
  const x = [10, 80, 150, 260, 330, 400, 460];
  const at = (y: number, cells: [number, string][]) => line(y, cells.map(([c, t]): [number, string] => [x[c], t]));
  const grid = linesToGrid([
    at(0, [[3, "WT"]]),
    at(6, [[1, "ITEMS"], [6, "LOADING"]]),
    at(12, [[0, "SUPPLIER"], [2, "ITEMS"], [3, "IN"], [4, "RMB/PCS"], [5, "QTY"]]),
    at(18, [[1, "NO."], [6, "CHARGES"]]),
    at(24, [[3, "KGS"]]),
    at(40, [[0, "FTY-21"], [1, "L2"], [2, "325X5.75MM"], [3, "24"], [4, "86"], [5, "92"], [6, "52"]]),
    at(56, [[2, "60X4MM 做"]]),
    at(62, [[0, "FTY-22"], [1, "L4"], [3, "3.2"], [4, "11"], [5, "1500"], [6, "0"]]),
    at(68, [[2, "标记"]]),
    at(84, [[5, "1592"], [6, "52"]]),
  ]);

  it("the heading reads WT IN KGS, ITEMS NO., LOADING CHARGES; the item one line; the totals stay apart", () => {
    assert.deepEqual(grid, [
      ["SUPPLIER", "ITEMS NO.", "ITEMS", "WT IN KGS", "RMB/PCS", "QTY", "LOADING CHARGES"],
      ["FTY-21", "L2", "325X5.75MM", 24, 86, 92, 52],
      ["FTY-22", "L4", "60X4MM 做标记", 3.2, 11, 1500, 0],
      [null, null, null, null, null, 1592, 52],
    ]);
  });
});

describe("pagesToGrid: screenshots / pages of one list, each its own size", () => {
  const xs = [10, 150, 220, 290, 340, 410, 480];
  const page1 = [
    line(0, xs.map((x, i): [number, string] => [x, ["ITEMS", "WT IN KGS", "RMB/PCS", "QTY", "TOTAL KG", "AMOUNT", "LENGTH"][i]])),
    line(20, xs.map((x, i): [number, string] => [x + (i ? 5 : 0), ["325X5.75MM", "24", "86", "92", "2208", "7912", "840MM"][i]])),
  ];
  // The next screenshot: no headings, 1.5 times as big, cropped further left, and no LENGTH on its lines.
  const at = (x: number) => (x - 10) * 1.5 + 40;
  const big = (y: number, texts: string[]): Box[] =>
    texts.flatMap((t, i) => (t ? [{ text: t, x0: at(xs[i] + (i ? 5 : 0)), x1: at(xs[i] + (i ? 5 : 0)) + t.length * 9, y0: y, y1: y + 15, conf: 90 }] : []));
  const page2 = [big(0, ["219X5.75MM", "16.5", "58.5", "120", "1980", "7020", ""]), big(30, ["60X4MM", "3.2", "11", "1500", "4800", "16500", ""])];

  it("the second page's values stand under the first page's headings", () => {
    assert.deepEqual(pagesToGrid([page1, page2]), [
      ["ITEMS", "WT IN KGS", "RMB/PCS", "QTY", "TOTAL KG", "AMOUNT", "LENGTH"],
      ["325X5.75MM", 24, 86, 92, 2208, 7912, "840MM"],
      ["219X5.75MM", 16.5, 58.5, 120, 1980, 7020],
      ["60X4MM", 3.2, 11, 1500, 4800, 16500],
    ]);
  });
});

describe("gridToWorkbook: a CSV loading list read like the Excel file", () => {
  it("the loading reader reads the workbook the cells make", () => {
    const rows = parseDelimited(
      ["FPP290 BALAJI 5TH SHIPMENT", "2026-11-19 MSKU1234567 FOR CUSTOMER BALAJI", "ITEMS,WT IN KGS,RMB/PCS,QTY,TOTAL KG,AMOUNT,LENGTH", "325X5.75MM,24,86,92,2208,7912,840MM", '219X5.75MM,24,"1,086.50",92,2208,,标准'].join("\n"),
    );
    const wb = gridToWorkbook(ExcelJS, [{ name: "Sheet1", rows }, { name: "Sheet1", rows: [["other"]] }]);
    assert.deepEqual(
      wb.worksheets.map((w) => w.name),
      ["Sheet1", "Sheet1 (2)"],
      "sheet names stay unique",
    );
    const sheet = readLoadingWorkbook(wb);
    assert.ok(sheet);
    assert.equal(sheet.items.length, 2);
    assert.equal(sheet.items[1].price, 1086.5);
    assert.equal(sheet.date, "2026-11-19");
  });
});

describe("withoutRepeats: the user's two screenshots, a container each (2026-12-07)", () => {
  const HEAD = ["ITEMS", "WT IN KGS", "RMP/PCS", "QTY", "TOTAL KG", "AMOUNT", "NOTE"];
  // As the AI copies each picture: its headings, its lines (¥ prices as printed), its totals line.
  const pic = (lines: string, totals: string[]) => [
    HEAD,
    ...lines
      .trim()
      .split("\n")
      .map((l) => l.split("|").map((c) => c.trim())),
    ["", "", "", ...totals, ""],
  ];
  const one = pic(
    `12"XSTD|50.00|￥175.00|21|1050.00|￥3,675.00|ISS
12"XSTD|50.00|￥175.00|9|450.00|￥1,575.00|ISS
273X4MM|11.00|￥48.00|110|1210.00|￥5,280.00|COMMERCIAL
219X5.75MM|10.10|￥40.00|100|1010.00|￥4,000.00|COMMERCIAL
325X6.5MM|37.00|￥130.00|16|592.00|￥2,080.00|ISS
219X4MM|6.80|￥29.20|110|748.00|￥3,212.00|COMMERCIAL
6"XSCH40|9.00|￥35.00|200|1800.00|￥7,000.00|ISS
165X4.75MM|5.00|￥19.20|800|4000.00|￥15,360.00|COMMERCIAL
60X4MM|0.43|￥1.85|4000|1720.00|￥7,400.00|COMMERCIAL
114X3.5MM|1.60|￥6.85|2000|3200.00|￥13,700.00|COMMERCIAL
140X3.5MM|2.60|￥10.20|500|1300.00|￥5,100.00|COMMERCIAL
114XSCH40 OIL PIPE|3.30|￥11.50|300|990.00|￥3,450.00|ISS
42X4MM|0.21|￥1.05|3000|630.00|￥3,150.00|COMMERCIAL
33X2.5MM|0.10|￥0.65|3000|300.00|￥1,950.00|COMMERCIAL
11/4"XSCH40|0.25|￥1.35|1500|375.00|￥2,025.00|ISS
76X4MM|0.78|￥3.55|1500|1170.00|￥5,325.00|COMMERCIAL
1"XSCH80|0.19|￥1.40|2000|380.00|￥2,800.00|ISS
89X4.25MM|1.15|￥4.60|2500|2875.00|￥11,500.00|COMMERCIAL
48X2.5MM|0.20|￥1.05|6000|1200.00|￥6,300.00|COMMERCIAL
21/2"XSCH80|1.55|￥8.20|300|465.00|￥2,460.00|ISS
6"XSCH40 1D|6.00|￥27.90|100|600.00|￥2,790.00|ISS
21/2"XSCH40 TEE|1.65|￥9.20|150|247.50|￥1,380.00|TEE
4"XSCH40 TEE|4.07|￥19.50|100|407.00|￥1,950.00|TEE
6"XSCH40 TEE|9.40|￥42.00|75|705.00|￥3,150.00|TEE`,
    ["28391", "27424.5", "116612"],
  );
  const two = pic(
    `457X5.8MM|56.00|￥245.00|20|1120.00|￥4,900.00|COMMERCIAL
406X5MM|35.00|￥150.00|20|700.00|￥3,000.00|COMMERCIAL
355X5MM|24.00|￥107.00|20|480.00|￥2,140.00|COMMERCIAL
8"XSCH40 1D|12.00|￥51.00|150|1800.00|￥7,650.00|ISS
273X4MM|11.00|￥48.00|84|924.00|￥4,032.00|COMMERCIAL
219X5.75MM|10.10|￥40.00|100|1010.00|￥4,000.00|COMMERCIAL
219XSCH40|18.00|￥64.50|100|1800.00|￥6,450.00|ISS
325X4MM|16.00|￥70.00|20|320.00|￥1,400.00|COMMERCIAL
165X3.75MM|4.00|￥14.60|1000|4000.00|￥14,600.00|COMMERCIAL
140X5MM|3.40|￥13.20|500|1700.00|￥6,600.00|COMMERCIAL
89X3MM|0.90|￥3.70|2000|1800.00|￥7,400.00|COMMERCIAL
60X2.5MM|0.28|￥1.55|3000|840.00|￥4,650.00|COMMERCIAL
76X4MM|0.78|￥3.55|1500|1170.00|￥5,325.00|COMMERCIAL
21/2"XSCH40|1.15|￥5.05|500|575.00|￥2,525.00|ISS
1"XSCH40|0.18|￥0.97|600|108.00|￥582.00|ISS
48X4MM|0.28|￥1.15|1650|462.00|￥1,897.50|COMMERCIAL
114X4.75MM|2.25|￥8.75|1800|4050.00|￥15,750.00|COMMERCIAL
114XSCH40 OIL PIPE|3.30|￥11.50|50|165.00|￥575.00|ISS
114XSCH40 OIL PIPE|3.30|￥11.50|250|825.00|￥2,875.00|ISS
48X4MM|0.28|￥1.15|3450|966.00|￥3,967.50|COMMERCIAL
2"XSCH40|0.60|￥2.90|1050|630.00|￥3,045.00|ISS
42X2.5MM|0.14|￥0.82|3000|420.00|￥2,460.00|COMMERCIAL
3/4"XSCH40|0.09|￥0.70|2000|180.00|￥1,400.00|ISS
1"XSCH40|0.18|￥0.95|2000|360.00|￥1,900.00|ISS
6"XSCH40 CAP|2.15|￥9.20|150|322.50|￥1,380.00|CAP
10"XSCH40 CAP|7.00|￥32.00|100|700.00|￥3,200.00|CAP`,
    ["25114", "27427.5", "113704"],
  );
  const typed = (page: string[][]) => page.map((r) => r.map(typedCell));

  it("each picture ends with its totals: two containers, every line in its own, ¥ prices read", () => {
    const sheet = readLoadingSheet(withoutRepeats([typed(one), typed(two)], rowKey).flat());
    assert.equal(sheet.containers.length, 2);
    assert.deepEqual(
      [0, 1].map((c) => sheet.items.filter((i) => i.container === c).length),
      [24, 26],
    );
    assert.deepEqual(
      [0, 1].map((c) => sheet.items.filter((i) => i.container === c).reduce((n, i) => n + (i.qty ?? 0), 0)),
      [28391, 25114],
    );
    const first = sheet.items[0];
    assert.deepEqual([first.description, first.weight_kg, first.price, first.qty, first.length], ['12"XSTD', 50, 175, 21, "ISS"]);
    const last = sheet.items[sheet.items.length - 1];
    assert.deepEqual([last.description, last.price, last.qty, last.length, last.container], ['10"XSCH40 CAP', 32, 100, "CAP", 1]);
  });

  it("a page that goes on with the same table (no totals yet) drops its repeated headings: one container", () => {
    const cont = typed(one.slice(0, 13));
    const rest = typed([HEAD, ...one.slice(13)]);
    const sheet = readLoadingSheet(withoutRepeats([cont, rest], rowKey).flat());
    assert.equal(sheet.containers.length, 1);
    assert.equal(sheet.items.length, 24);
  });
});

describe("ocrFix: OCR's misreads in the user's screenshots", () => {
  it("ISS, sizes, schedules and ¥ prices as printed", () => {
    assert.deepEqual(
      ["18S", "219X5.75SMM", "165X4.7SMM", "114X3.5SMM", "165X3.7SMM", "406XSMM", "457XS5.8MM", '1"XSCHS80', "60X4 MM", '6" XSCH40 CAP', "¥ 175.00", "COMMERCIAL", '12"XSTD', "114XSCH40 OIL PIPE"].map(ocrFix),
      ["ISS", "219X5.75MM", "165X4.75MM", "114X3.5MM", "165X3.75MM", "406X5MM", "457X5.8MM", '1"XSCH80', "60X4MM", '6"XSCH40 CAP', "¥175.00", "COMMERCIAL", '12"XSTD', "114XSCH40 OIL PIPE"],
    );
  });
});

describe("fixLostDecimals: a decimal point OCR lost, put back from the line's own figures", () => {
  it("price from AMOUNT / QTY, weight from TOTAL KG / QTY; a per-ton line stays", () => {
    const rows = fixLostDecimals([
      ["ITEMS", "WT IN KGS", "RMP/PCS", "QTY", "TOTAL KG", "AMOUNT", "NOTE"],
      ["76X4MM", 0.78, "¥355", 1500, 1170, "¥5,325.00", "COMMERCIAL"],
      ["219X5.75MM", 165, 58.5, 120, 1980, 7020, "ISS"],
      ["114X3.5MM", 1.6, 6.85, 2000, 3200, 1370000, "COMMERCIAL"],
      ["PIPE 219X6MM", 200, 4500, 10, 2000, 9000, ""],
    ]);
    assert.deepEqual(rows[1].slice(1, 6), [0.78, 3.55, 1500, 1170, "¥5,325.00"]);
    assert.deepEqual(rows[2].slice(1, 6), [16.5, 58.5, 120, 1980, 7020]);
    assert.equal(rows[3][5], 13700);
    assert.deepEqual(rows[4], ["PIPE 219X6MM", 200, 4500, 10, 2000, 9000, ""]);
  });
});

describe("readLoadingSheet: every price heading the China team has used", () => {
  // Tally over the user's 309 loading files: RMP/PCS 268, RMB/PCS 34, RMB/T 7, a bare RMB 2 (FPP287 CA(MAYANK)).
  const read = (price: string) =>
    readLoadingSheet([
      ["FPP287 CA(MAYANK)"],
      ["SUPPLIER", "ITEMS NO.", "ITEMS", "WT IN KGS", price, "QTY", "TOTAL KG", "AMOUNT"],
      ["S1", "A-1", "325X5.75MM", 24, 86, 92, 2208, 7912],
    ]).items[0]?.price;
  it("RMP/PCS, RMB/PCS, RMB/T and a bare RMB all give the line its price", () => {
    for (const h of ["RMP/PCS", "RMB/PCS", "RMB/PC", "RMB/T", "RMB", "RMP"]) assert.equal(read(h), 86, h);
  });
});
