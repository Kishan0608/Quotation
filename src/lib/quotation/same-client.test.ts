import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { priceRefFor } from "../loading/invoice-lines";
import { itemKey } from "../loading/prices";
import { isClientsQuote, sameClientCompany, sameParty } from "./same-client";

const SKF = "SKF IRON AND MINING PRIVATE LIMITED";
const SONS = { customer_name: "S.K & SONS", contact_person: "MANOJ JAIN JI" };
const VVS = { customer_name: "VVS MATELS", contact_person: "VEDANT JAIN" };
const TUBE = { customer_name: "TUBE PRODUCTS", contact_person: "VIJAY JI" };

describe("Prev. Quote: only this client's own quotations (the user, 2026-12-25)", () => {
  it("every party of the panel against the saved quotations", () => {
    const parties: [string, string, string][] = [
      ["KA", "S.K & SONS", "SONS"], ["VEDANTJI", "Company Name: VVS METAL", "VVS"], ["VIJAY", "TUBE PRODUCTS INDIA", "TUBE"],
      ["BALAJIKOL", SKF, ""], ["PRAVEENJI", SKF, ""], ["KACHENNAI", SKF, ""], ["MOTIJI", SKF, ""], ["MUKESHJICHENNAI", SKF, ""], ["SKF", SKF, ""],
      ["B18", "D. P GLOBAL TRADE", ""], ["KUPARAMJI", "Montex Forge Industries", ""], ["CN3NAVIN", "N.K.UDYOG", ""], ["ROYAL", "ROYAL TUBE FITTINGS LLP", ""],
      ["B19MAYANKFLANGE", "Mayank Steel Tube Corporation", ""], ["CN3ANILVAIDJI", "FLANGES PRODUCTS(INDIA)", ""], ["CS", "Calcutta pipe fitting Co", ""],
      ["NIKHILDEEPAK", "DEEPAK PIPE FITTING CO.", ""], ["RAKESH", "JINDAL PIPE INDUSTRIES", ""], ["DUBAI", "SKL GENERAL TRADING LLC", ""], ["AMIT", "BHARAT STEEL INDUSTRIES", ""],
    ];
    for (const [party, company, want] of parties) {
      const got = Object.entries({ SONS, VVS, TUBE }).filter(([, q]) => isClientsQuote(q, { companies: [company], party })).map(([k]) => k);
      assert.deepEqual(got, want ? [want] : [], party);
    }
  });
  it("the customer list's spellings", () => {
    for (const [a, b] of [["N.K UDHYOG", "N.K.UDYOG"], ["CULCUTTA PIPE FITTING CO", "Calcutta pipe fitting Co"], ["ROYAL TUBE FITTING LLP", "ROYAL TUBE FITTINGS LLP"], ["MAYANK STEEL", "Mayank Steel Tube Corporation"], ["KAMALA FITTINGS (INDIA)", "Kamala Fitting(India)"]]) assert.ok(sameClientCompany(a, b), a);
    assert.ok(!sameClientCompany("JINDAL PIPE FITTINGS", "JINDAL PIPE INDUSTRIES.") && !sameClientCompany(SKF, SKF));
    assert.ok(isClientsQuote({ customer_name: "NOIDA", contact_person: "MOTI RAM JI" }, { companies: [SKF], party: "MOTIRAMJI" }));
    assert.ok(sameParty("BALAJI (KOL)", "BALAJIKOL") && !sameParty("KA", "KACHENNAI") && !sameParty("", ""));
  });
  it("a price per ton is not a previous price per piece", () => {
    const map = new Map([[itemKey('1"XSCH40'), { price: 4370 }]]);
    assert.equal(priceRefFor(map, { description: '1"XSCH40', length: "" }, 0.98), null);
    assert.equal(priceRefFor(map, { description: '1"XSCH40', length: "" }, 4280)?.price, 4370);
  });
});
