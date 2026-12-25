import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ACT, buildInvoiceSheets, nextInvoiceSheets, readActInv, totalRowOf, withContainers } from "./invoice-sheets";
import { sheet1Layout, sheet1Virtual } from "./sheet1";
import type { LoadingDoc, LoadingItem } from "./types";
import { display, evaluate, evaluateFormula, resolveNames, typedCell, type Value, type Workbook } from "./workbook";

const cells: Record<string, Value> = { A1: 10, A2: 20, A3: "x", B1: "", C1: null };
const get = (sheet: string | null, ref: string) => {
  if (ref.includes(":")) {
    const [a, b] = ref.split(":");
    const out: Value[] = [];
    for (let r = Number(a.slice(1)); r <= Number(b.slice(1)); r++) out.push(cells[`${a[0]}${r}`] ?? null);
    return out;
  }
  return sheet === "Other" ? 99 : (cells[ref.replace(/\$/g, "")] ?? null);
};

describe("formulas as Excel works them out", () => {
  it("arithmetic, SUM, ROUND, TEXT, IF, & and %", () => {
    assert.equal(evaluateFormula("=A1*0.02", get), 0.2);
    assert.equal(evaluateFormula("=SUM(A1:A3)", get), 30, "text in a range is left out");
    assert.equal(evaluateFormula("=ROUND(175731.995,0)", get), 175732);
    assert.equal(evaluateFormula('=TEXT(ROUND(175731.995,0),"0")&" ONLY."', get), "175732 ONLY.");
    assert.equal(evaluateFormula("=3300*2*6.6579", get), 43942.14);
    assert.equal(evaluateFormula("=A1*13%", get), 1.3);
    assert.equal(evaluateFormula('=IF(B1="","",A1)', get), "");
    assert.equal(evaluateFormula('=IF(C1="","empty",A1)', get), "empty");
    assert.equal(evaluateFormula('=IF(A1="","",A1)', get), 10, "a number is not equal to text");
    assert.equal(evaluateFormula("='Other'!B2+Other!B3", get), 198);
    assert.equal(evaluateFormula("=-A1+2^3", get), -2);
  });

  it("mistakes give Excel's errors", () => {
    assert.deepEqual(evaluateFormula("=A1/0", get), { error: "#DIV/0!" });
    assert.deepEqual(evaluateFormula("=NOPE(A1)", get), { error: "#NAME?" });
    assert.deepEqual(evaluateFormula("=A3*2", get), { error: "#VALUE!" });
  });

  it("typing: = makes a formula, digits a number, the rest text; numbers shown in the cell's format", () => {
    assert.deepEqual(typedCell("=E16*0.02"), { f: "=E16*0.02", s: undefined });
    assert.deepEqual(typedCell("5,000"), { v: 5000, s: undefined });
    assert.deepEqual(typedCell("D/A 90 DAYS"), { v: "D/A 90 DAYS", s: undefined });
    assert.equal(display(126393.3, "#,##0.00"), "126,393.30");
    assert.equal(display(-0.3, "0.00_);[Red]\\(0.00\\)"), "(0.30)", "as Excel shows it in the downloaded file");
    assert.equal(display("2026-10-15", "d-mmm-yy"), "15-Oct-26");
  });
});

const item = (description: string, price: number, qty: number, container = 0): LoadingItem => ({ description, weight_kg: 1, price, qty, length: "", actual_weight: "", container });
const base: LoadingDoc = {
  loading_no: 258,
  series: "FPP",
  title: "FPP258 DEEPAK 3TH SHIPMENT",
  party: "NIKHIL (DEEPAK)",
  loading_date: "2026-10-15",
  customer_name: "DEEPAK PIPE FITTING CO.",
  client_info: "",
  client_info_2: "",
  shipping_line: "",
  container_type: "1X 20FT CONT.",
  consignee: "DEEPAK PIPE FITTING CO",
  invoice_no: "CSL 2026-27/258",
  invoice_date: null,
  bl_no: "141601166552",
  payment_term: "D/A 90 DAYS",
  terms: "CIF NHAVA SHEVA",
  shipped_per: "BY SEA FROM CHINA TO\nNHAVA SHEVA, INDIA",
  notify: "AS ABOVE",
  description: "M.S. B/W PIPE FITTING",
  currency: "RMB",
  usd_rate: 6.6717,
  usd_amount: 26340,
  items_total_override: null,
  quotation_id: null,
  items: [item("610X6.35MM", 485, 10), item("X", 121543.3, 1)],
  containers: [{ date: "2026-10-15", number: "EGSU2039965", seal: "", label: "DEEPAK", actual_weight: 27.18 }],
  charges: [
    { kind: "commission", label: "", mode: "pct", value: 2 },
    { kind: "freight", label: "FREIGHT USD 3600", usd: 3600, containers: 1, rate: 6.8 },
    { kind: "inland", label: "", value: 5000 },
    { kind: "loading", label: "", value: 900 },
    { kind: "tax", label: "", mode: "pct", value: 13 },
    { kind: "round", label: "", value: -0.3 },
  ],
};
const run = (wb: Workbook, doc: LoadingDoc) => evaluate(wb, [sheet1Virtual(doc)]);

