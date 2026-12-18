import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { adjacentSheet, groupKey, navEntries, navLetter, navStep, pageForKey, sheetForKey } from "./nav-shortcuts";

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

describe("the sidebar's dropdowns: the first letter of what it shows, then the dropdown's pages (2026-12-18)", () => {
  // The sidebar as the user set it up.
  const menu = [
    { href: "/dashboard", label: "Dashboard" },
    { href: "/quotations", label: "Quotations", group: "Sales" },
    { href: "/loadings", label: "Loading", group: "Sales" },
    { href: "/customers", label: "Customers", group: "Masters" },
    { href: "/inventory", label: "Inventory", group: "Masters" },
    { href: "/shipping-companies", label: "Shipping companies", group: "Masters" },
    { href: "/calculator", label: "Calculator" },
    { href: "/settings", label: "Company details", group: "Company settings" },
    { href: "/sizes", label: "Pipe size chart", group: "Company settings" },
  ];
  const closed = navEntries(menu, () => false);
  const salesOpen = navEntries(menu, (g) => g === "Sales");

  it("shows the headings, and a dropdown's pages only while it is open", () => {
    assert.deepEqual(closed.map((e) => e.label), ["Dashboard", "Sales", "Masters", "Calculator", "Company settings"]);
    assert.deepEqual(salesOpen.map((e) => e.label), ["Dashboard", "Sales", "Quotations", "Loading", "Masters", "Calculator", "Company settings"]);
  });

  it("top level: D opens Dashboard, S and M go into their dropdowns, C takes turns (Calculator, Company settings)", () => {
    assert.deepEqual(navLetter(menu, closed, "/dashboard", "d"), { kind: "open", href: "/dashboard", group: undefined });
    assert.deepEqual(navLetter(menu, closed, "/dashboard", "S"), { kind: "enter", group: "Sales" });
    assert.deepEqual(navLetter(menu, closed, "/dashboard", "m"), { kind: "enter", group: "Masters" });
    assert.deepEqual(navLetter(menu, closed, "/dashboard", "c"), { kind: "point", key: "/calculator" });
    assert.deepEqual(navLetter(menu, closed, "/calculator", "c"), { kind: "point", key: groupKey("Company settings") });
  });

  it("inside Sales: Q and L open its pages; a letter it has not goes to the top (C: Calculator)", () => {
    assert.deepEqual(navLetter(menu, salesOpen, "/quotations", "l"), { kind: "open", href: "/loadings", group: "Sales" });
    assert.deepEqual(navLetter(menu, salesOpen, "/loadings", "Q"), { kind: "open", href: "/quotations", group: "Sales" });
    assert.deepEqual(navLetter(menu, salesOpen, "/quotations", "c"), { kind: "point", key: "/calculator" });
  });

  it("inside Masters: C is Customers, S is Shipping companies (not Sales)", () => {
    const masters = navEntries(menu, (g) => g === "Masters");
    assert.deepEqual(navLetter(menu, masters, "/inventory", "c"), { kind: "open", href: "/customers", group: "Masters" });
    assert.deepEqual(navLetter(menu, masters, "/inventory", "s"), { kind: "open", href: "/shipping-companies", group: "Masters" });
  });

  it("a page in a closed dropdown is still reached by its letter (P: Pipe size chart); a letter nothing has does nothing", () => {
    assert.deepEqual(navLetter(menu, closed, "/dashboard", "p"), { kind: "open", href: "/sizes", group: "Company settings" });
    assert.equal(navLetter(menu, closed, "/dashboard", "x"), null);
  });

  it("the arrows go down the lines shown; a page hidden in a closed dropdown counts as its heading", () => {
    assert.equal(navStep(menu, salesOpen, groupKey("Sales"), 1), "/quotations");
    assert.equal(navStep(menu, salesOpen, "/loadings", 1), groupKey("Masters"));
    assert.equal(navStep(menu, closed, "/inventory", 1), "/calculator");
    assert.equal(navStep(menu, closed, "/dashboard", -1), groupKey("Company settings"));
  });
});
