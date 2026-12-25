import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildInvoiceSheets, lockedArea, nextInvoiceSheets, rateOf, readActInv, withContainers, withoutRateCell, withRate } from "./invoice-sheets";
import { borderArea, copyArea, formatArea, mergeArea, moveFormula, pasteClip, shiftRef, shiftSheet } from "./sheet-ops";
import { blankContainer, newLoading } from "./defaults";
import { evaluate, mapRefs, type WbSheet, type Workbook } from "./workbook";

const sheet = (name: string, cells: WbSheet["cells"], extra: Partial<WbSheet> = {}): WbSheet => ({ name, widths: [10, 20, 30], merges: [], cells, rows: 40, cols: 6, ...extra });
const get = (wb: Workbook, name: string) => wb.sheets.find((s) => s.name === name)!;

describe("references in formulas", () => {
  it("mapRefs sees cell references only: not text, numbers, functions or Sheet1!@AMOUNT", () => {
    const seen: string[] = [];
    mapRefs(`=SUM(E16:E38)+'ACT INV'!$H$20*LOG10(A1)&"B2"+Sheet1!@AMOUNT+3300`, (sheet, ref) => {
      seen.push(`${sheet ?? ""}!${ref}`);
      return ref;
    });
    assert.deepEqual(seen, ["!E16:E38", "ACT INV!$H$20", "!A1"]);
  });

  it("rows inserted / deleted: references below move, ranges grow / shrink, deleted cells give #REF!", () => {
    const ins = { axis: "r" as const, at: 18, count: 2 };
    assert.equal(shiftRef("E17", ins), "E17");
    assert.equal(shiftRef("E18", ins), "E20");
    assert.equal(shiftRef("$H$20", ins), "$H$22");
    assert.equal(shiftRef("E16:E39", ins), "E16:E41");
    const del = { axis: "r" as const, at: 18, count: -2 };
    assert.equal(shiftRef("E18", del), "#REF!");
    assert.equal(shiftRef("E20", del), "E18");
    assert.equal(shiftRef("E16:E39", del), "E16:E37");
    assert.equal(shiftRef("E18:E19", del), "#REF!");
    assert.equal(shiftRef("D7", { axis: "c", at: 2, count: 1 }), "E7");
  });

  it("a copied formula moves its relative references, not the $ ones", () => {
    assert.equal(moveFormula("=E17*$H$20+SUM(E$16:E17)", 0, 2), "=E19*$H$20+SUM(E$16:E19)");
    assert.equal(moveFormula("=A1", -1, 0), "=#REF!");
  });
});

describe("insert / delete rows and columns", () => {
  const wb: Workbook = {
    sheets: [
      sheet("ACT INV", { E16: { v: 1000 }, E17: { f: "=E16*0.1", s: { b: true } }, E18: { v: 50 }, E40: { f: "=SUM(E16:E39)" } }, { merges: ["A18:B18"], heights: { "18": 30 } }),
      sheet("INVOICE", { B5: { f: "='ACT INV'!E40" }, C5: { f: "=E18" } }),
    ],
  };

  it("inserting rows moves the cells, merges and heights; every sheet's formulas follow; the total stays right", () => {
    const out = shiftSheet(wb, "ACT INV", { axis: "r", at: 18, count: 1 });
    const act = get(out, "ACT INV");
    assert.deepEqual(act.cells.E19, { v: 50 });
    assert.deepEqual(act.cells.E18, { s: { b: true } }, "the new row takes the format of the row above");
    assert.equal(act.cells.E41.f, "=SUM(E16:E40)");
    assert.deepEqual(act.merges, ["A19:B19"]);
    assert.equal(act.heights?.["19"], 30);
    assert.equal(act.rows, 41);
    const inv = get(out, "INVOICE");
    assert.equal(inv.cells.B5.f, "='ACT INV'!E41", "another sheet's reference to ACT INV follows");
    assert.equal(inv.cells.C5.f, "=E18", "INVOICE's own references stay");
    assert.equal(evaluate(out)("INVOICE", "B5"), 1150);
  });

  it("deleting a row a formula uses gives #REF!", () => {
    const out = shiftSheet(wb, "ACT INV", { axis: "r", at: 16, count: -1 });
    const act = get(out, "ACT INV");
    assert.equal(act.cells.E16.f, "=#REF!*0.1");
    assert.deepEqual(evaluate(out)("ACT INV", "E16"), { error: "#REF!" });
    assert.equal(act.cells.E39.f, "=SUM(E16:E38)");
  });

  it("columns: widths move with them", () => {
    const out = shiftSheet(wb, "ACT INV", { axis: "c", at: 1, count: 1 });
    assert.deepEqual(get(out, "ACT INV").widths, [10, 10, 20, 30]);
    assert.equal(get(out, "ACT INV").cells.F40.f, "=SUM(F16:F39)");
    assert.deepEqual(get(out, "ACT INV").merges, ["A18:C18"]);
    assert.deepEqual(get(shiftSheet(wb, "ACT INV", { axis: "c", at: 1, count: -1 }), "ACT INV").widths, [10, 30]);
  });

  it("C.O has no locked rows", () => {
    assert.equal(lockedArea("C.O"), null);
  });
});