describe("loading 258 on the sheets of the user's own file layout: every figure as in the file", () => {
  const wb = buildInvoiceSheets(base);
  const value = run(wb, base);
  const act = wb.sheets.find((s) => s.name === ACT)!;

  it("the file's letterhead, colours and headings (red company, blue labels, purple heading on grey)", () => {
    assert.deepEqual(wb.sheets.map((s) => s.name), ["Performa", "ACT INV", "INVOICE", "Packing List", "C.O"]);
    assert.equal(act.cells.A1.v, "CANZGHOU SIKAI STEEL PIPE COMPANY LIMITED");
    assert.equal(act.cells.A1.s?.color, "#FF0000");
    assert.equal(act.cells.A7.s?.color, "#0000FF");
    assert.deepEqual([act.cells.A14.s?.color, act.cells.A14.s?.fill], ["#800080", "#C0C0C0"]);
  });

  it("ACT INV: items from Sheet1, CMSN =E16*0.02, freight 3600 × 6.8, tax =E16*0.13, total 175,731.995", () => {
    assert.equal(act.cells.E16.f, "=Sheet1!@AMOUNT");
    assert.equal(act.cells.E18.f, "=E16*0.02");
    assert.equal(act.cells.E19.f, "=3600*1*6.8");
    assert.equal(act.cells.E22.f, "=E16*0.13");
    assert.equal(totalRowOf(act), 40);
    assert.equal(value(ACT, "E16"), 126393.3);
    assert.equal(value(ACT, "E40"), 175731.995);
    assert.equal(value(ACT, "B45"), "175732 ONLY.");
    assert.equal(value(ACT, "B47"), "26340 ONLY.");
  });

  it("INVOICE and the Packing List take ACT INV's details; Performa and C.O stay the files' blank forms", () => {
    assert.equal(value("INVOICE", "D8"), "CSL 2026-27/258");
    assert.equal(value("Packing List", "D10"), "D/A 90 DAYS");
    assert.equal(value("INVOICE", "B40"), "1 X 20FT CONTAINER ONLY.");
    assert.equal(value("INVOICE", "B44"), "26340 ONLY.");
    assert.equal(value("Performa", "D8"), "CSL 2015-16/");
    assert.equal(value("C.O", "B12"), "CSL 2014-15/");
  });

  it("Sheet1!@AMOUNT follows the lines: the total stays right when a line is added", () => {
    const more = { ...base, items: [...base.items, item("114X3.5MM", 7, 100)] };
    assert.equal(run(wb, more)(ACT, "E16"), 127093.3);
    assert.equal(resolveNames("=Sheet1!@AMOUNT", [sheet1Virtual(more)]), `=Sheet1!F${sheet1Layout(more).grandRow}`);
  });

  it("read back: invoice no., terms, the total and the charges", () => {
    const back = readActInv(wb, value)!;
    assert.equal(back.invoice_no, "CSL 2026-27/258");
    assert.equal(back.shipped_per, "BY SEA FROM CHINA TO\nNHAVA SHEVA, INDIA");
    assert.equal(back.grand_total, 175731.995);
    assert.equal(back.usd_amount, 26340);
    assert.deepEqual(back.charges.map((c) => [c.kind, c.value]), [
      ["commission", 2527.866],
      ["freight", 24480],
      ["inland", 5000],
      ["loading", 900],
      ["tax", 16431.129],
      ["round", -0.3],
    ]);
  });
});

