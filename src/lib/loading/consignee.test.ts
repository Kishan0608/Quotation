import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { groupBulkFiles, type BulkFile } from "./bulk";
import { addressInDetails, addressRows, applyConsigneeToSheets, sameCompany, withConsigneeAddress } from "./consignee";
import { newLoading } from "./defaults";
import { withLoadingFile } from "./from-file";
import { buildInvoiceSheets } from "./invoice-sheets";
import type { MergedSheet } from "./merge-sheets";
import type { LoadingItem } from "./types";
import { display, evaluate, evaluateFormula } from "./workbook";

const MONTEX = "MONTEX FORGE INDUSTRIES\nSILVER SPRING COMPLEX\nPLOT NO.G-6, GALA NO.B-44, TALOJA MIDC,OPP DENA BANK, TALOJA, Raigad, Maharashtra\nTaloja AV Sub Post Office\nCity:Taloja\nPostal Code: 410208\nCountry: India";
const fresh = () => {
  const doc = newLoading({ loadingNo: 314, date: "2026-12-18", rate: 6.8 });
  return { ...doc, sheets: buildInvoiceSheets(doc) };
};
const cellsOf = (wb: ReturnType<typeof buildInvoiceSheets>, sheet: string) => {
  const value = evaluate(wb);
  return ["A8", "A9", "A10"].map((a) => display(value(sheet, a)));
};

describe("the consignee's address (the user, 2026-12-25)", () => {
  it("the client's details without phones, tax numbers and labels", () => {
    assert.deepEqual(addressInDetails(MONTEX), ["SILVER SPRING COMPLEX", "PLOT NO.G-6, GALA NO.B-44, TALOJA MIDC, OPP DENA BANK, TALOJA, Raigad, Maharashtra", "Taloja AV Sub Post Office", "410208", "India"]);
    assert.deepEqual(addressInDetails("SKF\nAdd - 13, SY NO 76-77 1305, Surat, CITY - Surat,\nSTATE - Gujarat, 395010\nIEC - ABMCS3490C\nPAN - ABMCS3490C\nGSTIN : 19AFE"), ["13, SY NO 76-77 1305, Surat", "Gujarat, 395010"]);
    assert.deepEqual(addressInDetails("D\n9 RADHE IND ESTATE\nGIDC VATVA 382445, MO : 9099728954,079-40049232"), ["9 RADHE IND ESTATE", "GIDC VATVA 382445"]);
  });
  it("lines that fit stay; a long one is shared over the two lines", () => {
    assert.deepEqual(addressRows(["BUILDING NO. 29", "DAPODE", "THANE"]), ["BUILDING NO. 29", "DAPODE, THANE"]);
    const [a, b] = addressRows(["PLOT NO.G-6, GALA NO.B-44, TALOJA MIDC,OPP DENA BANK, TALOJA, Raigad, Maharashtra"]);
    assert.ok(a.length < 60 && b.length < 60 && `${a} ${b}`.replace(/\s/g, "") === "PLOTNO.G-6,GALANO.B-44,TALOJAMIDC,OPPDENABANK,TALOJA,Raigad,Maharashtra");
  });
  it("only a name on the sheets: the customer list's address, else Sheet1's client; every sheet shows it", () => {
    const wb = applyConsigneeToSheets(fresh().sheets, "Montex Forge Industries");
    const fromSheet1 = withConsigneeAddress(wb, { clientInfo: MONTEX, customer: { name: "Montex Forge Industries", address: null } });
    for (const s of ["Performa", "ACT INV", "INVOICE", "Packing List"]) {
      const [name, a, b] = cellsOf(fromSheet1, s);
      assert.equal(name, "Montex Forge Industries", s);
      assert.ok(a.startsWith("SILVER SPRING COMPLEX, PLOT NO.G-6") && b.endsWith("410208, India"), `${s}: ${a} / ${b}`);
    }
    const listed = withConsigneeAddress(wb, { clientInfo: MONTEX, customer: { name: "MONTEX FORGE INDUSTRIES", address: "Office 5\nMumbai" } });
    assert.deepEqual(cellsOf(listed, "ACT INV"), ["Montex Forge Industries", "Office 5", "Mumbai"]);
  });
  it("another company's address never goes under the name, and an address there stays", () => {
    const wb = applyConsigneeToSheets(fresh().sheets, "S.K & SONS");
    assert.equal(withConsigneeAddress(wb, { clientInfo: MONTEX }), wb);
    const own = applyConsigneeToSheets(fresh().sheets, "MONTEX FORGE INDUSTRIES\nMy address");
    assert.equal(withConsigneeAddress(own, { clientInfo: MONTEX }), own);
    assert.ok(sameCompany("D.P.GLOBAL TRADE", "D P Global Trade") && sameCompany("ABC PVT LTD", "ABC PRIVATE LIMITED") && !sameCompany("", ""));
  });
});

