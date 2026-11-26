import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseSheets } from "./parse-lines";

describe("an Excel enquiry with several sheets", () => {
  it("reads every sheet as its own table, even with the columns in other places", () => {
    const elbows = [
      ["ITEM", "QTY"],
      ['2" SCH40 ELBOW', "10"],
      ['3" SCH40 ELBOW', "4"],
    ];
    const tees = [
      ["SR", "QTY", "PARTICULARS"],
      ["1", "5", '2" SCH40 TEE'],
      ["2", "8", '4"X2" SCH40 TEE'],
    ];
    const read = parseSheets([elbows, tees]).map((c) => [c.name ?? c.text, c.qty]);
    assert.deepEqual(read, [
      ['2" SCH40 ELBOW', 10],
      ['3" SCH40 ELBOW', 4],
      ['2" SCH40 TEE', 5],
      ['4"X2" SCH40 TEE', 8],
    ]);
  });
});
