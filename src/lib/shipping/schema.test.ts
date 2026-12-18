import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shortCompanyName } from "./schema";

describe("a shipping company's short name for the picker box", () => {
  const all = [{ name: "CANGZHOU WANZHEN PIPE FITTING CO., LTD" }, { name: "YIWU HARMONY IMPORT AND EXPORT CO. LTD." }];
  it("the first word: Cangzhou, Yiwu", () => {
    assert.equal(shortCompanyName(all[0].name, all), "Cangzhou");
    assert.equal(shortCompanyName(all[1].name, all), "Yiwu");
  });
  it("more words while another company starts the same way", () => {
    const two = [...all, { name: "YIWU STAR TRADING CO." }];
    assert.equal(shortCompanyName(all[1].name, two), "Yiwu Harmony");
    assert.equal(shortCompanyName("YIWU STAR TRADING CO.", two), "Yiwu Star");
  });
});
