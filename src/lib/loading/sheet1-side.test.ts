import assert from "node:assert/strict";
import { describe, it } from "node:test";
import ExcelJS from "exceljs";
import { readLoadingWorkbook } from "./read-workbook";
import { buildSheet1 } from "./sheet1";
import type { LoadingContainer, LoadingItem } from "./types";
import { display, evaluate } from "./workbook";

const container = (actual_weight: number | null): LoadingContainer => ({ date: "2026-11-19", number: "TGBU3536857", seal: "", label: "CA(T)", actual_weight });
const line = (description: string, length: string, actual_weight = ""): LoadingItem => ({ description, weight_kg: 1, price: 2, qty: 10, length, actual_weight, container: 0 });
const base = { title: "FPP289 CA(T)", loading_date: "2026-11-19", items: [line("219X5.75MM 做标记", "标准", "5.2-5.5MM"), line("60X4MM", "COMMERCIAL")], containers: [container(28.3)] };

describe("Sheet1 with the uploaded file's details on the right, as the user's FPP289", () => {
  const { sheet } = buildSheet1({
    ...base,
    client_info: "D P GLOBAL TRADE\nBUILDING NO 29\nNAKA, VILLAGE DAPODE\nMaharashtra, 421302\nGSTIN 27AAQFD1658P1ZO",
    client_info_2: "E-MAIL - dpgimpex69@example.com\nIEC CODE-AAQFD1658P",
    shipping_line: "HUAXUN-TSL-SHIPPING LINE",
    bl_no: "SITGTXCC636133",
    container_type: "1X 20FT CONT",
  });
  const at = (a: string) => sheet.cells[a]?.v ?? sheet.cells[a]?.f;

  it("the title and the date bands stand over A:G; the client's lines in H and I", () => {
    assert.ok(sheet.merges.includes("A1:G1") && sheet.merges.includes("A2:G3") && sheet.merges.includes("A4:G5"));
    assert.deepEqual([at("H1"), at("H5"), at("I1"), at("I2")], ["D P GLOBAL TRADE", "GSTIN 27AAQFD1658P1ZO", "E-MAIL - dpgimpex69@example.com", "IEC CODE-AAQFD1658P"]);
    assert.equal(at("H6"), "ACTUAL THICKNESS", "a 5-line client block leaves the heading");
  });

  it("the shipping line, B/L number and container type under it; ACTUAL WEIGHT on the total row", () => {
    assert.deepEqual([at("I7"), at("I8"), at("I9")], ["HUAXUN-TSL-SHIPPING LINE", "B/L NUMBER： SITGTXCC636133", "CONTAINER TYPE： 1X 20FT CONT"]);
    const total = 10; // heading 6, lines 7-8, a spare row 9, totals 10
    assert.deepEqual([at(`H${total}`), at(`I${total}`), at(`J${total}`), at(`K${total}`), at(`L${total}`)], ["ACTUAL WEIGHT", 28.3, `=I${total}`, "TONS", "ON B/L"]);
    assert.equal(sheet.cells[`J${total}`].s?.color, "#FF0000");
    assert.equal(sheet.cols, 12);
  });

  it("the lines and their totals in blue as on the user's files; the headings and ACTUAL THICKNESS black", () => {
    const color = (a: string) => sheet.cells[a]?.s?.color ?? null;
    assert.deepEqual(["A7", "B7", "C7", "D7", "E7", "F7", "G7"].map(color), Array(7).fill("#0000FF"));
    assert.deepEqual([color("D10"), color("E10"), color("F10")], ["#0000FF", "#0000FF", "#0000FF"]);
    assert.deepEqual([color("A6"), color("H7")], [null, null]);
  });

  it("the thickness range stays in H; names and notes show in English", () => {
    assert.equal(at("H7"), "5.2-5.5MM");
    assert.equal(at("A7"), "219X5.75MM WITH MARKING");
    assert.equal(at("G7"), "STANDARD");
  });
});

describe("Sheet1 without file details (a new loading): the plain sheet", () => {
  const { sheet } = buildSheet1(base);
  it("title over A:H, nothing right of H, 8 columns", () => {
    assert.ok(sheet.merges.includes("A1:H1"));
    assert.equal(Object.keys(sheet.cells).some((a) => /^[I-Z]\d/.test(a)), false);
    assert.equal(sheet.cols, 8);
  });
});

