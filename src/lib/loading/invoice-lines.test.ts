import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { invoiceLines, packingBlocks, withFinalPrices } from "./invoice-lines";
import { buildInvoiceSheets, invoiceLineRows, letterheadName, syncSheetLines, withRate, withShippingCompany } from "./invoice-sheets";
import { itemKey } from "./prices";
import { sheet1Layout, sheet1Virtual } from "./sheet1";
import type { LoadingContainer, LoadingDoc, LoadingItem } from "./types";
import { evaluate } from "./workbook";

const item = (description: string, price: number | null, qty: number, container = 0, weight = 2): LoadingItem => ({
  description,
  weight_kg: weight,
  price,
  qty,
  length: "",
  actual_weight: "",
  container,
});
const box = (number: string): LoadingContainer => ({ date: "2026-12-10", number, seal: "", label: "", actual_weight: null });
const docOf = (items: LoadingItem[], containers = [box("MSKU1234567")]) =>
  ({ containers, items, loading_date: "2026-12-10" }) as Pick<LoadingDoc, "containers" | "items" | "loading_date">;
const refs = (entries: [string, number][]) => new Map(entries.map(([d, price]) => [itemKey(d), { price, ref: "REF" }]));

describe("INVOICE lines: each item once, in the standard quotation order", () => {
  it("adds an item up over the containers and keeps its Sheet1 rows", () => {
    const doc = docOf([item('2"XSCH40', 10, 100, 0), item('1"XSCH40', 5, 50, 0), item('2"XSCH40', 10, 30, 1)], [box("AAAU1111111"), box("BBBU2222222")]);
    const { lines } = invoiceLines(sheet1Layout(doc));
    assert.deepEqual(lines.map((l) => [l.description, l.qty, l.rows.length]), [['1"XSCH40', 50, 1], ['2"XSCH40', 130, 2]]);
  });

  it("orders by the quotation order, not the sheet's: SCH40 before SCH80, small sizes first", () => {
    const { lines } = invoiceLines(sheet1Layout(docOf([item('3"XSCH80', 1, 1), item('2"XSCH40', 1, 1), item('1"XSCH80', 1, 1)])));
    assert.deepEqual(lines.map((l) => l.description), ['2"XSCH40', '1"XSCH80', '3"XSCH80']);
  });
});

