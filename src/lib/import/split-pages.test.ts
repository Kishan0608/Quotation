import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { joinCut } from "./split-pages";

describe("a cell cut by the edge of the paper (a wide sheet printed over two pages)", () => {
  it("the letters printed on both pages are kept once", () => {
    assert.equal(joinCut("ELBOW 114X3.5MM SEAM", "SEAMLESS 300MM", true), "ELBOW 114X3.5MM SEAMLESS 300MM");
  });
  it("text that only stands next to it is not joined", () => {
    assert.equal(joinCut("ELBOW 2\"", "500 PCS", false), null);
    assert.equal(joinCut("1200", "200", false), null);
  });
});