describe("the USD rate is typed into the formulas, as on the user's files (no rate cell)", () => {
  const doc = { ...newLoading({ loadingNo: 300, date: "2026-12-04", rate: 7.1 }), usd_rate: 7.1, containers: [{ ...blankContainer(), number: "ABCD1234567" }] };
  const act = (wb: Workbook) => get(wb, "ACT INV");
  const freightOf = (wb: Workbook) => Object.values(act(wb).cells).filter((c) => /^=[\d.]+\*\d+\*/.test(c.f ?? "")).map((c) => c.f);

  it("a new loading: freight =3300*1*7.1, the USD amount divides by 7.1, no 1 USD = RMB cell", () => {
    const wb = buildInvoiceSheets(doc);
    assert.equal(Object.values(act(wb).cells).some((c) => /USD\s*=\s*RMB/.test(String(c.v ?? ""))), false);
    assert.equal(rateOf(wb), 7.1);
    assert.equal(readActInv(wb, evaluate(wb))?.usd_rate, 7.1);
    for (const f of freightOf(wb)) assert.match(f!, /\*7\.1$/);
  });

  it("another rate: the freight and the USD amount take it; rows added above keep it", () => {
    const wb = withRate(shiftSheet(buildInvoiceSheets(doc), "ACT INV", { axis: "r", at: 18, count: 1 }), 6.6693);
    assert.equal(rateOf(wb), 6.6693);
    for (const f of freightOf(wb)) assert.match(f!, /\*6\.6693$/);
    const usd = Object.values(act(wb).cells).find((c) => /ROUND\(E\d+\//.test(c.f ?? ""));
    if (usd) assert.match(usd.f!, /\/6\.6693,/);
    const two = withContainers(wb, { ...doc, containers: [...doc.containers, blankContainer()] });
    for (const f of freightOf(two)) assert.match(f!, /\*2\*6\.6693$/);
  });

  it("an old loading with the 1 USD = RMB cell: its rate moves into the formulas and the cell goes", () => {
    const old: Workbook = {
      sheets: [
        sheet("ACT INV", { B40: { v: "Total CNF Value in RMB:" }, E19: { f: "=3300*2*$H$20" }, G20: { v: "1 USD = RMB" }, H20: { v: 6.9 }, E40: { f: "=SUM(E16:E39)" }, A47: { v: "USD Amount:" }, B47: { f: `=IF($H$20="","",TEXT(ROUND(E40/$H$20,0),"0")&" ONLY.")` } }),
        sheet("Performa", { E19: { f: "='ACT INV'!E19/'ACT INV'!$H$20" } }),
      ],
    };
    const out = withoutRateCell(old, null);
    assert.equal(act(out).cells.G20, undefined);
    assert.equal(act(out).cells.H20, undefined);
    assert.equal(act(out).cells.E19.f, "=3300*2*6.9");
    assert.equal(act(out).cells.B47.f, `=TEXT(ROUND(E40/6.9,0),"0")&" ONLY."`);
    assert.equal(get(out, "Performa").cells.E19.f, "='ACT INV'!E19/6.9");
    assert.equal(evaluate(out)("ACT INV", "B47"), `${Math.round((3300 * 2 * 6.9) / 6.9)} ONLY.`);
    // An empty rate cell that formulas use, and no rate known: left alone (nothing to put in).
    const empty = { sheets: [sheet("ACT INV", { E19: { f: "=3300*2*$H$20" }, G20: { v: "1 USD = RMB" } })] };
    assert.equal(withoutRateCell(empty, null), empty);
  });

  it("a USD party's ACT INV keeps its USD freight", () => {
    const usd: Workbook = { sheets: [sheet("ACT INV", { B40: { v: "Total CNF Value in USD:" }, E18: { f: "=700*2*1" } })] };
    assert.equal(withRate(usd, 7.1), usd);
  });

  it("ACT INV's details block can't move; lines below it can", () => {
    assert.equal(lockedArea("ACT INV")?.rows, 16);
    assert.equal(lockedArea("ACT INV")?.cols, 5);
  });
});

describe("formats, borders, merging, copy and paste", () => {
  const s = sheet("X", { A1: { v: "a" }, B1: { v: "b" }, A2: { v: 1, s: { b: true, fill: "#FFFF00" } } });
  const all = { c1: 0, r1: 1, c2: 1, r2: 2 };

  it("format: set on every cell; cleared formats drop empty cells", () => {
    const bold = formatArea(s, all, (st) => ({ ...st, b: true }));
    assert.equal(bold.cells.B2.s?.b, true);
    const plain = formatArea(bold, all, (st) => ({ ...st, b: undefined }));
    assert.equal(plain.cells.B2, undefined);
    assert.deepEqual(plain.cells.A2, { v: 1, s: { fill: "#FFFF00" } });
  });

  it("borders: outside, thick outside (medium), none clears the neighbours' facing edges too", () => {
    const out = borderArea(s, all, "outside");
    assert.deepEqual([out.cells.A1.s?.bt, out.cells.A1.s?.bl, out.cells.A1.s?.br, out.cells.B2.s?.bb], ["thin", "thin", undefined, "thin"]);
    assert.equal(borderArea(s, all, "thick").cells.B2.s?.br, "medium");
    const withBelow = { ...s, cells: { ...s.cells, A3: { s: { bt: "thin" as const } } } };
    assert.equal(borderArea(withBelow, all, "none").cells.A3, undefined);
  });

  it("merge & center keeps the upper-left value; merge across merges each row; unmerge", () => {
    const m = mergeArea(s, { c1: 0, r1: 1, c2: 1, r2: 1 }, "center");
    assert.deepEqual(m.sheet.merges, ["A1:B1"]);
    assert.equal(m.sheet.cells.A1.v, "a");
    assert.equal(m.sheet.cells.A1.s?.h, "center");
    assert.equal(m.sheet.cells.B1, undefined);
    assert.equal(m.dropped, true);
    assert.deepEqual(mergeArea(s, all, "across").sheet.merges, ["A1:B1", "A2:B2"]);
    assert.deepEqual(mergeArea(m.sheet, { c1: 1, r1: 1, c2: 1, r2: 1 }, "unmerge").sheet.merges, []);
  });

  it("copy & paste moves formulas and keeps formats; one cell fills a range; cut moves", () => {
    const wb: Workbook = { sheets: [sheet("X", { A1: { v: 2 }, A2: { v: 3 }, B1: { f: "=A1*10", s: { b: true } } })] };
    const clip = copyArea(wb.sheets[0], { c1: 1, r1: 1, c2: 1, r2: 1 });
    const pasted = pasteClip(wb, "X", { c1: 1, r1: 2, c2: 1, r2: 3 }, clip, 6);
    assert.deepEqual(get(pasted, "X").cells.B2, { f: "=A2*10", s: { b: true } });
    assert.equal(get(pasted, "X").cells.B3.f, "=A3*10");
    assert.equal(evaluate(pasted)("X", "B2"), 30);
    const cut = pasteClip(wb, "X", { c1: 2, r1: 5, c2: 2, r2: 5 }, { ...clip, cut: true }, 6);
    assert.equal(get(cut, "X").cells.B1, undefined);
    assert.equal(get(cut, "X").cells.C5.f, "=A1*10", "a cut formula keeps its references");
  });
});

describe("the download as the panel shows it (2026-12-25)", () => {
  it("a merged line keeps its font, size and centring when its other cells have a border", async () => {
    const { buildLoadingWorkbook } = await import("./export-excel");
    const ExcelJS = (await import("exceljs")).default;
    const doc = newLoading({ loadingNo: 300, date: "2026-12-05", rate: 7 });
    const s = sheet("C.O", { A5: { v: "E.&.O.E", s: { font: "Arial", size: 7, b: true, h: "center" } }, B5: { s: { font: "Calibri", size: 11, bt: "thin" } } }, { merges: ["A5:C5"] });
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await buildLoadingWorkbook(doc, { sheets: [s] }));
    const c = book.getWorksheet("C.O")!.getCell("A5");
    assert.deepEqual([c.font.name, c.font.size, c.font.bold, c.alignment.horizontal], ["Arial", 7, true, "center"]);
  });
  it("an INR price shows its ₹, as Excel does", async () => {
    const { display } = await import("./workbook");
    assert.equal(display(1234.5, '"₹"#,##0.00'), "₹1,234.50");
  });
});

describe("compact invoice sheets, auto row growth, and trailing blank line on Sheet1", () => {
  it("Sheet1 has no empty row above the container total (2026-12-19); an empty container keeps one to type into", async () => {
    const { buildSheet1 } = await import("./sheet1");
    const s = buildSheet1({
      title: "TEST",
      loading_date: "2026-12-05",
      containers: [{ date: "2026-12-05", number: "", seal: "", label: "", actual_weight: null }],
      items: [{ description: "610X6.35MM", weight_kg: 100, price: 450, qty: 500, length: "COMMERCIAL", actual_weight: "5.7-6.0MM", container: 0 }],
    });
    assert.equal(s.layout.blocks[0].first, 7);
    assert.equal(s.layout.blocks[0].last, 7);
    assert.equal(s.layout.blocks[0].totalRow, 8);
    assert.equal(s.binds.get("A8"), undefined, "no empty line");
    assert.equal(s.sheet.cells.D8.f, "=SUM(D7:D7)");
    const empty = buildSheet1({ title: "T", loading_date: "2026-12-05", containers: [{ date: "2026-12-05", number: "", seal: "", label: "", actual_weight: null }], items: [] });
    assert.equal(empty.binds.get("A7")?.k, "blank", "an empty container: one line to type into");
  });

  it("Performa, INVOICE, Packing List, and ACT INV start with 7-line spacing and add a blank line below when the last line is edited", async () => {
    const { growTableSheet, tableTotalRow } = await import("./invoice-sheets");
    const doc = { ...newLoading({ loadingNo: 300, date: "2026-12-05", rate: 7.1 }), usd_rate: 7.1, containers: [{ ...blankContainer(), number: "ABCD1234567" }] };
    let wb = buildInvoiceSheets(doc);
    assert.equal(tableTotalRow(get(wb, "Performa")), 22);
    // The INVOICE and Packing List have an empty line over their heading (2026-12-19): one row lower.
    assert.equal(tableTotalRow(get(wb, "INVOICE")), 23);
    // The Packing List has no sums row (2026-12-19: Quantity and Weight under it give the totals).
    assert.equal(Object.values(get(wb, "Packing List").cells).some((c) => /^=\s*SUM\(/i.test(c.f ?? "")), false);
    // ACT INV: at most 5 empty lines over the total (2026-12-25).
    assert.equal(tableTotalRow(get(wb, "ACT INV")), 28);

    // Edit Performa row 21 (the 7th line right above Total) -> E21 calculates, blank row 22 inserted, Total moves 22 -> 23.
    const perf = get(wb, "Performa");
    perf.cells.C21 = { ...perf.cells.C21, v: 500 };
    perf.cells.D21 = { ...perf.cells.D21, v: 10 };
    wb = growTableSheet(wb, "Performa", { C21: perf.cells.C21, D21: perf.cells.D21 });
    assert.equal(tableTotalRow(get(wb, "Performa")), 23);
    assert.match(get(wb, "Performa").cells.E23.f ?? "", /,SUM\(E15:E22\)\)$/);
    assert.equal(evaluate(wb, [(await import("./sheet1")).sheet1Virtual(doc)])("Performa", "E23"), 5000);
    assert.equal(get(wb, "Performa").cells.A26?.v, "Quantity:");
  });

  it("a new loading's Packing List and INVOICE take their lines from Sheet1 (2026-12-18)", async () => {
    const doc = {
      ...newLoading({ loadingNo: 290, date: "2026-12-05", rate: 7.1 }),
      usd_rate: 7.1,
      containers: [{ ...blankContainer(), number: "SITU2756967" }],
      items: [{ description: "610X6.35MM", weight_kg: 100, price: 450, qty: 500, length: "COMMERCIAL", actual_weight: "5.7-6.0MM", container: 0 }],
    };
    const { syncSheetLines } = await import("./invoice-sheets");
    const { sheet1Virtual } = await import("./sheet1");
    const wb = syncSheetLines(buildInvoiceSheets(doc), doc);
    const ev = evaluate(wb, [sheet1Virtual(doc)]);
    // An empty line over the heading (2026-12-19): the heading on 15, the first line on 16.
    for (const name of ["Packing List", "INVOICE"]) assert.equal(ev(name, "B16"), "610X6.35MM", name);
    // One container: no container heading on the Packing List; the line's kg and pieces from Sheet1.
    assert.deepEqual([ev("Packing List", "C16"), ev("Packing List", "D16")], [50000, 500]);
  });

  // As on all 190 saved loadings: the Performa's table 15-38 empty, "Total Value in USD:" on row 39 (2026-12-10).
  const savedPerforma = (extra: WbSheet["cells"] = {}): Workbook => ({
    sheets: [
      sheet("Performa", {
        A14: { v: "MARKS & No's" },
        B14: { v: "PRODUCT DESCRIPTION" },
        C14: { v: "QNTY IN PCS" },
        D14: { v: "UNIT PRICE" },
        E14: { v: "AMT IN USD" },
        B39: { v: "Total Value in USD:" },
        E39: { f: "=SUM(E15:E38)" },
        A42: { v: "Quantity:" },
        A44: { v: "USD Amount:" },
        B44: { f: '=TEXT(ROUND(E39,0),"0")&" ONLY."' },
        A46: { v: "E.&.O.E" },
        ...extra,
      }, { rows: 50 }),
    ],
  });

  it("a saved Performa's table goes to 7 rows (15-21), as the INVOICE's and the Packing List's; the rows below follow", async () => {
    const { withoutPanelLines, syncSheetLines, tableTotalRow } = await import("./invoice-sheets");
    const doc = { ...newLoading({ loadingNo: 290, date: "2026-12-05", rate: 7.1 }), usd_rate: 7.1 };
    for (const wb of [withoutPanelLines(savedPerforma()), syncSheetLines(savedPerforma(), doc)]) {
      const p = get(wb, "Performa");
      assert.equal(tableTotalRow(p), 22);
      assert.deepEqual([p.cells.B22.v, p.cells.E22.f], ["Total Value in USD:", "=SUM(E15:E21)"]);
      assert.deepEqual([p.cells.A25?.v, p.cells.A27?.v, p.cells.A29?.v], ["Quantity:", "USD Amount:", "E.&.O.E"]);
      assert.equal(p.cells.B27.f, '=TEXT(ROUND(E22,0),"0")&" ONLY."');
      assert.equal(p.cells.B39, undefined);
    }
  });

  it("the Performa's Total Value in USD is ACT INV's USD amount while its table is empty, else its own lines' sum", async () => {
    const { syncSheetLines, withRate, growTableSheet, tableTotalRow, withGoodsValue } = await import("./invoice-sheets");
    const { sheet1Virtual } = await import("./sheet1");
    const doc = {
      ...newLoading({ loadingNo: 290, date: "2026-12-05", rate: 7 }),
      usd_rate: 7,
      containers: [{ ...blankContainer(), number: "SITU2756967" }],
      items: [{ description: "610X6.35MM", weight_kg: 100, price: 450, qty: 500, length: "COMMERCIAL", actual_weight: "", container: 0 }],
    };
    const total = (wb: Workbook) => evaluate(wb, [sheet1Virtual(doc)])("Performa", `E${tableTotalRow(get(wb, "Performa"))}`);
    const words = (wb: Workbook) => {
      const p = get(wb, "Performa");
      const row = Object.keys(p.cells).find((a) => /^A\d+$/.test(a) && /^USD Amount/i.test(String(p.cells[a].v ?? "")))!.slice(1);
      return parseInt(String(evaluate(wb, [sheet1Virtual(doc)])("Performa", `B${row}`)), 10);
    };
    let wb = syncSheetLines(withRate(buildInvoiceSheets(doc), 7), doc);
    assert.ok((total(wb) as number) > 225000 / 7);
    assert.equal(total(wb), words(wb));
    // Synced again the same; another rate and the China file's goods value are followed.
    assert.deepEqual(syncSheetLines(wb, doc), wb);
    assert.ok((total(withRate(wb, 6.5)) as number) > (total(wb) as number));
    assert.equal(total(withGoodsValue(wb, 45646)), 45646);
    assert.equal(total(syncSheetLines(withGoodsValue(buildInvoiceSheets(doc), 45646), doc)), 45646);
    // Lines typed on the Performa: their own sum, also when the table grows.
    const p = get(wb, "Performa");
    const last = tableTotalRow(p)! - 1;
    const typed: WbSheet["cells"] = { [`B${last}`]: { v: "MY LINE" }, [`C${last}`]: { v: 10 }, [`D${last}`]: { v: 5 } };
    wb = growTableSheet({ sheets: wb.sheets.map((s) => (s.name === "Performa" ? { ...p, cells: { ...p.cells, ...typed } } : s)) }, "Performa", typed);
    assert.equal(total(wb), 50);
  });

  it("a Performa line typed on row 30 stays: the table keeps every row down to it", async () => {
    const { withoutPanelLines, tableTotalRow } = await import("./invoice-sheets");
    const p = get(withoutPanelLines(savedPerforma({ B30: { v: "MY OWN LINE" }, C30: { v: 10 }, D30: { v: 5 }, E30: { f: "=C30*D30" } })), "Performa");
    const row = Object.entries(p.cells).find(([, c]) => c.v === "MY OWN LINE")![0].slice(1);
    const total = tableTotalRow(p) ?? 0;
    assert.ok(Number(row) < total, "the typed line stays above the total");
    assert.equal(evaluate({ sheets: [p] })("Performa", `E${total}`), 50);
  });
});

describe("the party's next loading keeps its own freight line, as on its last file", () => {
  // Freight lines as they are on the user's old files (KA FPP247, BALAJI FPP290, CN1 FPP225, B18 FPP289, PRAVEENJI FPP265).
  const lastAct = (rows: WbSheet["cells"], usd = false): Workbook => ({
    sheets: [sheet("ACT INV", { B16: { v: "M.S ELBOW & FITTINGS" }, E16: usd ? undefined : { f: "=Sheet1!@AMOUNT" }, B40: { v: `Total CNF Value in ${usd ? "USD" : "RMB"}:` }, E40: { f: "=SUM(E16:E39)" }, ...rows } as WbSheet["cells"])],
  });
  const three = { ...newLoading({ loadingNo: 296, date: "2026-12-05", rate: 7.1 }), usd_rate: 7.1, containers: [blankContainer(), blankContainer(), blankContainer()] };
  const act = (wb: Workbook) => get(wb, "ACT INV");

  it("its USD a container and its words stay; the containers and this loading's rate change", () => {
    const wb = nextInvoiceSheets(lastAct({ B20: { v: "FRT USD 4000" }, E20: { f: "=4000*2*6.9" } }), three);
    assert.equal(act(wb).cells.E20.f, "=4000*3*7.1");
    assert.equal(act(wb).cells.B20.v, "FRT USD 4000");
  });

  it("words that count the containers follow them", () => {
    const wb = nextInvoiceSheets(lastAct({ B20: { v: "OCEAN FREIGHT USD 3900 X 2 CONT." }, E20: { f: "=3900*2*6.8" } }), three);
    assert.equal(act(wb).cells.E20.f, "=3900*3*7.1");
    assert.equal(act(wb).cells.B20.v, "OCEAN FREIGHT USD 3900 X 3 CONT.");
  });

  it("the rate typed before the containers (=4600*6.9*2) is understood too", () => {
    const wb = nextInvoiceSheets(lastAct({ B20: { v: "FREIGHT USD 4600 X 2 CONT." }, E20: { f: "=4600*6.9*2" } }), three);
    assert.equal(act(wb).cells.E20.f, "=4600*7.1*3");
    assert.equal(rateOf(lastAct({ B20: { v: "FREIGHT USD 4600" }, E20: { f: "=4600*6.9*2" } })), 6.9);
    assert.equal(act(withContainers(wb, { ...three, containers: three.containers.slice(0, 2) })).cells.E20.f, "=4600*7.1*2");
  });

  it("no rate known yet: the last file's rate stays", () => {
    const wb = nextInvoiceSheets(lastAct({ B20: { v: "FRT USD 4000" }, E20: { f: "=4000*2*6.9" } }), { ...three, usd_rate: null });
    assert.equal(act(wb).cells.E20.f, "=4000*3*6.9");
  });

  it("a fixed freight amount stays as typed, and no freight line is added where the party had none", () => {
    const fixed = nextInvoiceSheets(lastAct({ B20: { v: "ADD: FRT & OTHER" }, E20: { v: 62500 }, B21: { v: "CMSN" }, E21: { f: "=E16*0.1" } }), three);
    assert.equal(act(fixed).cells.E20.v, 62500);
    assert.equal(act(fixed).cells.B20.v, "ADD: FRT & OTHER");
    const none = nextInvoiceSheets(lastAct({ B19: { v: "ADD: CMSN 2%" }, E19: { f: "=E16*0.02" }, B20: { v: "INLAND CHARGES" }, E20: { v: 9000 } }), three);
    assert.equal(Object.values(act(none).cells).some((c) => /FREIGHT|FRT/i.test(String(c.v ?? "")) || /^=\d+\*\d+\*/.test(c.f ?? "")), false);
    assert.equal(act(none).cells.E20.v, 9000);
  });

  it("a new party (no earlier loading) still gets the user's freight: USD 3300 × containers × rate", () => {
    const two = { ...three, containers: three.containers.slice(0, 2) };
    const cells = Object.entries(act(buildInvoiceSheets(two)).cells);
    const freight = cells.find(([, c]) => c.f === "=3300*2*7.1");
    assert.ok(freight, "a =3300*2*7.1 freight line");
    assert.equal(act(buildInvoiceSheets(two)).cells[`B${freight[0].slice(1)}`]?.v, "OCEAN FREIGHT USD 3300 X 2 CONT.");
  });

  it("a USD party: its freight in USD (=700*2) counts the containers, and no RMB items line is added", () => {
    const wb = nextInvoiceSheets(lastAct({ B28: { v: "OCEAN FREIGHT USD 700 X 2 CONT." }, E28: { f: "=700*2" } }, true), { ...three, currency: "USD" });
    assert.equal(act(wb).cells.E28.f, "=700*3");
    assert.equal(act(wb).cells.B28.v, "OCEAN FREIGHT USD 700 X 3 CONT.");
    assert.equal(act(wb).cells.E16?.f, undefined);
  });
});

describe("the Packing List's lines: per container, each item once (2026-12-18; no longer 'no lines' of 2026-12-08)", () => {
  // BALAJI's layout (FPP286/290): a product heading, the N/M row, a QTY/CONT column per container.
  const balaji = (extra: WbSheet["cells"] = {}): Workbook => ({
    sheets: [
      sheet("Packing List", {
        A14: { v: "MARKS & No's" },
        B14: { v: "PRODUCT DESCRIPTION" },
        C14: { v: "QNTY IN KGS" },
        D14: { v: "QTY/CONT" },
        E14: { v: "QTY/CONT" },
        B15: { v: "M.S B/W PIPE FITTINGS" },
        A16: { v: "N/M" },
        D38: { f: "=SUM(D16:D37)" },
        E38: { f: "=SUM(E16:E37)" },
        A40: { v: "Packing:" },
        B40: { v: "IN BULK" },
        A42: { v: "Total Cont:" },
        A44: { v: "Quantity:" },
        B44: { v: "34064PCS ONLY." },
        ...extra,
      }, { rows: 50 }),
    ],
  });
  const line = (description: string, qty: number, container: number) => ({ description, weight_kg: 2, price: 10, qty, length: "COMMERCIAL", actual_weight: "5.2-5.5MM", container });
  const doc = {
    ...newLoading({ loadingNo: 291, date: "2026-12-07", rate: 7.1 }),
    containers: [blankContainer(), blankContainer()],
    items: [line("325X5.75MM", 92, 0), line("219X5.75MM", 228, 0), line("325X5.75MM", 100, 1), line("140X5MM", 350, 1)],
  };

  const shownLines = (wb: Workbook) => {
    const pl = get(wb, "Packing List");
    return Object.keys(pl.cells)
      .filter((a) => /^B\d+$/.test(a) && /^=\s*(?:""\s*&\s*)?Sheet1!A\d+$/.test(pl.cells[a].f ?? ""))
      .map((a) => Number(a.slice(1)))
      .sort((x, y) => x - y);
  };
  const rowOfA = (wb: Workbook, re: RegExp) => {
    const pl = get(wb, "Packing List");
    for (let r = 1; r <= pl.rows; r++) if (re.test(String(pl.cells[`A${r}`]?.v ?? ""))) return r;
    return -1;
  };

  it("container by container: its Sheet1 date line, then its items once; heading, N/M, sums and IN BULK stay; the quantity is this loading's pieces", async () => {
    const { syncPackingList } = await import("./invoice-sheets");
    const { sheet1Virtual } = await import("./sheet1");
    const wb = syncPackingList(balaji(), doc);
    const ev = evaluate(wb, [sheet1Virtual(doc)]);
    assert.equal(ev("Packing List", "B15"), "M.S B/W PIPE FITTINGS");
    assert.equal(ev("Packing List", "A16"), "N/M");
    const rows = shownLines(wb);
    assert.equal(rows[0], 16, "from the N/M row");
    const texts = rows.map((r) => String(ev("Packing List", `B${r}`)));
    assert.equal(texts.length, 6, "2 container headings + 2 items each");
    assert.equal(get(wb, "Packing List").cells[`B${rows[0]}`].s?.b, true, "the container heading in bold");
    assert.deepEqual([...texts.slice(1, 3)].sort(), ["219X5.75MM", "325X5.75MM"]);
    assert.deepEqual([...texts.slice(4, 6)].sort(), ["140X5MM", "325X5.75MM"]);
    // No sums row any more (2026-12-19): the total pieces are the Quantity line's.
    assert.equal(Object.values(get(wb, "Packing List").cells).some((c) => /^=\s*SUM\(/i.test(c.f ?? "")), false);
    assert.equal(ev("Packing List", `B${rowOfA(wb, /^Packing/)}`), "IN BULK");
    assert.equal(ev("Packing List", `B${rowOfA(wb, /^Quantity/)}`), "770 PCS", "this loading's pieces, not the last shipment's");
  });

  it("lines the panel wrote before (from Sheet1) are written again, not doubled", async () => {
    const { syncPackingList } = await import("./invoice-sheets");
    const s = { font: "Century Gothic", size: 10 };
    const old = balaji({
      B16: { f: "=Sheet1!A7", s },
      C16: { f: "=Sheet1!E7+Sheet1!E12", s },
      D16: { f: "=Sheet1!D7", s },
      E16: { f: "=Sheet1!D12", s },
      B17: { f: "=Sheet1!A8", s },
      B44: { f: '=TEXT(SUM(D16:D37)+SUM(E16:E37),"0")&"PCS ONLY."' },
    });
    const wb = syncPackingList(old, doc);
    assert.equal(shownLines(wb).length, 6);
    assert.equal(shownLines(syncPackingList(wb, doc)).length, 6);
    const { sheet1Layout } = await import("./sheet1");
    const pl = get(wb, "Packing List");
    assert.equal(pl.cells[`B${rowOfA(wb, /^Quantity/)}`].f, '=TEXT(Sheet1!D' + sheet1Layout(doc).grandRow + ',"0")&" PCS"', "the pieces from Sheet1's grand total, not the old lines");
  });

  it("a saved loading as it opens: the panel's old lines go, the quantity its file says stays (FPP290: 34064PCS)", async () => {
    const { withoutPanelLines } = await import("./invoice-sheets");
    const old = balaji({ B16: { f: "=Sheet1!A7" }, D16: { f: "=Sheet1!D7" } });
    const pl = get(withoutPanelLines(old), "Packing List");
    assert.deepEqual([pl.cells.B16, pl.cells.D16, pl.cells.B29.v], [undefined, undefined, "34064PCS ONLY."]);
  });

  it("lines typed on the Packing List itself stay; a quantity in words stays", async () => {
    const { syncPackingList } = await import("./invoice-sheets");
    const pl = get(syncPackingList(balaji({ B16: { v: "MY OWN LINE" }, C16: { v: 500 }, B44: { v: "AS ABOVE" } }), doc), "Packing List");
    const qRow = Object.keys(pl.cells).find((a) => /^A\d+$/.test(a) && pl.cells[a].v === "Quantity:")!.slice(1);
    assert.deepEqual([pl.cells.B16.v, pl.cells.C16.v, pl.cells[`B${qRow}`].v], ["MY OWN LINE", 500, "AS ABOVE"]);
    // Typed lines down to row 30: they all stay.
    const many = get(syncPackingList(balaji({ B16: { v: "FIRST" }, B30: { v: "LAST" } }), doc), "Packing List");
    const texts = Object.keys(many.cells).filter((a) => /^B\d+$/.test(a)).map((a) => many.cells[a].v);
    assert.ok(texts.includes("FIRST") && texts.includes("LAST"));
  });
});

describe("the charges go by the containers (2026-12-18: inland, loading, CO, insurance and the others)", () => {
  // BALAJI FPP290: 2 containers, INLAND 9000, LOADING CHARGES & CO. 1800, CO 400.
  const last = (rows: WbSheet["cells"], invoice: WbSheet["cells"] = {}): Workbook => ({
    sheets: [
      sheet("ACT INV", { E16: { f: "=Sheet1!@AMOUNT" }, B40: { v: "Total CNF Value in RMB:" }, E40: { f: "=SUM(E16:E39)" }, ...rows }),
      sheet("INVOICE", { A42: { v: "Total Cont:" }, ...invoice }),
    ],
  });
  const charges = { B21: { v: "INLAND CHARGES" }, E21: { v: 9000 }, B22: { v: "LOADING CHARGES & CO." }, E22: { v: 1800 }, B23: { v: "CO CHARGES'" }, E23: { v: 400 } };
  const conts = (n: number) => ({ ...newLoading({ loadingNo: 296, date: "2026-12-07", rate: 7.1 }), usd_rate: 7.1, containers: Array.from({ length: n }, () => blankContainer()) });
  const e = (wb: Workbook, a: string) => get(wb, "ACT INV").cells[a];

  it("2 containers last time, 1 now: inland and loading halve, CO stays fixed, the freight counts 1", () => {
    const wb = nextInvoiceSheets(last({ B20: { v: "FREIGHT USD 3900" }, E20: { f: "=3900*2*6.8" }, ...charges }), conts(1));
    assert.deepEqual([e(wb, "E21").v, e(wb, "E22").v, e(wb, "E23").v, e(wb, "E20").f], [4500, 900, 400, "=3900*1*7.1"]);
    const two = withContainers(wb, { containers: [blankContainer(), blankContainer()], container_type: "20FT" });
    assert.deepEqual([e(two, "E21").v, e(two, "E22").v, e(two, "E20").f], [9000, 1800, "=3900*2*7.1"], "a container added: back to 2 containers' charges");
    const three = nextInvoiceSheets(last({ B20: { v: "FREIGHT USD 3900" }, E20: { f: "=3900*2*6.8" }, ...charges }), conts(3));
    assert.deepEqual([e(three, "E21").v, e(three, "E22").v], [13500, 2700]);
  });

  it("a fixed freight: the containers are read from Total Cont, else from the last loading", () => {
    const fixed = { B20: { v: "ADD: FRT & OTHER" }, E20: { v: 62500 }, ...charges };
    const byText = nextInvoiceSheets(last(fixed, { B42: { v: "2 X 20FT CONTAINER ONLY." } }), conts(1));
    assert.deepEqual([e(byText, "E21").v, e(byText, "E22").v, e(byText, "E20").v], [4500, 900, 31250], "a typed FRT & OTHER halves too");
    const byLast = nextInvoiceSheets(last(fixed), conts(1), 2);
    assert.deepEqual([e(byLast, "E21").v, e(byLast, "E22").v], [4500, 900]);
    const unknown = nextInvoiceSheets(last(fixed), conts(1));
    assert.deepEqual([e(unknown, "E21").v, e(unknown, "E22").v], [9000, 1800], "no count known: left as typed");
  });

  it("insurance and other charges halve; commission, tax and an advance taken off stay", () => {
    const rows = {
      ...charges,
      B24: { v: "INSURANCE CHARGES" }, E24: { v: 400 },
      B25: { v: "GYPSUM BOARD" }, E25: { v: 250 },
      B26: { v: "CMSN" }, E26: { f: "=E16*0.05" },
      B27: { v: "TAX 13%" }, E27: { f: "=E16*0.13" },
      B28: { v: "LESS: ADVANCE" }, E28: { v: -5000 },
      B29: { v: "INLAND CHARGES" }, E29: { f: "=4500*2" },
    };
    const wb = nextInvoiceSheets(last({ B20: { v: "FREIGHT USD 3900" }, E20: { f: "=3900*2*6.8" }, ...rows }), conts(1));
    assert.deepEqual([e(wb, "E24").v, e(wb, "E25").v, e(wb, "E28").v, e(wb, "E29").f], [200, 125, -5000, "=4500*1"]);
    assert.deepEqual([e(wb, "E26").f, e(wb, "E27").f], ["=E16*0.05", "=E16*0.13"]);
  });

  it("which charges go by the containers", async () => {
    const { perContainerCharge } = await import("./invoice-sheets");
    for (const l of ["INLAND CHARGES", "LOADING CHARGES & CO.", "INSURANCE CHARGES", "EXPORT CHARGES", "ADD: FRT & OTHER", "GYPSUM BOARD"]) assert.equal(perContainerCharge(l), true, l);
    for (const l of ["CO CHARGES'", "CO CHARGES", "CMSN", "ADD: CMSN 2%", "TAX 13%", "", "LESS: ADVANCE", "DISCOUNT", "AMOUNT PAID"]) assert.equal(perContainerCharge(l), false, l);
  });

  it("the lines the containers change (and the ACT INV card shows): not a freight formula, not commission or tax", async () => {
    const { containerCharge } = await import("./invoice-sheets");
    assert.equal(containerCharge("INLAND CHARGES", { v: 9000 }), true);
    assert.equal(containerCharge("INSURANCE CHARGES", { v: 400 }), true);
    assert.equal(containerCharge("ADD: FRT & OTHER", { v: 19000 }), true, "a typed freight");
    assert.equal(containerCharge("OCEAN FREIGHT USD 3300 X 2 CONT.", { f: "=3300*2*6.8" }), false, "counts its own containers");
    assert.equal(containerCharge("CMSN", { f: "=E16*0.05" }), false);
    assert.equal(containerCharge("TAX 13%", { f: "=E16*0.13" }), false);
    assert.equal(containerCharge("INLAND CHARGES", undefined), false, "no amount");
  });

  it("the previous loading's row of a charge: same words (numbers aside), else the only one of its kind", async () => {
    const { sameChargeRow } = await import("./invoice-sheets");
    const prev = last({ ...charges, B20: { v: "OCEAN FREIGHT USD 700 X 2 CONT." }, E20: { f: "=700*2" }, B24: { v: "ADD: CMSN 2%" }, E24: { f: "=E16*0.02" } });
    assert.equal(sameChargeRow(prev, "INLAND CHARGES"), 21);
    assert.equal(sameChargeRow(prev, "OCEAN FREIGHT USD 700 X 1 CONT."), 20);
    assert.equal(sameChargeRow(prev, "CMSN 3%"), 24, "the only commission");
    assert.equal(sameChargeRow(prev, "INSURANCE CHARGES"), null);
  });
});

describe("the INVOICE has no item lines, as on all the user's files (2026-12-08)", () => {
  // BALAJI FPP290's INVOICE: QNTY IN PCS | UNIT PRICE | AMT IN USD, "Total Value in USD:" =SUM on row 40.
  const invoice = (extra: WbSheet["cells"] = {}): Workbook => ({
    sheets: [
      sheet("ACT INV", { B19: { v: "FREIGHT USD 3900" }, E19: { f: "=3900*2*6.8" }, B40: { v: "Total CNF Value in RMB:" }, E40: { f: "=SUM(E16:E39)" }, A46: { v: "USD Amount:" }, B46: { v: "45646 ONLY." } }),
      sheet("INVOICE", {
        A14: { v: "MARKS & No's" },
        B14: { v: "PRODUCT DESCRIPTION" },
        C14: { v: "QNTY IN PCS" },
        D14: { v: "UNIT PRICE" },
        E14: { v: "AMT IN USD" },
        B15: { v: "M.S B/W PIPE FITTINGS" },
        A16: { v: "N/M" },
        B40: { v: "Total Value in USD:" },
        E40: { f: "=SUM(E14:E37)" },
        A42: { v: "Total Cont:" },
        A44: { v: "Quantity:" },
        B44: { v: "AS ABOVE" },
        A46: { v: "USD Amount:" },
        ...extra,
      }, { rows: 50 }),
    ],
  });

  it("no lines from Sheet1; the heading and N/M stay; the USD Amount shows ACT INV's (the China file's 总货值)", async () => {
    const { syncInvoiceLines } = await import("./invoice-sheets");
    const wb = syncInvoiceLines(invoice());
    const ev = evaluate(wb);
    assert.deepEqual([ev("INVOICE", "B15"), ev("INVOICE", "A16"), ev("INVOICE", "B16"), ev("INVOICE", "C16")], ["M.S B/W PIPE FITTINGS", "N/M", null, null]);
    // The table 7 rows from N/M (16-22): "Total Value in USD" 40 -> 23, its sum follows (2026-12-08).
    assert.deepEqual([ev("INVOICE", "B23"), get(wb, "INVOICE").cells.E23.f], ["Total Value in USD:", "=SUM(E14:E22)"]);
    assert.equal(get(wb, "INVOICE").cells.B29.f, "='ACT INV'!B46");
    assert.equal(ev("INVOICE", "B29"), "45646 ONLY.");
    assert.equal(ev("INVOICE", "B27"), "AS ABOVE");
  });

  it("lines the panel wrote before are cleared (and its words of their total); the template's empty-row amounts stay", async () => {
    const { syncInvoiceLines } = await import("./invoice-sheets");
    const s = { font: "Century Gothic", size: 10 };
    const tpl = '=IF(OR(C17="",D17=""),"",C17*D17)';
    const old = invoice({
      B16: { f: "=Sheet1!A7", s },
      C16: { f: "=Sheet1!D7+Sheet1!D12", s },
      D16: { f: "=ROUND(Sheet1!C7/6.8,4)", s },
      E16: { f: "=C16*D16", s },
      E17: { f: tpl },
      B46: { f: '=TEXT(ROUND(E40,0),"0")&" ONLY."' },
    });
    const inv = get(syncInvoiceLines(old), "INVOICE");
    for (const a of ["B16", "C16", "D16", "E16"]) assert.deepEqual(inv.cells[a], { s }, a);
    assert.equal(inv.cells.E17.f, tpl);
    assert.equal(inv.cells.B29.f, "='ACT INV'!B46");
  });

  it("lines and a USD Amount typed on the INVOICE itself stay", async () => {
    const { syncInvoiceLines } = await import("./invoice-sheets");
    const inv = get(syncInvoiceLines(invoice({ B16: { v: "MY OWN LINE" }, C16: { v: 184 }, E16: { f: "=C16*D16" }, B46: { v: "32212 ONLY." } })), "INVOICE");
    assert.deepEqual([inv.cells.B16.v, inv.cells.C16.v, inv.cells.E16.f, inv.cells.B29.v], ["MY OWN LINE", 184, "=C16*D16", "32212 ONLY."]);
  });
});

describe("the details block's labels are one size (2026-12-08: Payment Term as dark as the rest)", () => {
  const label = (v: string, size: number) => ({ v, s: { font: "Century Gothic", size, b: true, color: "#0000FF", h: "left" as const } });
  const value = (v: string) => ({ v, s: { font: "Book Antiqua", size: 9, h: "left" as const } });
  // As on all 190 saved loadings: "Payment Term:" at 9, the other labels at 10, the values not bold.
  const saved = (): Workbook => ({
    sheets: ["ACT INV", "INVOICE", "Packing List"].map((n) =>
      sheet(n, {
        A7: label("Consignee:", 10),
        A11: label("Notify Party:", 10),
        C7: label("Date:", 10),
        C8: label("Invoice No:", 10),
        C9: label("B/L No:", 10),
        C10: label("Payment Term:", 9),
        C11: label("Terms:", 10),
        C12: label("Shipped Per:", 10),
        D10: value("D/A 90 DAYS"),
        A9: { v: "SURAT, GUJARAT", s: { font: "Book Antiqua", size: 8 } },
      }),
    ),
  });

  it("Payment Term goes to 10 on ACT INV, INVOICE and the Packing List; its font, bold and colour stay; the values stay", async () => {
    const { withEvenLabels, withoutPanelLines } = await import("./invoice-sheets");
    for (const wb of [withEvenLabels(saved()), withoutPanelLines(saved())]) {
      for (const n of ["ACT INV", "INVOICE", "Packing List"]) {
        const s = get(wb, n);
        assert.deepEqual(s.cells.C10, label("Payment Term:", 10), n);
        assert.deepEqual(s.cells.D10, value("D/A 90 DAYS"), n);
        assert.equal(s.cells.A9.s?.size, 8, n);
      }
    }
  });

  it("labels already one size: the same workbook back", async () => {
    const { withEvenLabels } = await import("./invoice-sheets");
    const wb = withEvenLabels(saved());
    assert.equal(withEvenLabels(wb), wb);
  });
});

describe("the Performa's labels and headings in ACT INV's fonts (2026-12-18: as dark blue as the rest)", () => {
  const look = (font: string, color: string, size = 10) => ({ font, size, b: true, color, h: "left" as const });
  // As on all 196 saved loadings: the Performa's labels Courier New, its headings Arial; ACT INV Century Gothic.
  const saved = (): Workbook => ({
    sheets: [
      sheet("Performa", {
        A7: { v: "Consignee:", s: look("Courier New", "#0000FF") },
        C8: { v: "Invoice No:", s: look("Courier New", "#0000FF") },
        D8: { v: "CSL 2015-16/", s: { font: "Arial", size: 9 } },
        A14: { v: "MARKS & No's", s: look("Arial", "#800080") },
        B14: { v: "PRODUCT DESCRIPTION", s: look("Arial", "#800080") },
        B22: { v: "Total Value in USD:" },
        E22: { f: "=SUM(E15:E21)" },
      }),
      sheet("ACT INV", {
        A7: { v: "Consignee:", s: look("Century Gothic", "#0000FF") },
        C8: { v: "Invoice No:", s: look("Century Gothic", "#0000FF") },
        A14: { v: "MARKS & No's", s: look("Century Gothic", "#800080") },
        B14: { v: "PRODUCT DESCRIPTION", s: look("Century Gothic", "#800080") },
        B40: { v: "Total CNF Value in RMB:" },
        E40: { f: "=SUM(E16:E39)" },
      }),
    ],
  });

  it("the Performa's labels and headings take Century Gothic; colour, size, bold and the values stay", async () => {
    const { withActFonts, withoutPanelLines } = await import("./invoice-sheets");
    for (const wb of [withActFonts(saved()), withoutPanelLines(saved())]) {
      const p = get(wb, "Performa");
      assert.deepEqual(p.cells.A7.s, look("Century Gothic", "#0000FF"));
      assert.deepEqual(p.cells.C8.s, look("Century Gothic", "#0000FF"));
      assert.deepEqual(p.cells.A14.s, look("Century Gothic", "#800080"));
      assert.deepEqual(p.cells.B14.s, look("Century Gothic", "#800080"));
      assert.deepEqual(p.cells.D8.s, { font: "Arial", size: 9 }, "a value stays");
    }
  });

  it("already in ACT INV's fonts: the same workbook back", async () => {
    const { withActFonts } = await import("./invoice-sheets");
    const wb = withActFonts(saved());
    assert.equal(withActFonts(wb), wb);
  });
});

describe("the consignee: the name dark, the address light and small, on the first 4 sheets (2026-12-18)", () => {
  const bold10 = { font: "Book Antiqua", size: 10, b: true, h: "left" as const };
  const plain8 = { font: "Book Antiqua", size: 8, h: "left" as const };
  const consignee = (a8: WbSheet["cells"]["A8"], a9: WbSheet["cells"]["A9"], a10: WbSheet["cells"]["A10"]) => ({ A7: { v: "Consignee:", s: { font: "Century Gothic", size: 10, b: true, color: "#0000FF" } }, A8: a8, A9: a9, A10: a10 });
  // HRITHIK FPP279: ACT INV all bold 10, INVOICE / Packing List name bold 10 and address 8, the Performa typed in plain.
  const saved = (): Workbook => ({
    sheets: [
      sheet("Performa", consignee({ v: "KAMALA FITTING (INDIA)" }, { v: "ADDRESS - 116/1/C 6B 6TH FLOOR" }, { v: "ROAD LILUAH HOWRAH" })),
      sheet("ACT INV", consignee({ v: "KAMALA FITTING (INDIA)", s: bold10 }, { v: "ADDRESS - 116/1/C 6B 6TH FLOOR", s: bold10 }, { v: "ROAD LILUAH HOWRAH", s: bold10 })),
      sheet("INVOICE", consignee({ f: "='ACT INV'!A8", s: bold10 }, { f: "='ACT INV'!A9", s: plain8 }, { f: "='ACT INV'!A10", s: plain8 })),
      sheet("Packing List", consignee({ f: "='ACT INV'!A8", s: bold10 }, { f: "='ACT INV'!A9", s: plain8 }, { f: "='ACT INV'!A10", s: plain8 })),
      sheet("C.O", { A8: { v: "Consignee:", s: bold10 }, A9: { v: "SOMETHING", s: bold10 } }),
    ],
  });

  it("every one of the 4 sheets: the name bold 10, the address 8 not bold; the values and the C.O stay", async () => {
    const { withConsigneeLook } = await import("./invoice-sheets");
    const wb = withConsigneeLook(saved());
    for (const n of ["Performa", "ACT INV", "INVOICE", "Packing List"]) {
      const s = get(wb, n);
      assert.deepEqual([s.cells.A8.s, s.cells.A9.s, s.cells.A10.s], [bold10, plain8, plain8], n);
    }
    assert.deepEqual([get(wb, "ACT INV").cells.A9.v, get(wb, "INVOICE").cells.A9.f], ["ADDRESS - 116/1/C 6B 6TH FLOOR", "='ACT INV'!A9"]);
    assert.deepEqual(get(wb, "C.O").cells.A9, { v: "SOMETHING", s: bold10 });
    assert.equal(withConsigneeLook(wb), wb, "already so: the same workbook back");
  });
});

describe("ACT INV's RMB total has no $ (2026-12-08)", () => {
  // As on all 155 RMB loadings: Excel's Accounting "$" format on "Total CNF Value in RMB:".
  const ACC = '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)';
  const act = (label: string): Workbook => ({
    sheets: [sheet("ACT INV", { B16: { v: "M.S. B/W PIPE FITTING" }, E16: { v: 309884.81 }, B40: { v: label }, E40: { f: "=SUM(E16:E39)", s: { b: true, fmt: ACC, bb: "double" } } }, { rows: 50 })],
  });

  it("RMB: the number without the $ (the Accounting look and the double underline stay); the saved loading as it opens", async () => {
    const { totalRowOf, withoutDollarOnRmb, withoutPanelLines } = await import("./invoice-sheets");
    const { display } = await import("./workbook");
    for (const wb of [withoutDollarOnRmb(act("Total CNF Value in RMB:")), withoutPanelLines(act("Total CNF Value in RMB:"))]) {
      const at = `E${totalRowOf(get(wb, "ACT INV"))}`; // 40, moved up when the empty lines go (2026-12-25)
      const e40 = get(wb, "ACT INV").cells[at];
      assert.deepEqual(e40.s, { b: true, fmt: '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)', bb: "double" });
      assert.equal(display(evaluate(wb)("ACT INV", at), e40.s?.fmt), "309,884.81");
    }
  });

  it("a USD party's total keeps its $", async () => {
    const { withoutDollarOnRmb } = await import("./invoice-sheets");
    const wb = act("Total CNF Value in USD:");
    assert.equal(withoutDollarOnRmb(wb), wb);
    const { display } = await import("./workbook");
    assert.equal(display(309884.81, ACC), "$309,884.81");
  });

  it("a new RMB loading from the template: no $ on its total either", async () => {
    const wb = buildInvoiceSheets({ ...newLoading({ loadingNo: 300, date: "2026-12-08", rate: 7.1 }), usd_rate: 7.1 });
    const s = get(wb, "ACT INV");
    const total = Object.keys(s.cells).find((a) => /^B\d+$/.test(a) && /Total CNF Value in RMB/i.test(String(s.cells[a].v)))!;
    assert.doesNotMatch(s.cells[`E${total.slice(1)}`].s?.fmt ?? "", /\$/);
  });
});

describe("Sheet2: Sheet1 in INR", () => {
  it("prices and amounts × the RMB → INR rate, the rest as on Sheet1; after the file sheets; the rate is read back", async () => {
    const { inrRateOf, syncInrSheet } = await import("./sheet2");
    const { sheet1Virtual } = await import("./sheet1");
    const doc = { ...newLoading({ loadingNo: 291, date: "2026-12-07", rate: 6.8 }), title: "FPP291 BALAJI 6TH SHIPMENT", containers: [blankContainer()], items: [{ description: "325X5.75MM", weight_kg: 24, price: 86, qty: 92, length: "COMMERCIAL", actual_weight: "5.2-5.5MM", container: 0 }] };
    const base: Workbook = { sheets: [sheet("ACT INV", {}), sheet("C.O", {}), sheet("Notes", {})] };
    assert.equal(syncInrSheet(base, doc), base, "no rate, no Sheet2");
    const wb = syncInrSheet(base, doc, 11.85);
    assert.deepEqual(wb.sheets.map((sh) => sh.name), ["ACT INV", "C.O", "Sheet2", "Notes"]);
    assert.equal(inrRateOf(wb), 11.85);
    const ev = evaluate(wb, [sheet1Virtual(doc)]);
    assert.deepEqual([ev("Sheet2", "A1"), ev("Sheet2", "C6"), ev("Sheet2", "F6"), ev("Sheet2", "A7"), ev("Sheet2", "D7")], ["FPP291 BALAJI 6TH SHIPMENT", "INR/PCS", "AMOUNT (INR)", "325X5.75MM", 92]);
    assert.equal(Math.round((ev("Sheet2", "C7") as number) * 100) / 100, 1019.1);
    assert.equal(Math.round((ev("Sheet2", "F7") as number) * 100) / 100, 93757.2);
    const more = { ...doc, items: [...doc.items, { ...doc.items[0], description: "219X5.75MM", price: 39, qty: 228 }] };
    const after = syncInrSheet(wb, more);
    assert.equal(evaluate(after, [sheet1Virtual(more)])("Sheet2", "A8"), "219X5.75MM", "a line added on Sheet1 comes on Sheet2, at the same rate");
    assert.equal(inrRateOf(after), 11.85);
  });

  it("its tab is named after the customer (else the party), follows a new customer, and goes when unticked", async () => {
    const { inrSheetName, inrSheetOf, syncInrSheet, withoutInrSheet } = await import("./sheet2");
    assert.equal(inrSheetName({ customer_name: "Customer name:BRIGHT LINE PIPES TR.L.L.C S.P", party: "B18" }), "BRIGHT LINE PIPES TR.L.L.C S.P");
    assert.equal(inrSheetName({ customer_name: "D P GLOBAL TRADE\nGST 27AB", party: "B18" }), "D P GLOBAL TRADE");
    assert.equal(inrSheetName({ customer_name: "", party: "BALAJI (KOL)" }), "BALAJI (KOL)");
    assert.equal(inrSheetName({ customer_name: "A/B [C]: D*E?F\\G", party: "" }), "A B C D E F G");
    assert.equal(inrSheetName({ customer_name: "X".repeat(40), party: "" }).length, 31);
    assert.equal(inrSheetName({ customer_name: " ", party: "" }), "Sheet2");
    const doc = { ...newLoading({ loadingNo: 291, date: "2026-12-07", rate: 6.8 }), customer_name: "D P GLOBAL TRADE", party: "B18", containers: [blankContainer()], items: [{ description: "325X5.75MM", weight_kg: 24, price: 86, qty: 92, length: "COMMERCIAL", actual_weight: "", container: 0 }] };
    const base: Workbook = { sheets: [sheet("ACT INV", {}), sheet("C.O", {})] };
    const wb = syncInrSheet(base, doc, 11.85);
    assert.deepEqual(wb.sheets.map((sh) => sh.name), ["ACT INV", "C.O", "D P GLOBAL TRADE"]);
    const renamed = syncInrSheet(wb, { ...doc, customer_name: "ROYAL TUBE FITTINGS LLP" });
    assert.deepEqual(renamed.sheets.map((sh) => sh.name), ["ACT INV", "C.O", "ROYAL TUBE FITTINGS LLP"]);
    assert.equal(syncInrSheet(base, { ...doc, customer_name: "C.O" }, 11.85).sheets[2].name, "C.O INR", "a name another tab has gets INR after it");
    assert.equal(inrSheetOf(withoutInrSheet(wb)), null);
    assert.deepEqual(withoutInrSheet(wb).sheets.map((sh) => sh.name), ["ACT INV", "C.O"]);
  });
});

describe("one USD → RMB rate, typed once, everywhere it is used", () => {
  it("6.66: every freight shape and ACT INV's USD amount take it (the INVOICE is in RMB)", async () => {
    const { syncSheetLines } = await import("./invoice-sheets");
    const { sheet1Virtual } = await import("./sheet1");
    const wb: Workbook = {
      sheets: [
        sheet("ACT INV", {
          B19: { v: "FREIGHT USD 3900" },
          E19: { f: "=3900*2*6.8" },
          B20: { v: "FREIGHT USD 4600 X 2 CONT." },
          E20: { f: "=4600*6.8*2" },
          B21: { v: "FRT" },
          E21: { f: "=2600*6.8" },
          B40: { v: "Total CNF Value in RMB:" },
          E40: { f: "=SUM(E16:E39)" },
          A47: { v: "USD Amount:" },
          B47: { f: `=TEXT(ROUND(E40/6.8,0),"0")&" ONLY."` },
        }),
        sheet("INVOICE", { A14: { v: "MARKS & No's" }, B14: { v: "PRODUCT DESCRIPTION" }, C14: { v: "QNTY IN PCS" }, D14: { v: "UNIT PRICE" }, E14: { v: "AMT IN USD" }, A15: { v: "N/M" }, B22: { v: "Total Value in USD:" }, E22: { f: "=SUM(E15:E21)" } }),
      ],
    };
    const doc = { ...newLoading({ loadingNo: 300, date: "2026-12-07", rate: 6.8 }), usd_rate: 6.8, containers: [blankContainer(), blankContainer()], items: [{ description: "325X5.75MM", weight_kg: 24, price: 86, qty: 92, length: "COMMERCIAL", actual_weight: "", container: 0 }] };
    const before = syncSheetLines(wb, doc);
    assert.equal(rateOf(before), 6.8);
    // What the USD -> RMB box does with 6.66.
    const after = syncSheetLines(withRate(before, 6.66), { ...doc, usd_rate: 6.66 });
    const act = get(after, "ACT INV").cells;
    assert.deepEqual([act.E19.f, act.E20.f, act.E21.f], ["=3900*2*6.66", "=4600*6.66*2", "=2600*6.66"]);
    // The total went from row 40 to 27: 5 empty lines after the last charge (2026-12-25).
    assert.equal(act.B34.f, `=TEXT(ROUND(E27/6.66,0),"0")&" ONLY."`);
    assert.equal(rateOf(after), 6.66);
    // The INVOICE's unit price is the line's final RMB price (no quotation or previous loading: its list price, 86), whatever the rate.
    assert.equal(evaluate(after, [sheet1Virtual(doc)])("INVOICE", "D15"), 86);
  });
});
