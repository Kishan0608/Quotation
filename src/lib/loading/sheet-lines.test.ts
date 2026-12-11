import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isBlankItem, needsPrice, priceFromText, type KeyedItem } from "./sheet-lines";

const item = (over: Partial<KeyedItem> = {}): KeyedItem => ({ key: "k1", description: "165X4.75MM", weight_kg: 5, price: 19.3, qty: 100, length: "COMMERCIAL", actual_weight: "4.4-4.6MM", container: 0, price_from: "last", price_ref: "FPP257", ...over });

describe("the price's source and the red lines", () => {
  it("says where the price came from", () => {
    assert.equal(priceFromText(item()), "Last given · FPP257");
    assert.equal(priceFromText(item({ price_from: "china" })), "China price");
    assert.equal(priceFromText(item({ price: null, price_from: "none" })), "NO PRICE");
    assert.equal(priceFromText(item({ price_from: "china_file", price_ref: undefined })), "Uploaded China file's price");
    assert.equal(priceFromText(item({ price_from: "file", price_ref: "QT-0012" })), "Uploaded file · QT-0012");
  });
  it("no price = red; empty rows are left out", () => {
    assert.equal(needsPrice(item({ price: null, price_from: "none" })), true);
    assert.equal(needsPrice(item()), false);
    assert.equal(isBlankItem({ ...item(), description: "", qty: null, price: null, weight_kg: null, length: "" }), true);
  });
});
