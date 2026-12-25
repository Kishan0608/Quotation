import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PickerItem } from "@/lib/inventory/types";
import { matchCandidates, type ImportRow } from "./match";
import { alignRows, settleRows } from "./two-reads";

const item = (id: string, description: string, note: string | null = null): PickerItem => ({ id, description, note, weight_kg: 1, unit_price: 1, stock_qty: 0, actual_weight: null });
const inventory = [item("e2", '2"XSCH40', "Standard"), item("e3", '3"XSCH40', "Standard"), item("t2", '2"XSCH40 TEE'), item("m35", "114X3.5MM", "300MM"), item("m45", "114X4.5MM", "300MM")];
const read = (...lines: [string, number | null][]): ImportRow[] => matchCandidates(lines.map(([text, qty]) => ({ text, name: text, qty, tableRow: true })), inventory);
const settle = (a: ImportRow[], b: ImportRow[], total?: number) => settleRows(a, b, alignRows(a, b), total);
const red = (r: ImportRow) => r.status !== "matched" || r.issues.length > 0;

describe("two readings of one scan (2026-12-24: one reading alone can be wrong without a word)", () => {
  it("the same lines, written another way, stay as sure as they were", () => {
    const { rows, differs } = settle(read(['2"XSCH40', 500], ["114X3.5MM", 200], ['2"XSCH40 TEE', 30]), read(['MS ELBOW 2" SCH 40', 500], ["ELBOW 114 X 3.5 MM", 200], ['2" SCH40 EQUAL TEE', 30]));
    assert.equal(differs, 0);
    assert.deepEqual(rows.map((r) => [r.matches[0].item.id, r.qty, red(r)]), [["e2", 500, false], ["m35", 200, false], ["t2", 30, false]]);
  });

  it("a word said twice (SEAMLESS under the heading SEAMLESS) is no difference, for an item not in inventory too", () => {
    const under = (text: string, section?: string) => matchCandidates([{ text, name: text, qty: 60, tableRow: true, ...(section ? { section } : {}) }], inventory);
    assert.equal(settle(under('12" MS ELBOW SEAMLESS SCH- 40 R1.5D', "SEAMLESS"), under('12" MS ELBOW SEAMLESS SCH- 40 R1.5D')).differs, 0);
    // Another class is one, though the line's own words are the same.
    assert.equal(settle(under('12" MS ELBOW', "MEDIUM"), under('12" MS ELBOW', "HEAVY")).differs, 1);
  });

  it("SMLS or SEAMLESS, CONCENTRIC in the name or beside it: the same item; ECCENTRIC is another", () => {
    const row = (text: string, read: string, length?: string): ImportRow => ({ text, read, qty: 60, matches: [], status: "none", issues: ["missing"], ...(length ? { length } : {}) });
    const text = '12" MS ELBOW SEAMLESS SCH- 40';
    assert.equal(settle([row(text, '12"XSCH40')], [row(text, '12"XSCH40 SMLS')]).differs, 0);
    assert.equal(settle([row('12" ELBOW SCH- 40', '12"XSCH40')], [row(text, '12"XSCH40 SMLS')]).differs, 1);
    const con = '2"X1"SCH40 CONCENTRIC';
    assert.equal(settle([row(con, '2"X1"SCH40', "CONCENTRIC")], [row(con, con)]).differs, 0);
    assert.equal(settle([row(con, '2"X1" SCH40 REDUCER', "CONCENTRIC")], [row(con, con)]).differs, 0);
    assert.equal(settle([row(con, '2"X1" SCH40 REDUCER', "CONCENTRIC")], [row(con, '2"X11/2" SCH40 REDUCER', "CONCENTRIC")]).differs, 1);
    assert.equal(settle([row(con, con, "CONCENTRIC")], [row(con, con)]).differs, 0);
    assert.equal(settle([row(con, '2"X1"SCH40', "CONCENTRIC")], [row(con, '2"X1"SCH40', "ECCENTRIC")]).differs, 1);
  });

  it("another quantity: the line is red and shows both", () => {
    const { rows, differs } = settle(read(['2"XSCH40', 500], ['3"XSCH40', 200]), read(['2"XSCH40', 50], ['3"XSCH40', 200]));
    assert.equal(differs, 1);
    assert.deepEqual([rows[0].qty, rows[0].issues, rows[0].qtyWhy], [500, ["qty-unclear"], "Read as 500 and, the second time, as 50: check it."]);
    assert.equal(red(rows[1]), false);
  });

  it("a wall read as 3.5 and as 4.5 MM: red, with both items to choose from", () => {
    const { rows } = settle(read(['2"XSCH40', 500], ["114X3.5MM", 200]), read(['2"XSCH40', 500], ["114X4.5MM", 200]));
    assert.deepEqual([rows.length, rows[1].status, rows[1].issues], [2, "check", ["read"]]);
    assert.match(rows[1].why!, /“114X3\.5MM.*” and, the second time, as “114X4\.5MM/);
    assert.deepEqual(rows[1].matches.slice(0, 2).map((m) => m.item.id).sort(), ["m35", "m45"]);
  });

  it("a line only one of them has comes in, in its place, red", () => {
    const { rows, differs } = settle(read(['2"XSCH40', 500], ['3"XSCH40', 200]), read(['2"XSCH40', 500], ['2"XSCH40 TEE', 30], ['3"XSCH40', 200]));
    assert.equal(differs, 1);
    assert.deepEqual(rows.map((r) => [r.matches[0].item.id, red(r)]), [["e2", false], ["t2", true], ["e3", false]]);
  });

  it("the file's own total says which reading is right: nothing is red", () => {
    const a = read(['2"XSCH40', 500], ['3"XSCH40', 280]);
    const b = read(['2"XSCH40', 500], ['3"XSCH40', 200]);
    assert.deepEqual(settle(a, b, 780).rows.map((r) => r.qty), [500, 280]);
    const other = settle(a, b, 700);
    assert.deepEqual([other.rows.map((r) => r.qty), other.differs], [[500, 200], 0]);
    // A total row one of them took for an item is not in the total.
    const extra = settle(read(['2"XSCH40', 500], ['3"XSCH40', 200]), read(['2"XSCH40', 500], ['3"XSCH40', 200], ['2"XSCH40 TEE', 700]), 700);
    assert.equal(extra.rows.length, 2);
  });

  it("the same item twice in the list keeps both lines in their order", () => {
    const { rows, differs } = settle(read(['2"XSCH40', 500], ['3"XSCH40', 200], ['2"XSCH40', 300]), read(['2"XSCH40', 500], ['3"XSCH40', 200], ['2"XSCH40', 300]));
    assert.deepEqual([rows.map((r) => r.qty), differs], [[500, 200, 300], 0]);
  });
});