describe("no #NAME? when the details are empty", () => {
  it("the Performa's Delivery is blank, and shows the shipping when there is one", () => {
    const doc = fresh();
    assert.equal(display(evaluate(doc.sheets)("Performa", "D9")), "");
    const get = (_s: string | null, r: string) => (r === "D12" ? "BY SEA " : r === "D13" ? "TO MUNDRA" : null);
    assert.equal(evaluateFormula(`=TRIM('ACT INV'!D12&" "&'ACT INV'!D13)`, get), "BY SEA TO MUNDRA");
    const accounting = '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)';
    assert.deepEqual([display(0, accounting), display(5, accounting), display(192806.00499999998, "#,##0.00")], ["$ -", "$5.00", "192,806.01"]);
  });
});

const sheetOf = (no: number | null, number = ""): MergedSheet => ({
  loadingNo: no, series: no ? "FPP" : null, title: no ? `FPP${no} KUPARAMJI 1ST SHIPMENT（LOADING FROM WAREHOUSE-2)` : "KUPARAMJI", date: "2026-12-18",
  containers: [{ date: "2026-12-18", number, seal: "", label: "", actual_weight: null }],
  items: [{ description: '2"XSCH40', weight_kg: 1, price: 2, qty: 3, length: "", actual_weight: "", container: 0, sheetLength: "", china: true }],
  clientInfo: MONTEX.split("\n"), clientInfo2: [], shippingLine: "", blNo: "141601531889A", containerType: "1X 20FT CONT.", china: true,
  frame: { heads: [], totals: [], grand: null, table: [], side: null }, goodsUsd: 5000, goodsCount: 1,
});
const file = (name: string, no: number | null, number = ""): BulkFile => ({ name, sheet: sheetOf(no, number), invoiceSheets: null, scanned: false });

describe("Upload bulk", () => {
  it("one loading per number, lowest first; a file per container together; the file name's number when the title has none", () => {
    const g = groupBulkFiles([file("b.xlsx", 322), file("a1.xlsx", 321, "AAAA1111111"), file("none.xlsx", null), file("a2.xlsx", 321, "BBBB2222222"), file("FPP323 X 2026-12-20.xlsx", null)]);
    assert.deepEqual(g.map((x) => x.loading_no), [321, 322, 323, null]);
    assert.deepEqual([g[0].names, g[0].sheet.containers.map((c) => c.number)], [["a1.xlsx", "a2.xlsx"], ["AAAA1111111", "BBBB2222222"]]);
  });
  it("a file and its REVISED one: only the newest counts", () => {
    const [g] = groupBulkFiles([file("FPP321 KA 2026-12-6.xlsx", 321, "AAAA1111111"), file("FPP321 REVISED_2 KA 2026-12-6.xlsx", 321, "CCCC3333333"), file("FPP321 REVISED KA 2026-12-06.xlsx", 321, "AAAA1111111")]);
    assert.deepEqual([g.names, g.sheet.containers.length], [["FPP321 REVISED_2 KA 2026-12-6.xlsx"], 1]);
    assert.equal(g.older.length, 2);
  });
  it("a file makes the whole loading: title, consignee with its address, B/L and USD Amount", () => {
    const s = sheetOf(314);
    const doc = withLoadingFile(fresh(), { sheet: s, fileSheets: null, items: s.items as LoadingItem[], containers: s.containers, party: "KUPARAMJI", partyFromFile: true, loadingNo: 314, series: "FPP", last: null, customer: null, isNew: true });
    assert.deepEqual([doc.title, doc.customer_name, doc.party], ["FPP314 KUPARAMJI 1ST SHIPMENT", "MONTEX FORGE INDUSTRIES", "KUPARAMJI"]);
    const act = doc.sheets.sheets.find((x) => x.name === "ACT INV")!;
    assert.equal(act.cells.D9.v, "141601531889A");
    assert.ok(cellsOf(doc.sheets, "INVOICE")[1].startsWith("SILVER SPRING"));
    assert.ok(Object.values(act.cells).some((c) => c.v === "5000 ONLY."));
  });
});

describe("ACT INV: at most 5 empty lines above the total", () => {
  it("the rows between go, every figure stays, also where other sheets read ACT INV", async () => {
    const { compactAct, totalRowOf } = await import("./invoice-sheets");
    const wb = fresh().sheets;
    const act = wb.sheets.find((s) => s.name === "ACT INV")!;
    const total = totalRowOf(act)!;
    const cells = { ...act.cells, E16: { v: 100000 }, B17: { v: "INLAND CHARGES" }, E17: { v: 4500 }, B18: { v: "TAX" }, E18: { f: "=E17*0.13" } };
    for (let r = 19; r < total; r++) for (const c of "ABCDE") delete (cells as Record<string, unknown>)[`${c}${r}`];
    const long = { sheets: wb.sheets.map((s) => (s.name === "ACT INV" ? { ...s, cells } : s)) };
    const out = compactAct(long);
    const after = totalRowOf(out.sheets.find((s) => s.name === "ACT INV")!)!;
    assert.equal(after, 24);
    assert.equal(evaluate(out)("ACT INV", `E${after}`), evaluate(long)("ACT INV", `E${total}`));
    assert.equal(compactAct(out), out);
  });
});
