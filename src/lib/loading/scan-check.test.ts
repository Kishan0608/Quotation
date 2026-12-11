import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { typedCell, type GridCell } from "./file-formats";
import { checkNote, checkRead, misreadOf, settleReads } from "./scan-check";

const HEAD = ["ITEMS", "WT IN KGS", "RMP/PCS", "QTY", "TOTAL KG", "AMOUNT", "NOTE"];
/** The user's two screenshots (2026-12-08), as the AI copies them: ITEM | WT | ￥PRICE | QTY | TOTAL KG | ￥AMOUNT | NOTE. */
const PIC1 = `12"XSTD|50.00|￥175.00|21|1050.00|￥3,675.00|ISS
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
6"XSCH40 TEE|9.40|￥42.00|75|705.00|￥3,150.00|TEE
|||28391|27424.5|116612|`;
const PIC2 = `457X5.8MM|56.00|￥245.00|20|1120.00|￥4,900.00|COMMERCIAL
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
10"XSCH40 CAP|7.00|￥32.00|100|700.00|￥3,200.00|CAP
|||25114|27427.5|113704|`;

/** A picture's rows as the reader keeps them (figures typed, ￥ amounts as text). */
const grid = (text: string): GridCell[][] => [HEAD, ...text.split("\n").map((l) => l.split("|").map(typedCell))];
const both = () => [...grid(PIC1), ...grid(PIC2)];
/** The rows with one cell of the line `item` (its n-th one) replaced. */
function misread(rows: GridCell[][], item: string, col: number, value: string, nth = 0): GridCell[][] {
  let seen = 0;
  return rows.map((r) => (r[0] === item && seen++ === nth ? r.map((v, c) => (c === col ? typedCell(value) : v)) : r));
}
const cellOf = (rows: GridCell[][], item: string, col: number, nth = 0) => rows.filter((r) => r[0] === item)[nth][col];

describe("misreadOf: one character off", () => {
  it("a digit, two swapped, one dropped, the point moved", () => {
    assert.equal(misreadOf("￥1.16", 1.15), true);
    assert.equal(misreadOf(1560, 1650), true);
    assert.equal(misreadOf("￥3,976.50", 3967.5), true);
    assert.equal(misreadOf("245.00", 254), true);
    assert.equal(misreadOf(355, 3.55), true);
    assert.equal(misreadOf(165, 1650), true);
  });
  it("not two characters off, nor the same figure", () => {
    assert.equal(misreadOf("￥1.16", 1.25), false);
    assert.equal(misreadOf(1650, 1650), false);
    assert.equal(misreadOf("￥17.50", 1.25), false);
    assert.equal(misreadOf("ISS", 1), false);
  });
});

describe("checkRead: the user's two screenshots", () => {
  it("read right: all 50 lines and both totals add up, nothing changed", () => {
    const c = checkRead(both());
    assert.equal(c.lines, 50);
    assert.equal(c.added, 50);
    assert.deepEqual(c.doubts, []);
    assert.deepEqual(c.fixed, []);
    assert.deepEqual(c.rows, both());
    assert.equal(checkNote(c, 1), "All 50 lines add up (WT × QTY, price × QTY and the totals).");
  });

  it("puts right a misread price, quantity, amount, weight and total kg", () => {
    let rows = both();
    rows = misread(rows, "48X4MM", 2, "￥1.16"); // price 1.15
    rows = misread(rows, "1\"XSCH40", 3, "2600", 1); // qty 2000 (another digit: QTY, not both totals)
    rows = misread(rows, "48X4MM", 5, "￥3,976.50", 1); // amount 3,967.50 (two digits swapped)
    rows = misread(rows, "60X4MM", 1, "0.48"); // weight 0.43
    rows = misread(rows, "325X6.5MM", 4, "529.00"); // total kg 592
    const c = checkRead(rows);
    assert.deepEqual(c.doubts, []);
    assert.equal(c.fixed.length, 5);
    assert.equal(cellOf(c.rows, "48X4MM", 2), 1.15);
    assert.equal(cellOf(c.rows, "1\"XSCH40", 3, 1), 2000);
    assert.equal(cellOf(c.rows, "48X4MM", 5, 1), 3967.5);
    assert.equal(cellOf(c.rows, "60X4MM", 1), 0.43);
    assert.equal(cellOf(c.rows, "325X6.5MM", 4), 592);
    assert.match(c.fixed.join("; "), /48X4MM: price 1\.16 → 1\.15/);
    assert.match(checkNote(c, 1), /^All 50 lines add up .*Put right by the sums: /);
  });

  it("a lost decimal point (OCR's 355 for 3.55)", () => {
    const c = checkRead(misread(both(), "76X4MM", 2, "355"));
    assert.deepEqual(c.doubts, []);
    assert.equal(cellOf(c.rows, "76X4MM", 2), 3.55);
  });

  it("what the sums can't tell is a doubt, named, and left as read", () => {
    // 2 characters off (64.50 read 61.80): no single misread explains it.
    const c = checkRead(misread(both(), "219XSCH40", 2, "￥61.80"));
    assert.deepEqual(c.doubts, ["219XSCH40: price × QTY ≠ AMOUNT"]);
    assert.equal(cellOf(c.rows, "219XSCH40", 2), "￥61.80");
    assert.match(checkNote(c, 1), /^Check against the picture: /);
  });

  it("a misread total line is a doubt; a left-out line shows in the totals", () => {
    const total = checkRead(both().map((r) => (r[3] === 28391 ? r.map((v) => (v === 28391 ? 28319 : v)) : r)));
    assert.deepEqual(total.doubts, ["the QTY of the lines adds up to 28391, the total line says 28319"]);
    const left = checkRead(both().filter((r) => r[0] !== "325X4MM"));
    assert.equal(left.lines, 49);
    assert.equal(left.doubts.length, 3);
  });

  it("a list that prints rounded weights (0.43 for 0.425) is not a doubt", () => {
    const rows: GridCell[][] = [HEAD, ["A", 0.43, 1.85, 4000, 1700, 7400], ["B", 0.17, 1.2, 1000, 166.67, 1200], ["C", 0.33, 2, 3000, 1000, 6000]];
    assert.deepEqual(checkRead(rows).doubts, []);
  });
});

