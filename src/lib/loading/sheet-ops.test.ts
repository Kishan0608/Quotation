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

describe("compact invoice sheets, auto row growth, and trailing blank line on Sheet1", () => {
  it("Sheet1 always keeps one trailing blank item row above the container total", async () => {
    const { buildSheet1 } = await import("./sheet1");
    const s = buildSheet1({
      title: "TEST",
      loading_date: "2026-12-05",
      containers: [{ date: "2026-12-05", number: "", seal: "", label: "", actual_weight: null }],
      items: [{ description: "610X6.35MM", weight_kg: 100, price: 450, qty: 500, length: "COMMERCIAL", actual_weight: "5.7-6.0MM", container: 0 }],
    });
    assert.equal(s.layout.blocks[0].first, 7);
    assert.equal(s.layout.blocks[0].last, 8);
    assert.equal(s.layout.blocks[0].totalRow, 9);
    assert.equal(s.binds.get("A8")?.k, "blank");
    assert.equal(s.sheet.cells.D9.f, "=SUM(D7:D8)");
  });

  it("Performa, INVOICE, Packing List, and ACT INV start with 7-line spacing and add a blank line below when the last line is edited", async () => {
    const { growTableSheet, tableTotalRow } = await import("./invoice-sheets");
    const doc = { ...newLoading({ loadingNo: 300, date: "2026-12-05", rate: 7.1 }), usd_rate: 7.1, containers: [{ ...blankContainer(), number: "ABCD1234567" }] };
    let wb = buildInvoiceSheets(doc);
    assert.equal(tableTotalRow(get(wb, "Performa")), 22);
    assert.equal(tableTotalRow(get(wb, "INVOICE")), 22);
    assert.equal(tableTotalRow(get(wb, "Packing List")), 22);
    assert.equal(tableTotalRow(get(wb, "ACT INV")), 30);

    // Edit Performa row 21 (the 7th line right above Total) -> E21 calculates, blank row 22 inserted, Total moves 22 -> 23.
    const perf = get(wb, "Performa");
    perf.cells.C21 = { ...perf.cells.C21, v: 500 };
    perf.cells.D21 = { ...perf.cells.D21, v: 10 };
    wb = growTableSheet(wb, "Performa", { C21: perf.cells.C21, D21: perf.cells.D21 });
    assert.equal(tableTotalRow(get(wb, "Performa")), 23);
    assert.equal(get(wb, "Performa").cells.E23.f, "=SUM(E15:E22)");
    assert.equal(evaluate(wb)("Performa", "E23"), 5000);
    assert.equal(get(wb, "Performa").cells.A26?.v, "Quantity:");
  });

  it("Packing List automatically mirrors Sheet1 items (Description, QNTY IN KGS, TOT PCS) and totals", async () => {
    const { sheet1Virtual } = await import("./sheet1");
    const doc = {
      ...newLoading({ loadingNo: 290, date: "2026-12-05", rate: 7.1 }),
      usd_rate: 7.1,
      containers: [{ ...blankContainer(), number: "SITU2756967" }],
      items: [{ description: "610X6.35MM", weight_kg: 100, price: 450, qty: 500, length: "COMMERCIAL", actual_weight: "5.7-6.0MM", container: 0 }],
    };
    const wb = buildInvoiceSheets(doc);
    const ev = evaluate(wb, [sheet1Virtual(doc)]);
    assert.equal(ev("Packing List", "B15"), "610X6.35MM");
    assert.equal(ev("Packing List", "C15"), 50000);
    assert.equal(ev("Packing List", "D15"), 500);
    assert.equal(ev("Packing List", "C22"), 50000);
    assert.equal(ev("Packing List", "D22"), 500);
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

describe("the Packing List takes its lines from Sheet1, in the party's own layout", () => {
  // BALAJI's layout (FPP286/290): a product heading, the lines from the N/M row, a QTY/CONT column per container.
  const balaji = (): Workbook => ({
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
      }, { rows: 50 }),
    ],
  });
  const line = (description: string, qty: number, container: number) => ({ description, weight_kg: 2, price: 10, qty, length: "COMMERCIAL", actual_weight: "5.2-5.5MM", container });
  const doc = {
    ...newLoading({ loadingNo: 291, date: "2026-12-07", rate: 7.1 }),
    containers: [blankContainer(), blankContainer()],
    items: [line("325X5.75MM", 92, 0), line("219X5.75MM", 228, 0), line("325X5.75MM", 100, 1), line("140X5MM", 350, 1)],
  };

  it("a QTY/CONT layout: a line per item, each container's pieces in its column; heading, N/M, sums and quantity kept right", async () => {
    const { syncPackingList } = await import("./invoice-sheets");
    const { sheet1Virtual } = await import("./sheet1");
    const wb = syncPackingList(balaji(), doc);
    const ev = evaluate(wb, [sheet1Virtual(doc)]);
    assert.equal(ev("Packing List", "B15"), "M.S B/W PIPE FITTINGS");
    assert.equal(ev("Packing List", "A16"), "N/M");
    assert.deepEqual([ev("Packing List", "B16"), ev("Packing List", "C16"), ev("Packing List", "D16"), ev("Packing List", "E16")], ["325X5.75MM", 384, 92, 100]);
    assert.deepEqual([ev("Packing List", "B17"), ev("Packing List", "D17"), ev("Packing List", "E17")], ["219X5.75MM", 228, null]);
    assert.deepEqual([ev("Packing List", "B18"), ev("Packing List", "D18"), ev("Packing List", "E18")], ["140X5MM", null, 350]);
    assert.equal(ev("Packing List", "B19"), null);
    assert.deepEqual([ev("Packing List", "D38"), ev("Packing List", "E38")], [320, 450]);
    assert.equal(ev("Packing List", "B40"), "IN BULK");
    assert.equal(ev("Packing List", "B44"), "770PCS ONLY.", "this loading's pieces, not the last shipment's");
  });

  it("the same size in both containers is one line, even when its thickness or weight a piece differs", async () => {
    const { syncPackingList } = await import("./invoice-sheets");
    const { sheet1Virtual } = await import("./sheet1");
    // FPP290: 325X5.75MM is 5.2-5.5MM in container 1 and 5.2-5.3MM in container 2; 273X5.75MM 16 kg / 16.5 kg a piece.
    const two = {
      ...doc,
      items: [
        { ...line("325X5.75MM", 92, 0), weight_kg: 24 },
        { ...line("273X5.75MM", 34, 0), weight_kg: 16 },
        { ...line("325X5.75MM", 92, 1), weight_kg: 24, actual_weight: "5.2-5.3MM" },
        { ...line("273X5.75MM", 58, 1), weight_kg: 16.5 },
      ],
    };
    const wb = syncPackingList(balaji(), two);
    const ev = evaluate(wb, [sheet1Virtual(two)]);
    assert.deepEqual([ev("Packing List", "B16"), ev("Packing List", "C16"), ev("Packing List", "D16"), ev("Packing List", "E16")], ["325X5.75MM", 4416, 92, 92]);
    assert.deepEqual([ev("Packing List", "B17"), ev("Packing List", "C17"), ev("Packing List", "D17"), ev("Packing List", "E17")], ["273X5.75MM", 1501, 34, 58]);
    assert.equal(ev("Packing List", "B18"), null, "no second line for either size");
  });

  it("more lines than rows: rows are added inside the table and its sums take them in", async () => {
    const { syncPackingList } = await import("./invoice-sheets");
    const { sheet1Virtual } = await import("./sheet1");
    const many = { ...doc, items: Array.from({ length: 30 }, (_, i) => line(`${100 + i}X5MM`, 10, 0)) };
    const wb = syncPackingList(balaji(), many);
    const ev = evaluate(wb, [sheet1Virtual(many)]);
    assert.equal(ev("Packing List", "B45"), "129X5MM");
    assert.equal(get(wb, "Packing List").cells.D47.f, "=SUM(D16:D46)");
    assert.equal(ev("Packing List", "D47"), 300);
    assert.equal(ev("Packing List", "A49"), "Packing:");
  });

  it("lines typed on the Packing List itself are never replaced", async () => {
    const { syncPackingList } = await import("./invoice-sheets");
    const typed = balaji();
    typed.sheets[0].cells.B16 = { v: "MY OWN LINE" };
    assert.equal(syncPackingList(typed, doc), typed);
  });
});

describe("inland and loading charges go by the containers", () => {
  // BALAJI FPP290: 2 containers, INLAND 9000, LOADING CHARGES & CO. 1800; KA's CO and insurance don't depend on them.
  const last = (rows: WbSheet["cells"], invoice: WbSheet["cells"] = {}): Workbook => ({
    sheets: [
      sheet("ACT INV", { E16: { f: "=Sheet1!@AMOUNT" }, B40: { v: "Total CNF Value in RMB:" }, E40: { f: "=SUM(E16:E39)" }, ...rows }),
      sheet("INVOICE", { A42: { v: "Total Cont:" }, ...invoice }),
    ],
  });
  const charges = { B21: { v: "INLAND CHARGES" }, E21: { v: 9000 }, B22: { v: "LOADING CHARGES & CO." }, E22: { v: 1800 }, B23: { v: "CO CHARGES'" }, E23: { v: 400 } };
  const conts = (n: number) => ({ ...newLoading({ loadingNo: 296, date: "2026-12-07", rate: 7.1 }), usd_rate: 7.1, containers: Array.from({ length: n }, () => blankContainer()) });
  const e = (wb: Workbook, a: string) => get(wb, "ACT INV").cells[a];

  it("2 containers last time, 1 now: inland and loading halve, CO stays, the freight counts 1", () => {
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
    assert.deepEqual([e(byText, "E21").v, e(byText, "E22").v, e(byText, "E20").v], [4500, 900, 62500]);
    const byLast = nextInvoiceSheets(last(fixed), conts(1), 2);
    assert.deepEqual([e(byLast, "E21").v, e(byLast, "E22").v], [4500, 900]);
    const unknown = nextInvoiceSheets(last(fixed), conts(1));
    assert.deepEqual([e(unknown, "E21").v, e(unknown, "E22").v], [9000, 1800], "no count known: left as typed");
  });
});

describe("the INVOICE's lines from Sheet1, in USD", () => {
  // BALAJI FPP290's INVOICE: QNTY IN PCS | UNIT PRICE | AMT IN USD, "Total Value in USD:" =SUM on row 40.
  const invoice = (rate = 6.8): Workbook => ({
    sheets: [
      sheet("ACT INV", { B19: { v: "FREIGHT USD 3900" }, E19: { f: `=3900*2*${rate}` }, B40: { v: "Total CNF Value in RMB:" }, E40: { f: "=SUM(E16:E39)" } }),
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
      }, { rows: 50 }),
    ],
  });
  const it2 = (description: string, price: number, qty: number, container: number) => ({ description, weight_kg: 24, price, qty, length: "COMMERCIAL", actual_weight: "5.2-5.5MM", container });
  const doc = { ...newLoading({ loadingNo: 291, date: "2026-12-07", rate: 6.8 }), usd_rate: null, containers: [blankContainer(), blankContainer()], items: [it2("325X5.75MM", 86, 92, 0), it2("219X5.75MM", 39, 228, 0), it2("325X5.75MM", 86, 92, 1)] };

  it("pieces from Sheet1, unit price = RMB/PCS ÷ the USD rate (4 decimals), amount = pieces × unit price; the total and its words", async () => {
    const { syncInvoiceLines } = await import("./invoice-sheets");
    const { sheet1Virtual } = await import("./sheet1");
    const wb = syncInvoiceLines(invoice(), doc);
    const ev = evaluate(wb, [sheet1Virtual(doc)]);
    assert.equal(ev("INVOICE", "B15"), "M.S B/W PIPE FITTINGS");
    assert.deepEqual([ev("INVOICE", "A16"), ev("INVOICE", "B16"), ev("INVOICE", "C16"), ev("INVOICE", "D16")], ["N/M", "325X5.75MM", 184, 12.6471]);
    assert.equal(Math.round((ev("INVOICE", "E16") as number) * 100) / 100, 2327.07);
    assert.deepEqual([ev("INVOICE", "B17"), ev("INVOICE", "C17"), ev("INVOICE", "D17")], ["219X5.75MM", 228, 5.7353]);
    assert.equal(ev("INVOICE", "B18"), null);
    const total = Math.round((184 * 12.6471 + 228 * 5.7353) * 100) / 100;
    assert.equal(Math.round((ev("INVOICE", "E40") as number) * 100) / 100, total);
    assert.equal(ev("INVOICE", "B46"), `${Math.round(total)} ONLY.`);
  });

  it("a new USD rate: the unit prices follow it; lines typed on the INVOICE stay", async () => {
    const { syncInvoiceLines } = await import("./invoice-sheets");
    const { sheet1Virtual } = await import("./sheet1");
    const first = syncInvoiceLines(invoice(), doc);
    const act = get(first, "ACT INV");
    const again = syncInvoiceLines({ sheets: first.sheets.map((sh) => (sh === act ? { ...act, cells: { ...act.cells, E19: { f: "=3900*2*7.1" } } } : sh)) }, doc);
    assert.equal(evaluate(again, [sheet1Virtual(doc)])("INVOICE", "D16"), 12.1127);
    const typed = invoice();
    typed.sheets[1].cells.B16 = { v: "MY OWN LINE" };
    assert.equal(syncInvoiceLines(typed, doc), typed);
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
});

describe("one USD → RMB rate, typed once, everywhere it is used", () => {
  it("6.66: every freight shape, ACT INV's USD amount and the INVOICE's unit prices take it", async () => {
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
    assert.equal(act.B47.f, `=TEXT(ROUND(E40/6.66,0),"0")&" ONLY."`);
    assert.equal(rateOf(after), 6.66);
    assert.equal(evaluate(after, [sheet1Virtual(doc)])("INVOICE", "D15"), 12.9129, "86 ÷ 6.66");
  });
});