describe("INVOICE final price: quotation, else previous loading, else list + the average difference", () => {
  const doc = docOf([item('1"XSCH40', 100, 1), item('2"XSCH40', 200, 1), item('3"XSCH40', 300, 1)]);
  it("takes the quotation first, then the previous loading", () => {
    const { lines } = invoiceLines(sheet1Layout(doc), { quotes: refs([['1"XSCH40', 102]]), loadings: refs([['1"XSCH40', 999], ['2"XSCH40', 206]]) });
    assert.deepEqual(lines.slice(0, 2).map((l) => [l.final, l.from]), [[102, "quote"], [206, "prev"]]);
  });

  it("a line with neither: its list price raised by the others' average difference (2% and 3% -> 2.5%)", () => {
    const { lines, average } = invoiceLines(sheet1Layout(doc), { quotes: refs([['1"XSCH40', 102]]), loadings: refs([['2"XSCH40', 206]]) });
    assert.equal(average, 0.025);
    assert.deepEqual([lines[2].final, lines[2].from], [307.5, "average"]);
    assert.deepEqual(lines.map((l) => Math.round((l.diff ?? NaN) * 1e4) / 1e4), [0.02, 0.03, 0.025]);
  });

  it("a typed Increase % (5) replaces the average for the lines with no price; quoted lines keep theirs", () => {
    const { lines, average, used } = invoiceLines(sheet1Layout(doc), { quotes: refs([['1"XSCH40', 102]]), loadings: refs([['2"XSCH40', 206]]) }, 5);
    assert.deepEqual([average, used], [0.025, 0.05]);
    assert.deepEqual(lines.map((l) => [l.final, l.from]), [[102, "quote"], [206, "prev"], [315, "average"]]);
    // Cleared (null): back to the average.
    assert.equal(invoiceLines(sheet1Layout(doc), { quotes: refs([['1"XSCH40', 102]]), loadings: refs([['2"XSCH40', 206]]) }, null).lines[2].final, 307.5);
  });

  it("a line's own typed % (its Diff %) sets its price, also over a quotation; the other lines keep theirs", () => {
    const quotes = refs([['1"XSCH40', 102]]);
    const loadings = refs([['2"XSCH40', 206]]);
    const key3 = itemKey('3"XSCH40');
    const { lines, used } = invoiceLines(sheet1Layout(doc), { quotes, loadings }, null, { [key3]: 3.5, [itemKey('1"XSCH40')]: 9 });
    assert.equal(used, 0.03, "the average of the lines without their own %: only the 2\" line now");
    // 300 + 3.5% = 310.50; the 1" line keeps its quotation (its own % only counts without one).
    // 300 + 3.5% = 310.50; the 1" line's own 9% wins over its quotation too (2026-12-19): 100 + 9% = 109.
    assert.deepEqual(lines.map((l) => [l.final, l.from]), [[109, "typed"], [206, "prev"], [310.5, "typed"]]);
    // Over the Increase % box too.
    assert.equal(invoiceLines(sheet1Layout(doc), { quotes, loadings }, 5, { [key3]: 3.5 }).lines[2].final, 310.5);
  });

  it("a typed % stays exactly as typed: 123 + 3.5% = 127.305; 1.12 + 12% = 1.2544 (+12.00%, not 11.61%)", () => {
    const one = docOf([item('4"XSCH40', 123, 1)]);
    const { lines } = invoiceLines(sheet1Layout(one), {}, null, { [itemKey('4"XSCH40')]: 3.5 });
    assert.equal(lines[0].final, 127.305);
    const cheap = docOf([item('48X4MM', 1.12, 1)]);
    const l = invoiceLines(sheet1Layout(cheap), {}, null, { [itemKey('48X4MM')]: 12 }).lines[0];
    assert.equal(l.final, 1.2544);
    assert.equal(Math.round(l.diff! * 1e4) / 100, 12);
  });

  it("no prices known at all: the list price, 0% difference", () => {
    const { lines } = invoiceLines(sheet1Layout(doc));
    assert.deepEqual(lines.map((l) => [l.final, l.diff]), [[100, 0], [200, 0], [300, 0]]);
  });
});

describe("Packing List: per container, each item once, in quotation order", () => {
  it("splits by container", () => {
    const doc = docOf([item('2"XSCH40', 1, 5, 0), item('1"XSCH40', 1, 5, 0), item('2"XSCH40', 1, 7, 0), item('2"XSCH40', 1, 3, 1)], [box("AAAU1111111"), box("BBBU2222222")]);
    const blocks = packingBlocks(sheet1Layout(doc));
    assert.deepEqual(blocks.map((b) => b.lines.map((l) => [l.description, l.qty])), [[['1"XSCH40', 5], ['2"XSCH40', 12]], [['2"XSCH40', 3]]]);
  });
});

