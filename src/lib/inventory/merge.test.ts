import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planImport } from "./merge";

const row = (description: string, note: string | null, unit_price: number) => ({ description, note, unit_price }) as Parameters<typeof planImport>[0][number];
const has = [
  { id: "con", description: '3"X2"XSCH40 REDUCER', note: "CONCENTRIC", unit_price: 5.7 },
  { id: "ecc", description: '3"X2"XSCH40 REDUCER', note: "ECCENTRIC", unit_price: 6 },
  { id: "tee", description: '3"X2"XSCH40 TEE', note: null, unit_price: 9 },
  { id: "std", description: '12"X10"XSTD REDUCER', note: "CONCENTRIC", unit_price: 55 },
];

describe("an item already in inventory only gets its price (2026-12-24: 68 reducers were added twice)", () => {
  it("a reducer without the word REDUCER or the X before the schedule", () => {
    const plan = planImport([row('3"X2"SCH40', "CONCENTRIC", 4.9), row('3" X 2" SCH40 REDUCER ECCENTRIC', null, 6.5), row('12"X10"STD', "CONCENTRIC", 56)], has);
    assert.deepEqual(plan.inserts, []);
    assert.deepEqual(plan.priceUpdates, [{ price: 4.9, ids: ["con"] }, { price: 6.5, ids: ["ecc"] }, { price: 56, ids: ["std"] }]);
  });
  it("a tee, another size or wall, or a reducer that doesn't say which kind is never taken for it", () => {
    const plan = planImport([row('3"X2"SCH80', "CONCENTRIC", 1), row('3"X21/2"SCH40', "CONCENTRIC", 1), row('3"X2"SCH40', null, 1)], has);
    assert.equal(plan.inserts.length, 3);
    assert.deepEqual(planImport([row('3"X2"SCH40 TEE', null, 8)], has).priceUpdates, [{ price: 8, ids: ["tee"] }]);
  });
});
