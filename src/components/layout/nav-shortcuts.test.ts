import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { adjacentSheet, pageForKey, sheetForKey } from "./nav-shortcuts";

const items = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/quotations", label: "Quotations" },
  { href: "/loadings", label: "Loading" },
  { href: "/customers", label: "Customers" },
  { href: "/inventory", label: "Inventory" },
  { href: "/sizes", label: "Pipe size chart" },
  { href: "/calculator", label: "Calculator" },
  { href: "/settings", label: "Company settings" },
];

describe("open a page with the first letter of its name", () => {
  it("D, Q, L, I, P open their page, from any page and in either case", () => {
    assert.equal(pageForKey(items, "d", "/loadings/123"), "/dashboard");
    assert.equal(pageForKey(items, "Q", "/dashboard"), "/quotations");
    assert.equal(pageForKey(items, "l", "/quotations/9"), "/loadings");
    assert.equal(pageForKey(items, "i", "/dashboard"), "/inventory");
    assert.equal(pageForKey(items, "p", "/dashboard"), "/sizes");
  });
  it("C takes turns: Customers, Calculator, Company settings, then Customers again", () => {
    assert.equal(pageForKey(items, "c", "/dashboard"), "/customers");
    assert.equal(pageForKey(items, "c", "/customers"), "/calculator");
    assert.equal(pageForKey(items, "c", "/calculator"), "/settings");
    assert.equal(pageForKey(items, "c", "/settings"), "/customers");
  });
  it("a letter no page starts with does nothing", () => {
    assert.equal(pageForKey(items, "x", "/dashboard"), null);
  });
});

describe("Shift + a sheet's first letter opens it (Excel level)", () => {
  const tabs = ["Performa", "ACT INV", "INVOICE", "Packing List", "C.O", "Sheet1", "Sheet2"];
  it("A, I, C open their sheet, in either case", () => {
    assert.equal(sheetForKey(tabs, 5, "A"), 1);
    assert.equal(sheetForKey(tabs, 0, "i"), 2);
    assert.equal(sheetForKey(tabs, 1, "C"), 4);
  });
  it("P takes turns: Performa, Packing List, Performa again; S: Sheet1, Sheet2", () => {
    assert.equal(sheetForKey(tabs, 1, "P"), 0);
    assert.equal(sheetForKey(tabs, 0, "P"), 3);
    assert.equal(sheetForKey(tabs, 3, "P"), 0);
    assert.equal(sheetForKey(tabs, 1, "S"), 5);
    assert.equal(sheetForKey(tabs, 5, "S"), 6);
    assert.equal(sheetForKey(tabs, 6, "S"), 5);
  });
  it("a letter no sheet starts with does nothing", () => {
    assert.equal(sheetForKey(tabs, 0, "x"), null);
    assert.equal(sheetForKey([], -1, "a"), null);
  });
  it("adjacentSheet moves left/right across tabs and wraps at the ends", () => {
    assert.equal(adjacentSheet(6, 5, 1), 0);
    assert.equal(adjacentSheet(6, 0, -1), 5);
    assert.equal(adjacentSheet(6, 2, 1), 3);
    assert.equal(adjacentSheet(6, 2, -1), 1);
    assert.equal(adjacentSheet(0, -1, 1), null);
  });
});
