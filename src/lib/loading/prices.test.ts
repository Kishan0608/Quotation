import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { billedAtChinaPrice, chargesFrom, lengthsFor, nextTitle, ordinal, shipmentOrdinal } from "./defaults";
import { applyClientPrices, clientLength, itemKey, keepsChinaLengths, keptLength, priceBook } from "./prices";
import type { LoadingCharge, LoadingItem } from "./types";

const line = (description: string, over: Partial<LoadingItem> = {}): LoadingItem => ({ description, weight_kg: 1, price: null, qty: 10, length: "", actual_weight: "", container: 0, ...over });

describe("the client's price (the user's rule, 2026-12-08: only from the files uploaded)", () => {
  // Quotation 18, China loading 17.6, given to this client last time 19.3 -> 17.6: the uploaded file's price.
  const quotation = priceBook([{ ref: "QT-2026-0012", items: [{ description: "165X4.75MM", length: "440MM", price: 18 }, { description: "114X3.5MM", length: "300MM", price: 7.1 }, { description: "6\"X3\"XSCH40 REDUCER", length: "CONCENTRIC", price: 17 }] }]);

  it("the uploaded China file's own price wins over the quotation (nothing from the party's old loadings)", () => {
    const [a] = applyClientPrices([line("165X4.75MM", { china_price: 17.6, length: "COMMERCIAL" })], quotation);
    assert.deepEqual([a.price, a.price_from, a.price_ref], [17.6, "china_file", undefined]);
    // A line priced "last" before the rule changed takes the file's price too.
    const [b] = applyClientPrices([line("165X4.75MM", { china_price: 17.6, price: 19.3, price_from: "last", price_ref: "FPP257" })], quotation);
    assert.deepEqual([b.price, b.price_from], [17.6, "china_file"]);
  });

  it("a line the file gives no price takes the uploaded quotation's; neither: empty and red", () => {
    const [b, c, d] = applyClientPrices([line("114X3.5MM"), line("89X4.25MM", { china_price: 0 }), line("TYPED NEW ITEM")], quotation);
    assert.deepEqual([b.price, b.price_from, b.price_ref], [7.1, "quotation", "QT-2026-0012"]);
    assert.deepEqual([c.price, c.price_from], [null, "none"]);
    assert.deepEqual([d.price, d.price_from], [null, "none"]);
  });

  it("typed prices stay; a line priced from the inventory keeps saying so", () => {
    const [t, inv] = applyClientPrices([line("114X3.5MM", { price: 8, price_from: "typed", china_price: 6.7 }), line("60X4MM", { price: 1.85, price_from: "china", china_price: 1.85 })], quotation);
    assert.deepEqual([t.price, t.price_from], [8, "typed"]);
    assert.deepEqual([inv.price, inv.price_from], [1.85, "china"]);
  });

  it("lines typed or picked from the inventory: the uploaded quotation's price, else the inventory's", () => {
    const stock = new Set([0, 1, 2]);
    const [q, inv, none] = applyClientPrices([line("114X3.5MM", { china_price: 6.7 }), line("60X4MM", { china_price: 1.85 }), line("NEW")], quotation, stock);
    assert.deepEqual([q.price, q.price_from], [7.1, "quotation"]);
    assert.deepEqual([inv.price, inv.price_from], [1.85, "china"]);
    assert.deepEqual([none.price, none.price_from], [null, "none"]);
  });

  it("lines that took the China file's price don't make the party a China-price party", () => {
    const fromFile = (d: string, p: number) => line(d, { price: p, china_price: p, price_from: "china_file" });
    const firstLoading = { items: [fromFile("A", 1), fromFile("B", 2), fromFile("C", 3), fromFile("D", 4)] };
    assert.equal(billedAtChinaPrice([firstLoading]), false);
    const chinaParty = { items: ["A", "B", "C", "D"].map((d, k) => line(d, { price: k + 1, china_price: k + 1, price_from: "china" })) };
    assert.equal(billedAtChinaPrice([chinaParty]), true);
  });

  it("concentric and eccentric reducers keep their own quotation prices", () => {
    const [con, ecc] = applyClientPrices([line("6\"X3\"XSCH40 REDUCER", { length: "CONCENTRIC" }), line("6\"X3\"XSCH40 REDUCER", { length: "ECCENTRIC" })], quotation);
    assert.equal(con.price, 17);
    assert.equal(ecc.price, null);
  });
});

