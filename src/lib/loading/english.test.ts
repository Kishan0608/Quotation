import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { englishNote, englishText } from "./english";
import { itemKey } from "./prices";

describe("Chinese notes in English (no Chinese on the client's sheets)", () => {
  it("the NOTE 标准 is STANDARD; English notes stay as they are", () => {
    assert.equal(englishNote("标准"), "STANDARD");
    assert.equal(englishNote("COMMERCIAL"), "COMMERCIAL");
    assert.equal(englishNote("440MM"), "440MM");
  });

  it("the China side's remarks in item names, in English", () => {
    assert.equal(englishText("219X5.75MM 做标记"), "219X5.75MM WITH MARKING");
    assert.equal(englishText("273X5.75MM (做标记)"), "273X5.75MM (WITH MARKING)");
    assert.equal(englishText("325X6.5MM 20# (白点标记)"), "325X6.5MM 20# (WHITE DOT MARKING)");
    assert.equal(englishText('2"XSCH40 180°(中心距152.4MM)'), '2"XSCH40 180°(C-C 152.4MM)');
    assert.equal(englishText('2"XSCH80（不带螺纹）'), '2"XSCH80(WITHOUT THREAD)');
    assert.equal(englishText('12"XSCH40(最薄厚度不低于9.4MM)'), '12"XSCH40(MIN. THICKNESS 9.4MM)');
    assert.equal(englishText('2"XSCH80（5MM以上）'), '2"XSCH80(5MM & ABOVE)');
    assert.equal(englishText("236MM(18MM)X219MM(9MM)(高200MM) REDUCER"), "236MM(18MM)X219MM(9MM)(H 200MM) REDUCER");
    assert.equal(englishText('48" X12MM 1D 不焊接 4片'), '48" X12MM 1D NOT WELDED 4 PCS');
  });

  it("other Chinese is left out; a bracket of it goes as a whole", () => {
    assert.equal(englishText("273X6.25MM 1D (卡6）"), "273X6.25MM 1D");
    assert.equal(englishText('6"XSCH80  WP-11 在老厂'), '6"XSCH80 WP-11');
    assert.equal(/[㐀-鿿]/.test(englishText("89XSCH40 1D  180°  WP-11  在老厂")), false);
  });

  it("text without Chinese is returned as it is; the saved line keeps its key (prices are not touched)", () => {
    const plain = '60X4MM 2"XSCH40 (ISS)';
    assert.equal(englishText(plain), plain);
    assert.equal(itemKey("219X5.75MM 做标记"), "219X5.75MM");
  });
});