describe("an uploaded China file: every text at the side and under the table comes, where the file has it (FPP290 BALAJI)", () => {
  // The China team's layout: SUPPLIER | ITEMS NO. | ITEMS .. NOTE | LOADING CHARGES | TOTAL, then the wall in L.
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sheet1");
  const put = (a: string, v: ExcelJS.CellValue) => (ws.getCell(a).value = v);
  put("A1", "FPP290 BALAJI 5TH SHIPMENT");
  put("L1", "SKF IRON AND MINING PRIVATE LIMITED");
  put("M1", "GST Number - 24ABMCS3490C1ZC");
  put("A2", "2026-11-19发货明细 FOR CUSTOMER BALAJI");
  put("A4", "1.箱号：SITU2756967铅封:SITA083526");
  ["SUPPLIER", "ITEMS NO.", "ITEMS", "WT IN KGS", "RMB/PCS", "QTY", "TOTAL KG", "AMOUNT", "NOTE", "LOADING CHARGES-", "TOTAL"].forEach((h, i) => (ws.getCell(6, i + 1).value = h));
  put("N6", "HUAXUN-SITC- SHIPPING LINE");
  const row = (r: number, name: string, wall: string) => {
    put(`A${r}`, "FTY-21");
    put(`B${r}`, "L2");
    put(`C${r}`, name);
    put(`D${r}`, 24);
    put(`E${r}`, 86);
    put(`F${r}`, 92);
    put(`I${r}`, "840MM");
    put(`J${r}`, 52);
    put(`L${r}`, wall);
  };
  row(7, "325X5.75MM", "5.2-5.5MM");
  row(8, "219X5.75MM", "5.2-5.3MM");
  put("N7", "B/L NUMBER：SITGTXCC636133");
  put("N8", "CONTAINER TYPE：2X 20FT CONT");
  put("F9", { formula: "SUM(F7:F8)", result: 184 });
  put("L9", "ACTUAL WEIGHT");
  put("M9", 27.385);
  put("N9", { formula: "M9", result: 27.385 });
  ws.getCell("N9").font = { bold: true, color: { argb: "FFFF0000" } };
  put("O9", "TONS");
  put("P9", "ON B/L");
  ws.mergeCells("I10:J10");
  put("I10", "LOADING CHARGES AND TAKE WEIGHT+");
  put("K10", 2320);
  put("G20", "总货值：");
  put("H20", 45646);
  ws.getCell("H20").numFmt = '"$"#,##0;-"$"#,##0';

  const sheet = readLoadingWorkbook(wb)!;
  const draw = (items = sheet.items) => {
    const { sheet: s1 } = buildSheet1({ containers: sheet.containers, items, loading_date: sheet.date, title: sheet.title });
    const value = evaluate({ sheets: [s1] });
    const all = Object.keys(s1.cells).map((a) => display(value("Sheet1", a), s1.cells[a].s?.fmt));
    return { s1, all, at: (a: string) => display(value("Sheet1", a), s1.cells[a]?.s?.fmt) };
  };

  it("the client's lines in H / I and the shipping lines in J beside the first lines, as the client's Sheet1 has them", () => {
    const { at } = draw();
    assert.deepEqual([at("H1"), at("I1")], ["SKF IRON AND MINING PRIVATE LIMITED", "GST Number - 24ABMCS3490C1ZC"]);
    assert.deepEqual([at("J6"), at("J7"), at("J8")], ["HUAXUN-SITC- SHIPPING LINE", "B/L NUMBER：SITGTXCC636133", "CONTAINER TYPE：2X 20FT CONT"]);
    assert.deepEqual([at("H7"), at("H8")], ["5.2-5.5MM", "5.2-5.3MM"], "H beside the lines stays the measured wall");
  });

  it("ACTUAL WEIGHT on the totals row, its red copy a formula; 总货值 under the table with its $ format", () => {
    const { s1, at } = draw();
    // No spare row before the totals (2026-12-19): the totals row is 9, as the file's.
    assert.deepEqual([at("H9"), at("I9"), at("J9"), at("K9"), at("L9")], ["ACTUAL WEIGHT", "27.385", "27.385", "TONS", "ON B/L"]);
    assert.equal(s1.cells.J9.f, "=I9");
    assert.equal(s1.cells.J9.s?.color, "#FF0000");
    // File row 20 is 11 rows under its totals row 9.
    assert.deepEqual([at("E20"), at("F20")], ["总货值：", "$45,646"]);
  });

  it("the China team's own columns stay out (SUPPLIER, ITEMS NO., LOADING CHARGES, TOTAL)", () => {
    const { all } = draw();
    assert.equal(all.some((t) => /LOADING CHARGES|FTY-21|^L2$|^2320$/.test(t)), false);
  });

  it("a line taken out: the totals-row cells move up with the totals row", () => {
    const { s1, at } = draw(sheet.items.slice(0, 1));
    assert.deepEqual([at("H8"), at("I8"), at("J8")], ["ACTUAL WEIGHT", "27.385", "27.385"]);
    assert.equal(s1.cells.J8.f, "=I8");
    assert.equal(at("E19"), "总货值：");
  });
});