describe("the same item on the China sheet and the client sheet", () => {
  it("spaces, Chinese notes and a measured wall in brackets don't make another item", () => {
    assert.equal(itemKey('12"XSCH40(最薄厚度不低于9.4MM)'), itemKey('12"XSCH40'));
    assert.equal(itemKey("325X5MM (4.8-5.0MM)"), itemKey("325X5MM"));
    assert.equal(itemKey("355X5MM (做标记)"), itemKey("355X5MM"));
    assert.equal(itemKey("22\" X8.38MM"), itemKey('22"X8.38MM'));
    assert.notEqual(itemKey("114XSCH40 (OIL PIPE)"), itemKey("114XSCH40"));
  });

  it("seamless is another item, however it is written (the user, 2026-12-12)", () => {
    const smls = itemKey('2"XSCH40（SMLS）');
    assert.notEqual(smls, itemKey('2"XSCH40'));
    assert.equal(itemKey('2"XSCH40 SMLS'), smls);
    assert.equal(itemKey('2"XSCH40 SEAMLESS'), smls);
    assert.equal(itemKey('2"XSCH40（无缝）'), smls);
    assert.equal(itemKey('2"XSCH40（最薄厚度不低于3.5MM，无缝）'), smls);
    // FPP224's line: 纯无缝 (pure seamless) between the other words.
    assert.equal(itemKey('3"XSCH80 1D 180° 纯无缝 20#'), itemKey('3"XSCH80 1D 180° SMLS 20#'));
    assert.notEqual(itemKey('3"XSCH80 1D 180° 纯无缝 20#'), itemKey('3"XSCH80 1D 180° 20#'));
    assert.notEqual(itemKey('4"XSCH80(CTW NOT SEAMLESS )'), itemKey('4"XSCH80 SMLS'));
  });

  it("LENGTH for the client: Chinese = ISS, mm length or range = COMMERCIAL, the rest as written", () => {
    assert.equal(clientLength("1750MM"), "COMMERCIAL");
    assert.equal(clientLength(" 440 mm "), "COMMERCIAL");
    assert.equal(clientLength("100-150MM"), "COMMERCIAL");
    assert.equal(clientLength("100MM-150MM"), "COMMERCIAL");
    assert.equal(clientLength("100 ~ 150 mm"), "COMMERCIAL");
    assert.equal(clientLength("100～150MM"), "COMMERCIAL");
    assert.equal(clientLength("标准"), "ISS");
    assert.equal(clientLength("做标记"), "ISS");
    assert.equal(clientLength("Standard"), "ISS");
    assert.equal(clientLength("STD"), "ISS");
    assert.equal(clientLength("CONCENTRIC"), "CONCENTRIC");
    assert.equal(clientLength("Q235"), "Q235");
    assert.equal(clientLength("6MTRS"), "6MTRS");
    assert.equal(clientLength("100-150"), "100-150");
    assert.equal(clientLength("one box"), "one box");
    assert.equal(clientLength(""), "");
  });

  it("a client who keeps the China lengths: mm stays, 标准 is ISS (the user, 2026-12-12)", () => {
    assert.equal(keptLength("440MM"), "440MM");
    assert.equal(keptLength(" 100～150MM "), "100～150MM");
    assert.equal(keptLength("标准"), "ISS");
    assert.equal(keptLength("Standard"), "ISS");
    assert.equal(keptLength("CONCENTRIC"), "CONCENTRIC");
    assert.equal(keptLength(""), "");
  });

  it("ISS lines don't stop a party keeping its China lengths; COMMERCIAL lines do", () => {
    const lens = (...l: string[]) => l.map((length) => ({ length }));
    // MOTIJI FPP266: 24 mm lengths, 37 标准 -> now 37 ISS: still a keep-the-China-lengths party.
    assert.equal(keepsChinaLengths(lens("440MM", "300MM", "ISS", "ISS", "ISS")), true);
    assert.equal(keepsChinaLengths(lens("440MM", "COMMERCIAL", "COMMERCIAL", "ISS")), false);
    assert.equal(keepsChinaLengths(lens("ISS", "ISS")), false);
  });
});

describe("the China file's lengths on a new loading", () => {
  const items = [
    { ...line("165X4.75MM"), length: "COMMERCIAL", sheetLength: "440MM" },
    { ...line("219X5.75MM"), length: "ISS", sheetLength: "标准" },
  ];
  it("a party that keeps the China lengths gets 440MM and ISS, never 标准", () => {
    const last = [line("A", { length: "300MM" }), line("B", { length: "标准" })];
    assert.deepEqual(lengthsFor(items, last).map((i) => i.length), ["440MM", "ISS"]);
  });
  it("every other party: COMMERCIAL and ISS", () => {
    assert.deepEqual(lengthsFor(items, [line("A", { length: "COMMERCIAL" })]).map((i) => i.length), ["COMMERCIAL", "ISS"]);
    assert.deepEqual(lengthsFor(items, null).map((i) => i.length), ["COMMERCIAL", "ISS"]);
  });
});