describe("the sheets: INVOICE and Packing List lines, the letterhead", () => {
  const full = (items: LoadingItem[], containers: LoadingContainer[]) =>
    ({ ...buildDoc(), items, containers }) as LoadingDoc;
  function buildDoc(): LoadingDoc {
    return {
      loading_no: 300, series: "FPP", title: "FPP300", party: "P", loading_date: "2026-12-10", customer_name: "C",
      client_info: "", client_info_2: "", shipping_line: "", container_type: "", consignee: "C", invoice_no: "CSL 300",
      invoice_date: null, bl_no: "", payment_term: "", terms: "", shipped_per: "", notify: "AS ABOVE", description: "M.S. B/W PIPE FITTING",
      currency: "RMB", usd_rate: 7, usd_amount: null, items_total_override: null, quotation_id: null,
      containers: [box("AAAU1111111")], items: [], charges: [],
    };
  }

  it("INVOICE in RMB: Sheet1's description and pieces, the final RMB price as the unit price, amount = pcs × price; Packing List per container", () => {
    const doc = full([item('2"XSCH40', 70, 100, 0), item('1"XSCH40', 35, 10, 0), item('2"XSCH40', 70, 20, 1)], [box("AAAU1111111"), box("BBBU2222222")]);
    const wb = syncSheetLines(withRate(buildInvoiceSheets(doc), 7), doc, { quotes: refs([['1"XSCH40', 42]]) });
    const ev = evaluate(wb, [sheet1Virtual(doc)]);
    const rows = [...invoiceLineRows(wb).keys()];
    assert.equal(rows.length, 2);
    // The headings say pieces and RMB (the template says QNTY IN KGS / AMT IN USD / Total Value in USD).
    assert.deepEqual([ev("INVOICE", "C15"), ev("INVOICE", "E15")], ["QNTY IN PCS", "AMT IN RMB"], "the heading one row lower, under an empty line");
    // 1" first (its quotation, 42 RMB), then 2" (list 70 + the average 20% = 84 RMB).
    assert.deepEqual([ev("INVOICE", `B${rows[0]}`), ev("INVOICE", `C${rows[0]}`), ev("INVOICE", `D${rows[0]}`)], ['1"XSCH40', 10, 42]);
    assert.deepEqual([ev("INVOICE", `B${rows[1]}`), ev("INVOICE", `C${rows[1]}`), ev("INVOICE", `D${rows[1]}`)], ['2"XSCH40', 120, 84]);
    assert.equal(ev("INVOICE", `E${rows[1]}`), 10080);
    const inv = wb.sheets.find((s) => s.name === "INVOICE")!;
    const totalRow = Number(Object.keys(inv.cells).find((a) => a.startsWith("E") && /^=SUM\(/i.test(inv.cells[a].f ?? ""))!.slice(1));
    assert.equal(ev("INVOICE", `E${totalRow}`), 10500);
    assert.equal(ev("INVOICE", `B${totalRow}`), "Total Value in RMB:");
    assert.doesNotMatch(inv.cells[`E${totalRow}`].s?.fmt ?? "", /\$/);

    const pl = wb.sheets.find((s) => s.name === "Packing List")!;
    const shown = Object.entries(pl.cells)
      .filter(([a, c]) => /^B\d+$/.test(a) && /^=\s*(?:""\s*&\s*)?Sheet1!A\d+$/.test(c.f ?? ""))
      .sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1)))
      .map(([a]) => String(ev("Packing List", a)));
    assert.equal(shown.length, 5);
    assert.match(shown[0], /AAAU1111111/);
    assert.deepEqual(shown.slice(1, 3), ['1"XSCH40', '2"XSCH40']);
    assert.match(shown[3], /BBBU2222222/);
    assert.equal(shown[4], '2"XSCH40');

    // Resyncing is stable (the panel's lines are recognised and rewritten, not doubled).
    const again = syncSheetLines(wb, doc, { quotes: refs([['1"XSCH40', 42]]) });
    assert.equal(invoiceLineRows(again).size, 2);
  });

  it("the INVOICE follows a line's typed %", () => {
    const doc = { ...full([item('2"XSCH40', 100, 10, 0)], [box("AAAU1111111")]), line_pct: { [itemKey('2"XSCH40')]: 3.5 } };
    const wb = syncSheetLines(buildInvoiceSheets(doc), doc);
    const row = [...invoiceLineRows(wb).keys()][0];
    const ev = evaluate(wb, [sheet1Virtual(doc)]);
    assert.deepEqual([ev("INVOICE", `D${row}`), ev("INVOICE", `E${row}`)], [103.5, 1035]);
  });

  it("the INVOICE follows a typed Increase %", () => {
    const doc = { ...full([item('2"XSCH40', 100, 10, 0)], [box("AAAU1111111")]), increase_pct: 10 };
    const wb = syncSheetLines(buildInvoiceSheets(doc), doc);
    const row = [...invoiceLineRows(wb).keys()][0];
    assert.equal(evaluate(wb, [sheet1Virtual(doc)])("INVOICE", `D${row}`), 110);
  });

  it("more lines than the table's 7 rows: rows go in, the total sums them all", () => {
    const many = Array.from({ length: 10 }, (_, i) => item(`${i + 1}"XSCH40`, 7, 1));
    const doc = full(many, [box("AAAU1111111")]);
    const wb = syncSheetLines(withRate(buildInvoiceSheets(doc), 7), doc);
    const ev = evaluate(wb, [sheet1Virtual(doc)]);
    const rows = [...invoiceLineRows(wb).keys()];
    assert.equal(rows.length, 10);
    const inv = wb.sheets.find((s) => s.name === "INVOICE")!;
    const total = Object.entries(inv.cells).find(([a, c]) => a.startsWith("E") && /^=SUM\(/i.test(c.f ?? ""))!;
    // 10 lines of 1 piece at ¥7.
    assert.equal(ev("INVOICE", total[0]), 70);
  });

  it("the shipping company goes on A1 / A2 of the first 4 sheets and the C.O (2026-12-18)", () => {
    const wb = withShippingCompany(buildInvoiceSheets(buildDoc()), { name: "YIWU HARMONY IMPORT AND EXPORT CO. LTD.", address: "ADD: ROOM NO. 1501A" });
    for (const n of ["Performa", "ACT INV", "INVOICE", "Packing List"]) {
      const s = wb.sheets.find((x) => x.name === n)!;
      assert.equal(s.cells.A1.v, "YIWU HARMONY IMPORT AND EXPORT CO. LTD.", n);
      assert.equal(s.cells.A2.v, "ADD: ROOM NO. 1501A", n);
      assert.equal(s.cells.A1.s?.font, "Bangle", n);
    }
    assert.equal(wb.sheets.find((x) => x.name === "C.O")!.cells.A1.v, "YIWU HARMONY IMPORT AND EXPORT CO. LTD.");
    // Sheet1's header date in every "Date:", and the Packing List's weight under its quantity.
    const doc = { ...buildDoc(), containers: [{ ...box("AAAU1111111"), date: "2026-11-27" }], items: [item('2"XSCH40', 70, 100)] };
    const synced = syncSheetLines(buildInvoiceSheets(doc), doc);
    assert.equal(synced.sheets.find((x) => x.name === "ACT INV")!.cells.D7.v, "2026-11-27");
    const pl = synced.sheets.find((x) => x.name === "Packing List")!;
    const weight = Object.keys(pl.cells).find((a) => /^A\d+$/.test(a) && pl.cells[a].v === "Weight:");
    assert.ok(weight, "a Weight: line");
    assert.equal(evaluate(synced, [sheet1Virtual(doc)])("Packing List", `B${weight!.slice(1)}`), "200.00 KGS");
    const qty = Object.keys(pl.cells).find((a) => /^A\d+$/.test(a) && pl.cells[a].v === "Quantity:")!;
    assert.equal(Number(weight!.slice(1)), Number(qty.slice(1)) + 2, "one empty line between Quantity and Weight");
    assert.equal(evaluate(synced, [sheet1Virtual(doc)])("Packing List", `B${qty.slice(1)}`), "100 PCS");
    const perf = synced.sheets.find((x) => x.name === "Performa")!;
    assert.equal(perf.cells.D8.f, "='ACT INV'!D8", "the Performa's invoice no. from ACT INV");
    const co = synced.sheets.find((x) => x.name === "C.O")!;
    const rowOfLabel = (re: RegExp) => Object.keys(co.cells).find((a) => /^A\d+$/.test(a) && re.test(String(co.cells[a].v ?? "")))!.slice(1);
    assert.equal(co.cells[`B${rowOfLabel(/^Invoice No/)}`].f, "='ACT INV'!D8");
    assert.equal(co.cells[`B${rowOfLabel(/^Container No/)}`].v, "AAAU1111111");
    assert.equal(co.cells[`B${rowOfLabel(/^Consignee/)}`].f, "='ACT INV'!A8");
    assert.equal(letterheadName(wb), "YIWU HARMONY IMPORT AND EXPORT CO. LTD.");
  });
});

describe("Sheet1's RMB/PCS shows the final price; the uploaded one stays as the list price (2026-12-18)", () => {
  it("a quoted item takes its quotation, the others the average; a typed price stays; again: nothing moves", () => {
    const items = [item('1"XSCH40', 100, 1), item('2"XSCH40', 200, 1), { ...item('3"XSCH40', 333, 1), price_from: "typed" as const }];
    const doc = docOf(items);
    const out = withFinalPrices(items, sheet1Layout(doc), { quotes: refs([['1"XSCH40', 110]]) });
    assert.deepEqual(out.map((i) => [i.list_price, i.price]), [[100, 110], [200, 220], [undefined, 333]]);
    assert.equal(withFinalPrices(out, sheet1Layout(docOf(out)), { quotes: refs([['1"XSCH40', 110]]) }), out);
  });
});
