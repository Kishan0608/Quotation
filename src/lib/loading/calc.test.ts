import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { amountOnly, chargeAmount, chargeLabel, chargePct, computeLoading, containersText, financialYear, invoiceNoFor } from "./calc";
import type { LoadingCharge, LoadingDoc, LoadingItem } from "./types";

const item = (price: number, qty: number, over: Partial<LoadingItem> = {}): LoadingItem => ({ description: "X", weight_kg: 1, price, qty, length: "", actual_weight: "", container: 0, ...over });
const doc = (items: LoadingItem[], charges: LoadingCharge[], over: Partial<LoadingDoc> = {}) => ({
  items,
  charges,
  containers: [{ date: "", number: "", seal: "", label: "", actual_weight: null }],
  items_total_override: null,
  usd_rate: null,
  usd_amount: null,
  currency: "RMB" as const,
  ...over,
});

describe("ACT INV of loading 258 (DEEPAK): every figure as in the file", () => {
  const charges: LoadingCharge[] = [
    { kind: "commission", label: "", mode: "pct", value: 2 },
    { kind: "freight", label: "FREIGHT USD 3600", usd: 3600, containers: 1, rate: 6.8 },
    { kind: "inland", label: "", value: 5000 },
    { kind: "loading", label: "", value: 900 },
    { kind: "tax", label: "", mode: "pct", value: 13 },
    { kind: "round", label: "", value: -0.3 },
  ];
  const t = computeLoading(doc([item(126393.3, 1)], charges, { usd_amount: 26340 }));

  it("items 126,393.30; CMSN 2% 2,527.866; freight 24,480; tax 13% 16,431.129; total 175,731.995", () => {
    assert.equal(t.itemsTotal, 126393.3);
    assert.deepEqual(
      t.charges.map((c) => [c.label, c.amount]),
      [
        ["ADD: CMSN 2%", 2527.866],
        ["FREIGHT USD 3600", 24480],
        ["INLAND CHARGES", 5000],
        ["LOADING CHARGES & CO.", 900],
        ["TAX 13%", 16431.129],
        ["", -0.3],
      ],
    );
    assert.equal(t.grandTotal, 175731.995);
    assert.equal(amountOnly(t.grandTotal), "175732 ONLY.");
    assert.equal(t.usdAmount, 26340, "the USD amount typed stays");
  });

  it("commission and tax typed with ×: 0.02 / 0.13 as in Excel, or 1.02 the quotation's way", () => {
    assert.equal(chargePct({ mode: "mul", value: 0.02 }), 2);
    assert.equal(chargePct({ mode: "mul", value: 1.02 }), 2);
    assert.equal(chargePct({ mode: "mul", value: 0.13 }), 13);
    assert.equal(chargeAmount({ kind: "tax", label: "", mode: "mul", value: 0.13 }, 126393.3), 16431.129);
    assert.equal(chargeAmount({ kind: "commission", label: "", mode: "amount", value: 777.78 }, 126393.3), 777.78);
  });
});

describe("loading 289 (CA): CMSN = E16*0.1, freight & other and tax as fixed amounts", () => {
  it("221,515.80 + 62,500 + 22,151.58 + 30,000 - 0.38 = 336,167 (RMB amount 336167)", () => {
    const t = computeLoading(
      doc([item(221515.8, 1)], [
        { kind: "freight", label: "ADD: FRT & OTHER", mode: "amount", value: 62500 },
        { kind: "commission", label: "CMSN", mode: "mul", value: 0.1 },
        { kind: "tax", label: "TAX", mode: "amount", value: 30000 },
        { kind: "round", label: "", value: -0.38 },
      ]),
    );
    assert.deepEqual(t.charges.map((c) => c.amount), [62500, 22151.58, 30000, -0.38]);
    assert.equal(t.grandTotal, 336167);
    assert.equal(amountOnly(t.grandTotal), "336167 ONLY.");
  });
});

describe("the user's freight line: 3300 × containers × USD→RMB rate", () => {
  it("2 containers at 7.1 = 46,860, printed as OCEAN FREIGHT USD 3300 X 2 CONT.", () => {
    const c: LoadingCharge = { kind: "freight", label: "", usd: 3300, containers: 2, rate: 7.1 };
    assert.equal(chargeAmount(c, 0), 46860);
    assert.equal(chargeLabel(c), "OCEAN FREIGHT USD 3300 X 2 CONT.");
  });
});

describe("item sheet totals", () => {
  it("per container and in all; an amount typed over (pipes per ton) is used as is", () => {
    const t = computeLoading(
      doc([item(10, 5, { weight_kg: 2 }), item(4370, 137, { container: 1, amount: 34820.4, total_kg: 7968 })], [], {
        containers: [
          { date: "2026-08-16", number: "A", seal: "", label: "", actual_weight: 27.9 },
          { date: "2026-08-16", number: "B", seal: "", label: "", actual_weight: 27.4 },
        ],
      }),
    );
    assert.deepEqual(t.containers.map((c) => [c.qty, c.kg, c.amount]), [
      [5, 10, 50],
      [137, 7968, 34820.4],
    ]);
    assert.equal(t.itemsSum, 34870.4);
    assert.equal(t.kg, 7978);
  });

  it("the ACT INV items amount can be typed over the item sheet's total", () => {
    const t = computeLoading(doc([item(10, 5)], [{ kind: "tax", label: "", mode: "pct", value: 10 }], { items_total_override: 100 }));
    assert.equal(t.itemsSum, 50);
    assert.equal(t.itemsTotal, 100);
    assert.equal(t.grandTotal, 110);
  });

  it("USD amount: total ÷ USD rate when not typed", () => {
    const t = computeLoading(doc([item(1000, 7)], [], { usd_rate: 7 }));
    assert.equal(t.usdAmount, 1000);
  });
});

describe("invoice no. and words", () => {
  it("follows the loading no. and the Indian financial year (April to March)", () => {
    assert.equal(financialYear("2026-10-15"), "2026-27");
    assert.equal(financialYear("2027-03-31"), "2026-27");
    assert.equal(financialYear("2027-04-01"), "2027-28");
    assert.equal(invoiceNoFor(258, "2026-10-15"), "CSL 2026-27/258");
  });

  it("containers from the container type", () => {
    assert.equal(containersText("2X 20FT CONT.", []), "2 X 20FT CONTAINER ONLY.");
    assert.equal(containersText("1X 40HQ", []), "1 X 40HQ CONTAINER ONLY.");
  });
});
