import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { linesToZone, readZones, rowsToZone } from "./tables";

// The user, 2026-12-24: "a quotation in PDF cannot take a perfect value": the tables customers send.

const read = (...tables: string[][][]) => readZones(tables.map(rowsToZone));
const items = (r: ReturnType<typeof read>) => r.candidates.filter((c) => !c.heading);
const lines = (r: ReturnType<typeof read>) => items(r).map((c) => [c.name, c.qty] as [string | undefined, number | null]);

describe("which column is what", () => {
  it("OD | WT (MM) | QTY: WT in mm is the wall, not a weight", () => {
    const r = read([["SL NO", "OD (MM)", "WT (MM)", "QTY (NOS)"], ["1", "114", "3.5", "500"], ["2", "60", "2.5", "300"]]);
    assert.deepEqual(lines(r), [["114X3.5MM", 500], ["60X2.5MM", 300]]);
  });

  it("SIZE | THK with a schedule or a class in its cells: never left out", () => {
    const r = read([["SIZE", "THK", "QTY"], ['2"', "SCH 40", "500"], ['3"', "3.5 MM", "20"], ['4"', "HEAVY", "10"]]);
    assert.deepEqual(items(r).map((c) => [c.name, c.section, c.qty]), [['2" SCH40', undefined, 500], ['3" X 3.5MM', undefined, 20], ['4"', "HEAVY", 10]]);
  });

  it("a schedule or a class under a heading the reader doesn't know", () => {
    const r = read([["ITEM", "SIZE", "SERIES", "QTY"], ["ELBOW", '2"', "SCH 40", "500"], ["TEE", '3"', "HEAVY", "20"]]);
    assert.deepEqual(items(r).map((c) => [c.name, c.section, c.qty]), [['2" SCH40 ELBOW', undefined, 500], ['3" TEE', "HEAVY", 20]]);
  });

  it("DN | S and ODxT; a column nobody can read next to lines without a wall makes the table unsure", () => {
    assert.deepEqual(lines(read([["DN", "S", "QTY"], ["50", "3.5", "500"], ["100", "4.5", "20"]])), [["50 NB X 3.5MM", 500], ["100 NB X 4.5MM", 20]]);
    assert.deepEqual(lines(read([["ODxT", "PCS"], ["60x2.5", "500"], ["114x3.5", "20"]])), [["60x2.5", 500], ["114x3.5", 20]]);
    assert.equal(read([["ITEM", "SIZE", "COL X", "QTY"], ["ELBOW", '2"', "K-40", "500"]]).sure, false);
    assert.equal(read([["ITEM", "SIZE", "SCH", "COL X", "QTY"], ["ELBOW", '2"', "40", "K-7", "500"]]).sure, true);
  });

  it("the walls as columns (SIZE | MEDIUM | HEAVY | SEAMLESS SCH-40): one line a filled cell, with its column's heading", () => {
    const r = read([["SIZE", "MEDIUM", "HEAVY", "SEAMLESS SCH-40"], ['1"', "3000 PCS", "", "500"], ['2"', "", "1000 PCS", ""]]);
    assert.deepEqual(items(r).map((c) => [c.name, c.section, c.qty]), [['1"', "MEDIUM", 3000], ['1"', "SEAMLESS SCH-40", 500], ['2"', "HEAVY", 1000]]);
  });

  it("the sizes as columns", () => {
    const r = read([["ITEM", '1"', '11/2"', '2"'], ["ELBOW SCH 40", "800", "600", ""], ["TEE SCH 40", "", "", "50"]]);
    assert.deepEqual(lines(r), [['1" ELBOW SCH 40', 800], ['11/2" ELBOW SCH 40', 600], ['2" TEE SCH 40', 50]]);
  });

  it("the usual Indian words for pieces: NOS. REQD, NO. OFF, NANG", () => {
    for (const h of ["NOS. REQD", "NO. OFF", "NANG"]) assert.deepEqual(lines(read([["ITEM", h], ['2" SCH40 ELBOW', "500"], ['3" SCH40 ELBOW', "20"]])), [['2" SCH40 ELBOW', 500], ['3" SCH40 ELBOW', 20]], h);
  });

  it("a quantity under a heading the reader doesn't know is taken, and marked", () => {
    const r = read([["SL NO", "ITEM", "SITE A"], ["1", '2" SCH40 ELBOW', "500"], ["2", '3" SCH40 ELBOW', "20"]]);
    assert.deepEqual(lines(r), [['2" SCH40 ELBOW', 500], ['3" SCH40 ELBOW', 20]]);
    assert.ok(items(r).every((c) => c.qtyWhy));
    assert.equal(r.sure, false);
  });

  it("... but never a supplier's price column", () => {
    const r = read([["SIZE", "MIN PRICE", "NOTE", "HUAQIANG"], ['2" Flange 300#', "16", "Q235", "16"], ['3" Flange 300#', "35", "Q235", "35"]]);
    assert.deepEqual(lines(r).map((l) => l[1]), [null, null]);
  });
});

describe("nothing is taken without a word", () => {
  it("metres are not pieces", () => {
    const [a, b] = items(read([["DESCRIPTION", "QTY", "UNIT"], ['2" SCH40 ELBOW', "500", "NOS"], ['2" SCH40 PIPE', "120", "MTR"]]));
    assert.deepEqual([a.qty, a.qtyWhy], [500, undefined]);
    assert.ok(b.qtyWhy);
  });

  it("quantity x rate that is not the amount", () => {
    const [a, b] = items(read([["DESCRIPTION", "QTY", "RATE", "AMOUNT"], ['2" SCH40 ELBOW', "500", "10.00", "5,000.00"], ['3" SCH40 ELBOW', "50", "20.00", "10,000.00"]]));
    assert.equal(a.qtyWhy, undefined);
    assert.ok(b.qtyWhy);
  });

  it("the file's own total is held against the quantities read", () => {
    const table = [["ITEM", "QTY"], ['2" SCH40', "500"], ['3" SCH40', "200"]];
    assert.deepEqual(read([...table, ["TOTAL", "700"]]).sum, { file: 700, read: 700 });
    assert.deepEqual(read([...table, ["TOTAL", "900"]]).sum, { file: 900, read: 700 });
  });

  it("an item written under the table comes in where it stands, marked; a container's line, an address and the terms don't", () => {
    const r = readZones([
      rowsToZone([["ITEM", "QTY"], ['2" SCH40 ELBOW', "500"]]),
      linesToZone(['Also 3" SCH40 TEE 200', "CONTAINER TYPE: 1X 20FT CONT.", "Delivery within 15 days", "Tel 9876543210"]),
      rowsToZone([["ITEM", "QTY"], ['4" SCH40 ELBOW', "50"]]),
    ]);
    assert.deepEqual(items(r).map((c) => c.qty), [500, 200, 50]);
    assert.match(items(r)[1].qtyWhy!, /not in the file's table/);
  });

  it("a letter: sure when every line can be read in one way only", () => {
    const sure = (...t: string[]) => readZones([linesToZone(t)]).sure;
    assert.equal(sure("Dear Sir,", '2" SCH 40 ELBOW - 500 Nos', "114XSCH40 - 500 pcs"), true);
    assert.equal(sure("pls send 2 inch elbow sch 40 50 pcs, same in 3 inch 100"), false);
  });
});
