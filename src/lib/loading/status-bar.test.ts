import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { selectionStats, statText } from "./status-bar";

describe("the status bar under the sheet: Average, Count, Sum of the selection (as in Excel)", () => {
  const AMT = "#,##0.00";
  it("a column of amounts: the sum in the column's format", () => {
    const s = selectionStats([{ v: "AMOUNT" }, { v: 7912, fmt: AMT }, { v: 100000.5, fmt: AMT }, { v: 54184.78, fmt: AMT }, { v: null }]);
    assert.deepEqual(s && [s.count, s.numbers, s.sum], [4, 3, 162097.28]);
    assert.equal(statText(s!.sum, s!.fmt), "162,097.28");
    assert.equal(statText(s!.average, s!.fmt), "54,032.43");
  });

  it("text, TRUE / FALSE and errors count but don't add up; empty cells don't count", () => {
    const s = selectionStats([{ v: 2 }, { v: "325X5.75MM" }, { v: true }, { v: { error: "#REF!" } as never }, { v: "" }, { v: 3 }]);
    assert.deepEqual(s && [s.count, s.numbers, s.sum, s.average], [5, 2, 5, 2.5]);
  });

  it("nothing for one filled cell (Excel shows nothing either); only Count for text", () => {
    assert.equal(selectionStats([{ v: 5 }, { v: null }, { v: "" }]), null);
    const t = selectionStats([{ v: "A" }, { v: "B" }]);
    assert.deepEqual(t && [t.count, t.numbers], [2, 0]);
  });

  it("no float dust: 0.1 + 0.2 = 0.3; General numbers get commas", () => {
    assert.equal(selectionStats([{ v: 0.1 }, { v: 0.2 }])?.sum, 0.3);
    assert.equal(statText(34064), "34,064");
    assert.equal(statText(1.23456, "General"), "1.2346");
  });
});
