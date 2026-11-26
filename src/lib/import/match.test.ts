import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PickerItem } from "@/lib/inventory/types";
import { boxesToCandidates, type Box } from "./layout";
import { matchCandidates } from "./match";
import { parseTable } from "./parse-lines";

const item = (id: string, description: string, note: string, weight_kg: number): PickerItem => ({ id, description, note, weight_kg, unit_price: 1, stock_qty: 0, actual_weight: null });
// Versions of the same pipe as the live inventory has them (2026-11-25).
const inventory = [
  item("a", "33X2.5MM", "80MM", 0.1),
  item("b1", "165X4.75MM", "440MM", 5.1),
  item("b2", "165X4.75MM", "Standard", 6.2),
  item("b3", "165X4.75MM 做标记", "Standard", 6.2),
  item("c1", "273X5.75MM", "700MM", 16.5),
  item("c2", "273X5.75MM", "Standard", 20.5),
];

/** One PDF text line: words at their x positions. */
const line = (y: number, words: [string, number][]): Box[] => words.map(([text, x]) => ({ text, x0: x, x1: x + text.length * 5, y0: y, y1: y + 10, conf: 100 }));

describe("a quotation PDF without a QTY column (1111111111111111.pdf)", () => {
  // No. | Items | WT IN KGS | RMB/PCS (EXW) | Note / Length
  const page = [
    line(10, [["QUOTATION", 300], ["FOR", 360], ["VIJAYJI", 390]]),
    line(40, [["No.", 80], ["Items", 280], ["WT IN KGS", 520], ["RMB/PCS (EXW)", 610], ["Note / Length", 740]]),
    line(60, [["1", 85], ["33X2.5MM", 270], ["0.100", 540], ["0.65", 640], ["COMMERCIAL", 745]]),
    line(80, [["18", 83], ["165X4.75MM", 265], ["5.100", 540], ["19.30", 638], ["COMMERCIAL", 745]]),
    line(100, [["22", 83], ["273X5.75MM", 265], ["16.500", 538], ["62.00", 638], ["COMMERCIAL", 745]]),
  ];

  it("is read as a table: the item alone, the note in Note / Length, the weight kept", () => {
    const { candidates, table } = boxesToCandidates(page);
    assert.equal(table, true);
    assert.deepEqual(
      candidates.map((c) => [c.name, c.note, c.weight, c.qty]),
      [
        ["33X2.5MM", "COMMERCIAL", 0.1, null],
        ["165X4.75MM", "COMMERCIAL", 5.1, null],
        ["273X5.75MM", "COMMERCIAL", 16.5, null],
      ],
    );
  });

  it("every line is matched; the weight picks the version (440MM, 700MM), not a red 'pick one'", () => {
    const rows = matchCandidates(boxesToCandidates(page).candidates, inventory);
    assert.deepEqual(
      rows.map((r) => [r.status, r.matches[0]?.item.id]),
      [
        ["matched", "a"],
        ["matched", "b1"],
        ["matched", "c1"],
      ],
    );
  });
});

describe("the weight only decides when it points to one version", () => {
  it("two versions with the same weight: the user still picks", () => {
    const rows = matchCandidates(parseTable([["ITEMS", "WT IN KGS", "QTY"], ["165X4.75MM", "6.2", "10"]]), inventory);
    // Two versions weigh 6.2 (Standard and the marked one): still the user's choice.
    assert.equal(rows[0].status, "check");
    assert.ok(rows[0].issues.includes("similar"));
  });

  it("no weight in the file: several versions still ask the user", () => {
    const rows = matchCandidates(parseTable([["ITEMS", "QTY"], ["273X5.75MM", "4"]]), inventory);
    assert.equal(rows[0].status, "check");
  });
});

describe("an item-master purchase order (11.pdf): Sl No | Description | Column1 | QTY | UOM", () => {
  const stock = [
    item("t1", '4"X2"XSCH40 TEE', "", 3),
    item("r1", '4"X3"XSCH40 REDUCER', "ECCENTRIC", 2),
    item("r2", '4"X3"XSCH40 REDUCER', "CONCENTRIC", 2),
    item("r3", '4"XSCH40X2"XSCH80 REDUCER', "CONCENTRIC", 1.5),
    item("e1", '4"XSCH40 45°', "Standard", 2),
    item("e2", '2"XSCH80', "Standard", 0.8),
  ];
  const rows = matchCandidates(
    parseTable([
      ["Sl No", "Description", "Column1", "QTY", "UOM"],
      ["1", 'TEE REDUC BW A234WPB, 4X2" S40', "BW", "24", "EA"],
      ["25", 'REDUCER ECCEN BW A234WPB, 4X3" S40', "BW", "31", "EA"],
      ["40", 'REDUCER CONC BW A234WPB, 4X3" S40', "BW", "45", "EA"],
      ["41", 'REDUCER CONC BW A234WPB, 4X2" S40/80', "BW", "5", "EA"],
      ["67", 'ELBOW 45 BW A234WPB, 4" S40', "BW", "275", "EA"],
      ["59", 'ELBOW 90 BW A234WPB, 2" S80', "BW", "770", "EA"],
      ["48", 'NIPPLE TOE A106B, 3/4" S80/100MM', "BW", "300", "EA"],
    ]),
    stock,
  );

  it("each description is read as the inventory names it; BW A234WPB is the note", () => {
    assert.deepEqual(
      rows.map((r) => [r.status, r.matches[0]?.item.id ?? null, r.qty]),
      [
        ["matched", "t1", 24],
        ["matched", "r1", 31],
        ["matched", "r2", 45],
        ["matched", "r3", 5],
        ["matched", "e1", 275],
        ["matched", "e2", 770],
        ["none", null, 300],
      ],
    );
    assert.equal(rows[0].note, "BW A234WPB");
  });
});

describe("a table that goes on over the next page without its headings", () => {
  const page1 = [
    line(40, [["Sl No", 80], ["Description", 260], ["QTY", 600]]),
    line(60, [["1", 85], ['TEE REDUC BW A234WPB, 4X2" S40', 200], ["24", 605]]),
  ];
  const page2 = [
    line(20, [["SKF", 300], ["IRON", 330], ["AND", 360], ["MINING", 390]]),
    line(60, [["59", 83], ['ELBOW 90 BW A234WPB, 2" S80', 210], ["770", 602]]),
    line(80, [["60", 83], ['ELBOW 90 BW A234WPB, 2" S40', 210], ["550", 602]]),
  ];

  it("reads the next page with the first page's columns, quantities from the QTY column", () => {
    const first = boxesToCandidates(page1);
    const next = boxesToCandidates(page2, first.columns);
    assert.deepEqual(
      next.candidates.map((c) => [c.name, c.qty]),
      [
        ['ELBOW 90 BW A234WPB, 2" S80', 770],
        ['ELBOW 90 BW A234WPB, 2" S40', 550],
      ],
      "the letterhead line is not an item",
    );
  });

  it("without a table before it, a page is read line by line as before", () => {
    assert.equal(boxesToCandidates(page2).table, false);
  });
});
