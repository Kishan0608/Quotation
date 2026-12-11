import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readLoadingSheet, type Cell } from "./china-file";
import { ACT, buildInvoiceSheets, fixedUsdAmount, nextInvoiceSheets, syncSheetLines, takesGoodsValue, usdAmountCell, withGoodsValue, withRate } from "./invoice-sheets";
import { mergeLoadingSheets } from "./merge-sheets";
import { sheet1Virtual } from "./sheet1";
import type { LoadingDoc, LoadingItem } from "./types";
import { evaluate, type Workbook } from "./workbook";

// The China team's file: its table, the totals row, then "总货值：" with the USD figure right of it.
const CHINA_HEAD = ["SUPPLIER", "ITEMS NO.", "ITEMS", "WT IN KGS", "RMB/PCS", "QTY", "TOTAL KG", "AMOUNT", "LENGTH"];
const chinaFile = (box: string, under: Cell[][]) =>
  readLoadingSheet([
    ["FPP290 BALAJI 5TH SHIPMENT"],
    [`2026-11-19 ${box} FOR CUSTOMER BALAJI`],
    CHINA_HEAD,
    ["S1", "A-1", "325X5.75MM", 24, 86, 92, 2208, 7912, "840MM"],
    [null, null, null, null, null, 92, 2208, 7912],
    [],
    ...under,
  ]);
const goodsRow = (...figures: Cell[]): Cell[] => [null, null, null, null, null, null, "总货值：", ...figures];

describe("the China file's 总货值 (goods value in USD)", () => {
  it("the figure right of 总货值： / 货值: under the table", () => {
    assert.equal(chinaFile("MSKU1234567", [goodsRow(45646)]).goodsUsd, 45646);
    const other = chinaFile("MSKU1234567", [[null, null, null, null, null, null, "货值:", 53679]]);
    assert.equal(other.goodsUsd, 53679);
    assert.equal(other.goodsCount, 1);
  });

  it("in one cell as text, as a picture is read: 总货值：$45,646", () => {
    assert.equal(chinaFile("MSKU1234567", [[null, null, null, null, null, null, "总货值：$45,646"]]).goodsUsd, 45646);
    assert.equal(chinaFile("MSKU1234567", [goodsRow("$45,646")]).goodsUsd, 45646);
  });

  it("ACUAL / DECLARE side by side: the declared one (FPP291 KA)", () => {
    const s = chinaFile("MSKU1234567", [[null, null, null, null, null, null, null, "ACUAL", "DECLARE"], goodsRow(48442, 47563)]);
    assert.equal(s.goodsUsd, 47563);
  });

  it("REVISED VALUE over the second: that one (FPP108); ACUAL VALUE over it: the other (FPP139)", () => {
    assert.equal(chinaFile("MSKU1234567", [[null, null, null, null, null, null, null, null, "REVISED VALUE"], goodsRow(38711, 39238)]).goodsUsd, 39238);
    assert.equal(chinaFile("MSKU1234567", [[null, null, null, null, null, null, null, null, "ACUAL VALUE"], goodsRow(53679, 53891)]).goodsUsd, 53679);
  });

  it("no figure (FPP282: the label alone) or no label: none", () => {
    assert.equal(chinaFile("MSKU1234567", [goodsRow()]).goodsUsd, null);
    assert.equal(chinaFile("MSKU1234567", []).goodsUsd, null);
  });

  it("several files (a file per container): added up; one without a figure: none, not a part", () => {
    const a = chinaFile("MSKU1234567", [goodsRow(45646)]);
    const b = chinaFile("TGBU3536857", [goodsRow(12000)]);
    assert.equal(mergeLoadingSheets([a, b]).sheet.goodsUsd, 57646);
    assert.equal(mergeLoadingSheets([a, chinaFile("TGBU3536857", [])]).sheet.goodsUsd, null);
  });
});

