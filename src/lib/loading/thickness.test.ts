import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fillThickness, thicknessFrom } from "./thickness";
import type { LoadingItem } from "./types";

const stock = [
  { description: "165X4.75MM", note: "440MM", weight_kg: 5.1, actual_weight: "4.4-4.6MM" },
  { description: "165X4.75MM", note: "Standard", weight_kg: 6.2, actual_weight: "4.6-4.8MM" },
  { description: '6"X3"XSCH40 REDUCER', note: "CONCENTRIC", weight_kg: 3.15, actual_weight: "6.5-6.6MM  5.5-6.4MM" },
  { description: '6"X3"XSCH40 REDUCER', note: "ECCENTRIC", weight_kg: 3.2, actual_weight: "6.0-6.5MM  5.0-5.5MM" },
  { description: "89X4.25MM", note: "225MM", weight_kg: 1.15, actual_weight: null },
];
const line = (description: string, over: Partial<LoadingItem> = {}): LoadingItem => ({ description, weight_kg: null, price: 1, qty: 1, length: "", actual_weight: "", container: 0, ...over });

describe("ACTUAL THICKNESS: the line's own, else the inventory's", () => {
  it("takes the inventory version with the line's weight, else the first", () => {
    assert.equal(thicknessFrom(line("165X4.75MM", { weight_kg: 6.2 }), stock), "4.6-4.8MM");
    assert.equal(thicknessFrom(line("165X4.75MM", { weight_kg: 5.1 }), stock), "4.4-4.6MM");
    assert.equal(thicknessFrom(line("165X4.75MM"), stock), "4.4-4.6MM");
  });
  it("a reducer's concentric and eccentric thicknesses stay apart", () => {
    assert.equal(thicknessFrom(line('6"X3"XSCH40 REDUCER', { length: "ECCENTRIC" }), stock), "6.0-6.5MM  5.0-5.5MM");
    assert.equal(thicknessFrom(line('6"X3"XSCH40 REDUCER', { length: "CONCENTRIC" }), stock), "6.5-6.6MM  5.5-6.4MM");
  });
  it("a thickness already on the line is kept; nothing found leaves it empty", () => {
    const items = [line("165X4.75MM", { actual_weight: "4.5MM" }), line("89X4.25MM"), line("114X3.5MM"), line("165X4.75MM", { weight_kg: 6.2 })];
    const out = fillThickness(items, stock);
    assert.deepEqual(out.map((i) => i.actual_weight), ["4.5MM", "", "", "4.6-4.8MM"]);
    assert.equal(fillThickness([line("114X3.5MM")], stock).length, 1);
    const same = [line("114X3.5MM")];
    assert.equal(fillThickness(same, stock), same, "unchanged: the same array");
  });
});
