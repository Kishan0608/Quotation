import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { codeInTitle, loadingCode, parseLoadingCode, shortRef, titleWithCode } from "./code";

describe("a loading's name: series + number", () => {
  it("is typed as FPP300, fpp 300 or another series; a bare number keeps the series", () => {
    assert.deepEqual(parseLoadingCode("FPP300"), { series: "FPP", loading_no: 300 });
    assert.deepEqual(parseLoadingCode("fpp 300"), { series: "FPP", loading_no: 300 });
    assert.deepEqual(parseLoadingCode("SKL-12"), { series: "SKL", loading_no: 12 });
    assert.deepEqual(parseLoadingCode("45", "SKL"), { series: "SKL", loading_no: 45 });
    assert.equal(parseLoadingCode("FPP"), null, "no number");
    assert.equal(parseLoadingCode("12FPP"), null);
    assert.equal(loadingCode({ series: "SKL", loading_no: 12 }), "SKL12");
    assert.equal(loadingCode({ loading_no: 7 }), "FPP7");
  });

  it("the Sheet1 title follows the name", () => {
    assert.equal(codeInTitle("FPP258 DEEPAK 3TH  SHIPMENT"), "FPP258");
    assert.equal(codeInTitle("CA 12TH SHIPMENT"), null, "a mark with the shipment count is not a name");
    assert.equal(titleWithCode("FPP258 DEEPAK 3TH  SHIPMENT", "FPP300"), "FPP300 DEEPAK 3TH  SHIPMENT");
    assert.equal(titleWithCode("FPP1", "SKL5"), "SKL5");
    assert.equal(titleWithCode("DEEPAK 3TH SHIPMENT", "FPP300"), "FPP300 DEEPAK 3TH SHIPMENT");
    assert.equal(titleWithCode("", "FPP300"), "FPP300");
  });
});

describe("a price column names only the quotation's number", () => {
  it("out of a file's name, a saved quotation or a loading", () => {
    const cases = { "FPP316 NOIDA 2026-12-19(1)": "FPP316", "Copy of FPP210 MJ 2026-8-16": "FPP210", "289 B18": "289", "QT-2026-0006": "QT-2026-0006", FPP300: "FPP300", Uploaded: "Uploaded", "WhatsApp Image from customer": "", "": "" };
    for (const [name, no] of Object.entries(cases)) assert.equal(shortRef(name), no, name);
  });
});