describe("the party's next loading copies its last loading's sheets", () => {
  // An old .xls loading: numbers where the formulas were, a different letterhead.
  const prev = buildInvoiceSheets(base);
  const prevAct = prev.sheets.find((s) => s.name === ACT)!;
  prevAct.cells.A1 = { ...prevAct.cells.A1, v: "BAODING JIMAOTONG IMPORT AND EXPORT CO LTD" };
  prevAct.cells.E16 = { v: 126393.3, s: prevAct.cells.E16.s };
  prevAct.cells.E18 = { v: 2527.866, s: prevAct.cells.E18.s };
  prevAct.cells.E22 = { v: 16431.129, s: prevAct.cells.E22.s };
  const inv = prev.sheets.find((s) => s.name === "INVOICE")!;
  inv.cells.D8 = { v: "CSL 2026-27/258", s: inv.cells.D8?.s };
  const doc: LoadingDoc = { ...base, loading_no: 291, invoice_no: "CSL 2026-27/291", bl_no: "", usd_rate: 7.1, usd_amount: null, containers: [base.containers[0], { ...base.containers[0], number: "TGBU1" }], items: [item("A", 100, 10), item("B", 50, 10, 1)] };
  const wb = nextInvoiceSheets(prev, doc);
  const value = run(wb, doc);

  it("same letterhead, consignee, terms; commission and tax back to formulas; its own freight (USD 3600) × 2 × rate; no round-off", () => {
    assert.equal(value(ACT, "A1"), "BAODING JIMAOTONG IMPORT AND EXPORT CO LTD");
    assert.equal(value(ACT, "D8"), "CSL 2026-27/291");
    assert.equal(value(ACT, "D9"), null);
    assert.equal(value(ACT, "D10"), "D/A 90 DAYS");
    assert.equal(value(ACT, "E16"), 1500);
    assert.equal(wb.sheets.find((s) => s.name === ACT)!.cells.E18.f, "=E16*0.02");
    assert.equal(value(ACT, "B19"), "FREIGHT USD 3600", "its own words, kept");
    assert.equal(value(ACT, "E19"), 3600 * 2 * 7.1);
    assert.equal(wb.sheets.find((s) => s.name === ACT)!.cells.E19.f, "=3600*2*7.1");
    assert.equal(Object.values(wb.sheets.find((s) => s.name === ACT)!.cells).some((c) => /USD\s*=\s*RMB/.test(String(c.v ?? ""))), false, "no rate cell");
    assert.equal(value(ACT, "E23"), null, "the round-off is gone");
    // 1 container last time, 2 now: inland 5000 and loading 900 go by the containers.
    const total = 1500 + 30 + 3600 * 2 * 7.1 + 10000 + 1800 + 195;
    assert.equal(value(ACT, "E40"), total);
    assert.equal(value(ACT, "B47"), `${Math.round(total / 7.1)} ONLY.`);
    assert.equal(value("INVOICE", "D8"), "CSL 2026-27/291", "INVOICE follows ACT INV again");
  });

  it("a third container: the freight line counts it", () => {
    const three = { ...doc, containers: [...doc.containers, { ...base.containers[0], number: "C3" }] };
    const wb3 = withContainers(wb, three);
    assert.equal(wb3.sheets.find((s) => s.name === ACT)!.cells.E19.f, "=3600*3*7.1", "the rate typed in, as on the files");
    assert.equal(run(wb3, three)(ACT, "B19"), "FREIGHT USD 3600");
    assert.equal(run(wb3, three)("INVOICE", "B40"), "3 X 20FT CONTAINER ONLY.");
  });
});

describe("Sheet1 as the user's Sheet1", () => {
  it("green title and date line, grey heading, items with their formulas, totals with the actual weight", async () => {
    const { buildSheet1 } = await import("./sheet1");
    const { sheet, binds } = buildSheet1(base);
    assert.deepEqual([sheet.cells.A1.v, sheet.cells.A1.s?.fill], ["FPP258 DEEPAK 3TH SHIPMENT", "#25FB2A"]);
    assert.equal(sheet.cells.A2.v, "2026-10-15 EGSU2039965 DEEPAK");
    assert.deepEqual([sheet.cells.C6.v, sheet.cells.C6.s?.fill], ["RMB/PCS", "#969696"]);
    assert.deepEqual([sheet.cells.A7.v, sheet.cells.E7.f, sheet.cells.F7.f], ["610X6.35MM", "=B7*D7", "=C7*D7"]);
    assert.equal(sheet.cells.F9.f, "=SUM(F7:F8)");
    // ACTUAL THICKNESS after LENGTH, in the table; nothing to its right (no client block, no ACTUAL WEIGHT / TONS ON B/L).
    assert.deepEqual([sheet.cells.H6.v, sheet.cells.H6.s?.fill], ["ACTUAL THICKNESS", "#969696"]);
    assert.equal(sheet.cells.H9?.v, undefined, "the totals row has no thickness");
    assert.ok(!Object.keys(sheet.cells).some((a) => /^[I-Z]/.test(a)), "no cells after column H");
    assert.ok(sheet.merges.includes("A1:H1"), "the title runs over the new column");
    assert.ok(!Object.values(sheet.cells).some((c) => /B\/L NUMBER|CONTAINER TYPE|GLOBAL TRADE/.test(String(c.v ?? ""))), "no client or shipping lines");
    assert.deepEqual(binds.get("C7"), { k: "item", key: "0", ci: 0, f: "price" });
    assert.equal(evaluate({ sheets: [sheet] })("Sheet1", "F9"), 126393.3);
  });
});

describe("a total typed as Sheet1!F47 keeps following Sheet1's lines", () => {
  it("is kept as Sheet1!@AMOUNT when F47 is the total, as typed otherwise", async () => {
    const { unresolveNames } = await import("./workbook");
    const v = sheet1Virtual(base);
    const at = sheet1Layout(base).grandRow;
    assert.equal(unresolveNames(`=Sheet1!F${at}*0.02`, [v]), "=Sheet1!@AMOUNT*0.02");
    assert.equal(unresolveNames(`=Sheet1!F${at + 1}`, [v]), `=Sheet1!F${at + 1}`);
  });
});