describe("a new loading from the party's last one", () => {
  it("billed at the China price: 4 lines in 5 at exactly the China price", () => {
    const at = (p: number, c: number) => line("X", { price: p, china_price: c });
    assert.equal(billedAtChinaPrice([{ items: [at(189, 189), at(63.5, 63.5), at(80, 80), at(39, 39)] }]), true);
    assert.equal(billedAtChinaPrice([{ items: [at(485, 460), at(255, 242), at(155, 148), at(39, 39)] }]), false);
  });

  it("charges: commission and tax as last time, inland / loading as last time, freight 3300 × containers × rate", () => {
    const last: LoadingCharge[] = [
      { kind: "commission", label: "ADD: CMSN 2%", mode: "pct", value: 2 },
      { kind: "freight", label: "FREIGHT USD 3600", usd: 3600, containers: 1, rate: 6.8 },
      { kind: "inland", label: "INLAND CHARGES", value: 5000 },
      { kind: "loading", label: "LOADING CHARGES & CO.", value: 900 },
      { kind: "tax", label: "TAX 13%", mode: "pct", value: 13 },
      { kind: "round", label: "", value: -0.3 },
    ];
    assert.deepEqual(chargesFrom(last, 2, 7.1), [
      { kind: "commission", label: "", mode: "pct", value: 2 },
      { kind: "freight", label: "", usd: 3300, containers: 2, rate: 7.1 },
      { kind: "inland", label: "INLAND CHARGES", value: 5000 },
      { kind: "loading", label: "LOADING CHARGES & CO.", value: 900 },
      { kind: "tax", label: "", mode: "pct", value: 13 },
    ]);
  });

  it("the next title counts the shipment on (including party counter 51 -> 52)", () => {
    assert.equal(nextTitle("FPP258 DEEPAK 3TH  SHIPMENT", 291), "FPP291 DEEPAK 4TH  SHIPMENT");
    assert.equal(nextTitle("FPP289 CA(T) 57TH  SHIPMENT（LOADING FROM WAREHOUS-2)", 300), "FPP300 CA(T) 58TH  SHIPMENT");
    assert.equal(nextTitle("FPP210 MJ 10TH SHIPMENT", 220), "FPP220 MJ 11TH SHIPMENT");
    assert.equal(nextTitle("FPP200 MAYANK", 201, 52), "FPP201 MAYANK 52ND SHIPMENT");
    assert.equal(nextTitle("FPP200 MAYANK 51ST SHIPMENT", 201, 52), "FPP201 MAYANK 52ND SHIPMENT");
    assert.equal(shipmentOrdinal("FPP200 MAYANK 51ST SHIPMENT"), 51);
    assert.equal(ordinal(52), "52ND");
    assert.equal(nextTitle("", 5), "FPP5");
  });

  it("per-item history falls back to older quotation/loading when newest one omitted an item", () => {
    const history = priceBook([
      { ref: "QT-2026-0010", items: [{ description: '6" ELBOW', price: 320 }] },
      { ref: "QT-2026-0009", items: [{ description: '6" ELBOW', price: 300 }, { description: '5" ELBOW', price: 120 }] },
    ]);
    assert.deepEqual(history.get(itemKey('6" ELBOW')), { price: 320, ref: "QT-2026-0010" });
    assert.deepEqual(history.get(itemKey('5" ELBOW')), { price: 120, ref: "QT-2026-0009" });
  });
});