describe("settleReads: two reads of the same pictures", () => {
  it("a line one read got wrong takes the other read's line", () => {
    const a = misread(both(), "219XSCH40", 2, "￥61.80");
    // The other read has more doubts (two lines and a total), so the first is kept, its bad line from the other.
    const b = misread(misread(both(), "89X3MM", 2, "￥8.40"), "406X5MM", 3, "75");
    const s = settleReads(a, b);
    assert.deepEqual(s.doubts, []);
    assert.equal(cellOf(s.rows, "219XSCH40", 2), 64.5);
    assert.equal(cellOf(s.rows, "89X3MM", 2), "￥3.70");
    assert.equal(s.lines, 50);
    assert.deepEqual(s.fixed, ["219XSCH40: price 61.80 → 64.5 (the other read)"]);
  });

  it("the read without doubts is kept as it is", () => {
    const a = misread(both(), "219XSCH40", 2, "￥61.80");
    for (const s of [settleReads(a, both()), settleReads(both(), a)]) {
      assert.deepEqual(s.doubts, []);
      assert.deepEqual(s.fixed, []);
      assert.deepEqual(s.rows, both());
    }
  });

  it("an item name the reads disagree on is a doubt", () => {
    const b = both().map((r) => (r[0] === "219X5.75MM" ? ["219X5.7SMM", ...r.slice(1)] : r));
    const s = settleReads(both(), b);
    assert.equal(s.doubts.length, 2);
    assert.match(s.doubts[0], /^219X5\.75MM: the two reads differ \("219X5\.75MM" \/ "219X5\.7SMM"\)/);
  });

  it("both reads agree: nothing to check", () => {
    const s = settleReads(both(), both());
    assert.deepEqual(s.doubts, []);
    assert.equal(checkNote(s, 2), "All 50 lines add up (WT × QTY, price × QTY and the totals), and two reads agree.");
  });
});

describe("headings: the price column as the files write it", () => {
  it("a bare RMB heading (FPP287) is checked; RMB/T (a price per ton) is not", () => {
    // 5.15 read as 5.18: only the price, one digit off, makes 7 x price = 36.05.
    const pcs = checkRead([["ITEMS", "WT IN KGS", "RMB", "QTY", "TOTAL KG", "AMOUNT"], ["A", 2, 5.15, 7, 14, 36.05], ["B", 2, 5.18, 7, 14, 36.05]]);
    assert.deepEqual(pcs.doubts, []);
    assert.deepEqual(pcs.fixed, ["B: price 5.18 → 5.15"]);
    const ton = checkRead([["ITEMS", "WT IN KGS", "RMB/T", "QTY", "TOTAL KG", "AMOUNT"], ["A", 2, 5100, 100, 200, 1020]]);
    assert.deepEqual(ton.doubts, []);
    assert.deepEqual(ton.fixed, []);
  });
});

describe("an item written over 2 cells under one ITEM heading", () => {
  it("merged (ITEM twice) or an empty heading: the item is both cells; the next heading stops it", () => {
    for (const head of [["ITEM", "ITEM"], ["ITEM", ""]]) {
      const c = checkRead([[...head, "WT IN KGS", "RMB/PCS", "QTY", "TOTAL KG", "AMOUNT"], ['2"', "FLANGE 30#", 1.5, 4.2, 10, 15, 42], ['2"', "FLANGE 30#", 1.5, 4.2, 10, 15, 24]]);
      assert.equal(c.lines, 2);
      assert.deepEqual(c.fixed, ['2" FLANGE 30#: AMOUNT 24 → 42']);
    }
  });
});