describe("a file with a line of its own under the title (FPP314 KUPARAMJI, the user, 2026-12-25)", () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sheet1");
  const put = (a: string, v: ExcelJS.CellValue) => (ws.getCell(a).value = v);
  put("A1", "FPP314 KUPARAMJI 1ST SHIPMENT");
  put("A2", "KUPARAMJI ORDER");
  ws.mergeCells("A2:K2");
  ws.getCell("A2").font = { size: 20, color: { argb: "FFFF0000" } };
  put("A3", "2026-12-18发货明细 FOR CUSTOMER KUPARAMJI");
  put("A5", "1.箱号：EGSU3339247 铅封：EMCGFM8565 LOAD IN SIKAI ①箱");
  ["MONTEX FORGE", "SILVER SPRING", "PLOT NO.G-6", "Taloja", "City:Taloja", "Postal Code", "Country: India"].forEach((t, i) => put(`L${i + 1}`, t));
  ["SUPPLIER", "ITEMS NO.", "ITEMS", "WT IN KGS", "RMB/PCS", "QTY", "TOTAL KG", "AMOUNT", "NOTE", "LOADING CHARGES", "TOTAL"].forEach((h, i) => (ws.getCell(7, i + 1).value = h));
  put("C8", "18X39.7MM FLANGE");
  put("D8", 10);
  put("E8", 20);
  put("F8", 3);
  put("M9", "HUAXUN-EMC-SHIPPING LINE");
  put("M10", "BL NUMBER：141601531889A");
  put("M11", "CONTAINER TYPE：1X 20FT CONT.");
  put("F12", 3);
  const read = readLoadingWorkbook(wb)!;
  const doc = { containers: read.containers, items: read.items, loading_date: read.date, title: read.title };
  const { sheet, layout } = buildSheet1(doc);
  const at = (a: string) => sheet.cells[a]?.v;

  it("no line is lost: every line keeps the file's own row", () => {
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map((r) => at(`H${r}`)), ["MONTEX FORGE", "SILVER SPRING", "PLOT NO.G-6", "Taloja", "City:Taloja", "Postal Code", "Country: India"]);
    assert.equal(at("A2"), "KUPARAMJI ORDER");
    assert.equal(sheet.cells.A2.s?.color, "#FF0000");
    assert.ok(sheet.merges.includes("A2:G2") && sheet.merges.includes("A3:G4"));
    assert.deepEqual([layout.blocks[0].dateRow, layout.blocks[0].headRow, at("A7"), at("A8")], [3, 7, "ITEMS", "18X39.7MM FLANGE"]);
  });

  it("BL NUMBER and a container type lower down are read", () => {
    assert.deepEqual([read.blNo, read.containerType], ["141601531889A", "1X 20FT CONT."]);
  });

  it("column widths typed on the screen are Sheet1's, also past its last column", () => {
    const wide = buildSheet1({ ...doc, containers: doc.containers.map((c) => ({ ...c, col_widths: { "0": 60, "30": 20 } })) }).sheet;
    assert.deepEqual([wide.widths[0], wide.widths[1], wide.widths[30]], [60, sheet.widths[1], 20]);
  });
});