describe("the party of an uploaded China file", () => {
  const rows = [
    { party: "B18", title: "FPP289 CA(T) 57TH  SHIPMENT", customer_name: "D P GLOBAL TRADE" },
    { party: "NIKHIL (DEEPAK)", title: "FPP258 DEEPAK 3TH  SHIPMENT", customer_name: "DEEPAK PIPE FITTING CO." },
    { party: "MOTI JI", title: "FPP267 MOTI 8TH SHIPMENT", customer_name: "SKF IRON AND MINING PRIVATE LIMITED" },
    { party: "MUKESHJI CHENNAI", title: "FPP263 MJ 15TH SHIPMENT", customer_name: "SKF IRON AND MINING PRIVATE LIMITED" },
  ];
  it("found by the mark in the title, else by a client name only one party has", async () => {
    const { guessParty, titleCode, titleMarkWords } = await import("./defaults");
    assert.equal(titleCode("FPP289 CA(T) 57TH  SHIPMENT（LOADING FROM WAREHOUS-2)"), "CAT");
    assert.deepEqual(titleMarkWords("FPP290 BALAJI 5TH SHIPMENT"), ["BALAJI"]);
    assert.equal(guessParty(rows, "FPP294 CA(T) 58TH  SHIPMENT（", "D P GLOBAL TRADE"), "B18");
    assert.equal(guessParty(rows, "FPP300 DEEPAK 4TH SHIPMENT", ""), "NIKHIL (DEEPAK)");
    assert.equal(guessParty(rows, "FPP301 NEW 1ST SHIPMENT", "DEEPAK PIPE FITTING CO."), "NIKHIL (DEEPAK)");
    assert.equal(guessParty(rows, "FPP302 NEW 1ST SHIPMENT", "SKF IRON AND MINING PRIVATE LIMITED"), null, "two parties use this name");
    assert.equal(guessParty([{ party: "BALAJI (KOL)", title: "OLD", customer_name: "" }], "FPP290 BALAJI 5TH SHIPMENT", ""), "BALAJI (KOL)");
  });

  it("two parties with one mark: the one with the file's client (2026-12-08: FPP295 KA(CHENNAI) went to S.K & SONS' KA)", async () => {
    const { guessParty } = await import("./defaults");
    // As saved, newest first: KA is S.K & SONS (FPP247), KACHENNAI is SKF IRON (FPP243).
    const ka = [
      { party: "B18", title: "FPP278 C-A(KRISHNA) 55TH  SHIPMENT", customer_name: "D P GLOBAL TRADE" },
      { party: "KA", title: "FPP247 KA 10TH SHIPMENT", customer_name: "S.K & SONS" },
      { party: "KACHENNAI", title: "FPP243 KA 9TH SHIPMENT", customer_name: "SKF IRON AND MINING PRIVATE LIMITED" },
      { party: "KA", title: "FPP208 KA SHIPMENT", customer_name: "SKF IRON AND MINING PRIVATE LIMITED" },
    ];
    const title = "FPP295 KA 12TH SHIPMENT(LOADING FROM WAREHOUSE-1)";
    assert.equal(guessParty(ka, title, "SKF IRON AND MINING PRIVATE LIMITED"), "KACHENNAI");
    assert.equal(guessParty(ka, title, "S.K & SONS"), "KA");
    assert.equal(guessParty(ka, title, ""), "KA", "no client: the newest with the mark, as before");
    assert.equal(guessParty(ka, title, "SOMEONE NEW"), "KA", "a client none of them has: the newest with the mark");
    assert.equal(guessParty(ka, "FPP294 CA(KRISHNA) 58TH  SHIPMENT（LOADING FROM WAREHOUS-2)", "D P GLOBAL TRADE"), "B18");
  });
});

describe("manual item matching against inventory", () => {
  it("matches by itemKey and respects length variants", async () => {
    const { findStockItem } = await import("./thickness");
    const stock = [
      { description: "610X6.35MM", note: "1750MM", weight_kg: 100, unit_price: 100, actual_weight: "5.7-6.0MM" },
      { description: '6"X3"XSCH40 REDUCER', note: "CONCENTRIC", weight_kg: 3.1, unit_price: 17, actual_weight: "6.5MM" },
      { description: '6"X3"XSCH40 REDUCER', note: "ECCENTRIC", weight_kg: 3.3, unit_price: 19, actual_weight: "6.5MM" },
      { description: "114X3.5MM", note: "Standard", weight_kg: 55.2, unit_price: 210, actual_weight: "3.3MM" },
    ];
    assert.equal(findStockItem("610 x 6.35 mm", "", stock)?.unit_price, 100);
    assert.equal(findStockItem("610X6.35MM", "COMMERCIAL", stock)?.note, "1750MM");
    assert.equal(findStockItem('6"x3"xsch40 reducer', "ECCENTRIC", stock)?.unit_price, 19);
    assert.equal(findStockItem("114X3.5MM", "ISS", stock)?.weight_kg, 55.2);
    assert.equal(findStockItem("114X3.5MM", "CUSTOM", stock, true), null);
    assert.equal(findStockItem("UNKNOWN PIPE", "", stock), null);
  });
});
