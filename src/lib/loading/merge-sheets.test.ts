import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readLoadingSheet, type Cell } from "./china-file";
import { mergeLoadingSheets } from "./merge-sheets";
import { buildSheet1 } from "./sheet1";
import type { SideCell } from "./types";

const HEAD = ["ITEMS", "WT IN KGS", "RMB/PCS", "QTY", "TOTAL KG", "AMOUNT", "LENGTH"];
const CHINA_HEAD = ["SUPPLIER", "ITEMS NO.", "ITEMS", "WT IN KGS", "RMB/PCS", "QTY", "TOTAL KG", "AMOUNT", "LENGTH"];
const clientFile = (title: string, box: string, lines: Cell[][]) => readLoadingSheet([[title], [`2026-11-19 ${box} FOR CUSTOMER BALAJI`], HEAD, ...lines]);

describe("mergeLoadingSheets: several loading files dropped together make one loading", () => {
  const a = clientFile("FPP290 BALAJI 5TH SHIPMENT", "MSKU1234567", [
    ["325X5.75MM", 24, 86, 92, 2208, 7912, "840MM"],
    ["219X5.75MM", 16.5, 58.5, 120, 1980, 7020, "标准"],
  ]);
  const b = clientFile("", "TGBU3536857", [["60X4MM", 3.2, 11, 1500, 4800, 16500, "100-150MM"]]);

  it("the containers one after another, each file's lines in its own container", () => {
    const { sheet, skipped } = mergeLoadingSheets([a, b]);
    assert.deepEqual(skipped, []);
    assert.deepEqual(
      sheet.containers.map((c) => c.number),
      ["MSKU1234567", "TGBU3536857"],
    );
    assert.deepEqual(
      sheet.items.map((i) => [i.description, i.container]),
      [
        ["325X5.75MM", 0],
        ["219X5.75MM", 0],
        ["60X4MM", 1],
      ],
    );
  });

  it("the name and number from the first file that has them", () => {
    const { sheet } = mergeLoadingSheets([b, a]);
    assert.equal(sheet.title, "FPP290 BALAJI 5TH SHIPMENT");
    assert.equal(sheet.loadingNo, 290);
    assert.deepEqual(
      sheet.items.map((i) => i.container),
      [0, 1, 1],
    );
  });

  it("the same file twice (under another name) is read once", () => {
    const again = clientFile("FPP290 BALAJI 5TH SHIPMENT", "MSKU1234567", [
      ["325X5.75MM", 24, 86, 92, 2208, 7912, "840MM"],
      ["219X5.75MM", 16.5, 58.5, 120, 1980, 7020, "标准"],
    ]);
    const { sheet, skipped } = mergeLoadingSheets([a, b, again]);
    assert.deepEqual(skipped, [2]);
    assert.equal(sheet.items.length, 3);
  });

  it("a China file and a client file: every line knows which it came from", () => {
    const china = readLoadingSheet([["FPP291 KA"], ["2026-11-20 EGSU2039965 FOR CUSTOMER KA"], CHINA_HEAD, ["FTY-21", "L2", "33X2.5MM", 2, 9.5, 100, 200, 950, "标准"]]);
    const { sheet } = mergeLoadingSheets([china, b]);
    assert.equal(sheet.china, false);
    assert.deepEqual(
      sheet.items.map((i) => [i.description, i.china]),
      [
        ["33X2.5MM", true],
        ["60X4MM", false],
      ],
    );
  });
});

describe("mergeLoadingSheets: each file's own cells around its table (container.side) never land on another file's lines", () => {
  const file = (title: string, box: string, lines: Cell[][]) => readLoadingSheet([[title], [`2026-11-19 ${box} FOR CUSTOMER BALAJI`], HEAD, ...lines]);
  const withSide = (s: ReturnType<typeof file>, client: string, value: number) => {
    const side: SideCell[] = [
      { at: "head", r: -2, c: 7, v: client }, // the client's block beside the title
      { at: "head", r: 0, c: 9, v: "HUAXUN-SITC- SHIPPING LINE" },
      { at: "total", r: 0, c: 7, v: "ACTUAL WEIGHT" },
      { at: "total", r: 6, c: 4, v: "总货值：" }, // under the file's table
      { at: "total", r: 6, c: 5, v: value },
    ];
    return { ...s, containers: s.containers.map((c, i) => (i === 0 ? { ...c, side } : c)) };
  };
  const a = withSide(file("FPP290 BALAJI 5TH SHIPMENT", "MSKU1234567", [["325X5.75MM", 24, 86, 92, 2208, 7912, "840MM"], ["219X5.75MM", 16.5, 58.5, 120, 1980, 7020, "标准"]]), "SKF IRON AND MINING PRIVATE LIMITED", 45646);
  const b = withSide(file("", "TGBU3536857", [["60X4MM", 3.2, 11, 1500, 4800, 16500, "100-150MM"]]), "ANOTHER CLIENT BLOCK", 12000);
  const { sheet } = mergeLoadingSheets([a, b]);
  // Sheet1 (no spare row before a total, 2026-12-19): container 1 heading 6, lines 7-8, totals 9;
  // container 2 date 10, heading 14, line 15, totals 16.
  const { sheet: s1 } = buildSheet1({ containers: sheet.containers, items: sheet.items, loading_date: sheet.date, title: sheet.title });
  const at = (a: string) => s1.cells[a]?.v ?? s1.cells[a]?.f;

  it("the second file's lines keep their own cells (the first file's 总货值 is not on them)", () => {
    assert.deepEqual([at("A15"), at("E15"), at("F15")], ["60X4MM", "=B15*D15", "=C15*D15"]);
  });

  it("the client's block is the first file's only; each container's totals row keeps its ACTUAL WEIGHT", () => {
    assert.equal(at("H4"), "SKF IRON AND MINING PRIVATE LIMITED");
    assert.equal(Object.values(s1.cells).some((c) => c.v === "ANOTHER CLIENT BLOCK"), false);
    assert.deepEqual([at("H9"), at("H16")], ["ACTUAL WEIGHT", "ACTUAL WEIGHT"]);
    assert.deepEqual([at("J6"), at("J14")], ["HUAXUN-SITC- SHIPPING LINE", "HUAXUN-SITC- SHIPPING LINE"]);
  });

  it("every file's 总货值 under the whole table, one after the other", () => {
    assert.deepEqual([at("E22"), at("F22"), at("E24"), at("F24")], ["总货值：", 45646, "总货值：", 12000]);
  });
});