const item = (description: string, price: number, qty: number): LoadingItem => ({ description, weight_kg: 1, price, qty, length: "", actual_weight: "", container: 0 });
const doc: LoadingDoc = {
  loading_no: 290,
  series: "FPP",
  title: "FPP290 BALAJI 5TH SHIPMENT",
  party: "BALAJIKOL",
  loading_date: "2026-11-19",
  customer_name: "SKF IRON AND MINING PRIVATE LIMITED",
  client_info: "",
  client_info_2: "",
  shipping_line: "",
  container_type: "2X 20FT CONT",
  consignee: "SKF IRON AND MINING PRIVATE LIMITED",
  invoice_no: "CSL 2026-27/290",
  invoice_date: null,
  bl_no: "",
  payment_term: "",
  terms: "",
  shipped_per: "",
  notify: "AS ABOVE",
  description: "M.S. B/W PIPE FITTING",
  currency: "RMB",
  usd_rate: 6.8,
  usd_amount: null,
  items_total_override: null,
  quotation_id: null,
  items: [item("325X5.75MM", 92, 1000), item("219X5.75MM", 58.5, 2000)],
  containers: [{ date: "2026-11-19", number: "MSKU1234567", seal: "", label: "BALAJI", actual_weight: 27.4 }],
  charges: [{ kind: "freight", label: "FREIGHT USD 3300", usd: 3300, containers: 1, rate: 6.8 }],
};
const shown = (wb: Workbook, sheet: string, a: string) => evaluate(wb, [sheet1Virtual(doc)])(sheet, a);
const usdRow = (wb: Workbook, name: string) => {
  const s = wb.sheets.find((x) => x.name === name)!;
  for (let r = 1; r <= 120; r++) if (/^USD\s*AMOUNT/i.test(String(s.cells[`A${r}`]?.v ?? ""))) return `B${r}`;
  return null;
};

describe("the USD Amount at the bottom is the 总货值, fixed (the user, 2026-12-08)", () => {
  const before = buildInvoiceSheets(doc);
  const wb = withGoodsValue(before, 45646);
  const act = usdAmountCell(wb.sheets.find((s) => s.name === ACT)!)!;

  it("before: worked out from the total and the rate", () => {
    assert.ok(before.sheets.find((s) => s.name === ACT)!.cells[act].f, "a formula");
    assert.equal(fixedUsdAmount(before), null);
  });

  it("ACT INV says 45646 ONLY. and INVOICE shows ACT INV's", () => {
    assert.equal(shown(wb, ACT, act), "45646 ONLY.");
    assert.equal(fixedUsdAmount(wb), 45646);
    assert.equal(shown(wb, "INVOICE", usdRow(wb, "INVOICE")!), "45646 ONLY.");
  });

  it("it stays when the rate, the lines or the containers change", () => {
    let after = withRate(wb, 7.1);
    after = syncSheetLines(after, { ...doc, usd_rate: 7.1, items: [...doc.items, item("60X4MM", 11, 500)] });
    assert.equal(shown(after, ACT, act), "45646 ONLY.");
    assert.equal(shown(after, "INVOICE", usdRow(after, "INVOICE")!), "45646 ONLY.");
  });

  it("a saved loading with ACT INV's fixed figure (FPP290): INVOICE's empty or worked-out USD Amount shows it", () => {
    const at = usdRow(before, "INVOICE")!;
    const actSheet = (w: Workbook) => w.sheets.find((s) => s.name === ACT)!;
    const fixedAct = (w: Workbook): Workbook => ({ sheets: w.sheets.map((s) => (s.name === ACT ? { ...s, cells: { ...s.cells, [act]: { v: "45646 ONLY." } } } : s)) });
    const invWith = (w: Workbook, cell: { f?: string } | null): Workbook => ({
      sheets: w.sheets.map((s) => {
        if (s.name !== "INVOICE") return s;
        const cells = { ...s.cells };
        if (cell) cells[at] = cell;
        else delete cells[at];
        return { ...s, cells };
      }),
    });
    // The words of the INVOICE's own total the panel wrote before (0 now that it has no lines).
    const inv = before.sheets.find((s) => s.name === "INVOICE")!;
    const totalRow = Object.keys(inv.cells).map((a) => Number(a.slice(1))).find((r) => /TOTAL/i.test(String(inv.cells[`B${r}`]?.v ?? "")));
    const ownWords = `=TEXT(ROUND(E${totalRow},0),"0")&" ONLY."`;
    for (const start of [invWith(fixedAct(before), null), invWith(fixedAct(before), { f: ownWords })]) {
      const synced = syncSheetLines(start, doc);
      assert.equal(actSheet(synced).cells[act].v, "45646 ONLY.");
      assert.equal(shown(synced, "INVOICE", at), "45646 ONLY.");
    }
  });

  it("the next loading from this one's sheets works its own out again (not this one's figure)", () => {
    const next = nextInvoiceSheets(wb, { ...doc, loading_no: 291 }, 1);
    assert.equal(fixedUsdAmount(next), null);
  });

  it("a USD party's ACT INV (in USD: its USD Amount is its own total) stays", () => {
    const usd = buildInvoiceSheets({ ...doc, currency: "USD" });
    assert.equal(takesGoodsValue(usd), false);
    assert.equal(withGoodsValue(usd, 45646), usd);
    assert.equal(takesGoodsValue(before), true);
  });
});
