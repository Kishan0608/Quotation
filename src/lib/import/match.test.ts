import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PickerItem } from "@/lib/inventory/types";
import { boxesToCandidates, type Box } from "./layout";
import { matchCandidates, nominalBore, normalizeName, pipeSize, seamlessOf } from "./match";
import { parseLine } from "./parse-lines";
import { parseTable } from "./tables";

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

describe("a typed list under wall headings (B class / C class / Sch40 / sch40 tee)", () => {
  const stock = [
    item("s15", '11/2"XSCH40', "Standard", 1),
    item("b1", "48X2.5MM", "115MM", 0.2),
    item("b2", "48X3MM", "115MM", 0.24),
    item("b3", "48X4MM", "115MM", 0.3),
    // Not a B / C class elbow: a 45° one, and a schedule pipe written in mm.
    item("e45", "48X5MM 45°", "115MM", 0.2),
    item("mm40", "48.3 X5.08MM 90°", "Standard", 0.4),
    item("s1", '1"XSCH40', "Standard", 0.2),
    item("bend", '6"XSCH40 3D BEND', "Standard", 20),
    item("t6", '6"XSCH40 TEE', "", 9.2),
    item("t64", '6"X4"XSCH40 TEE', "", 7),
    item("t42", '4"X2"XSCH40 TEE', "", 3),
  ];
  const text = ["B class", '1.5" 3000pc', "C class", '1.5" 2000pc', "Sch40", '1" 2000pc', "sch40 3d iss bend", '6" 30pc', "sch40 tee", '6" 100pc', "6x4 50pc", "4x2 50pc"];
  const rows = matchCandidates(text.map(parseLine).filter((c) => c != null), stock);

  it("headings are not lines; every line keeps its quantity", () => {
    assert.deepEqual(rows.map((r) => r.qty), [3000, 2000, 2000, 30, 100, 50, 50]);
  });

  it("B / C class: never the SCH40 item; B takes the thinnest mm wall, C the thickest, the class as the note", () => {
    assert.deepEqual([rows[0].status, rows[0].note, rows[0].matches.map((m) => m.item.id)], ["matched", "B CLASS", ["b1", "b2", "b3"]]);
    assert.deepEqual([rows[1].status, rows[1].note, rows[1].matches.map((m) => m.item.id)], ["matched", "C CLASS", ["b3", "b1", "b2"]]);
  });

  it("Sch40 / sch40 bend / sch40 tee: the schedule and the kind go on each line (6x4 = 6\"X4\")", () => {
    assert.deepEqual(rows.slice(2).map((r) => [r.status, r.matches[0]?.item.id]), [
      ["matched", "s1"],
      ["matched", "bend"],
      ["matched", "t6"],
      ["matched", "t64"],
      ["matched", "t42"],
    ]);
  });
});

describe("a list typed the customer's way: OD x wall without mm, a size in DN under \"Ellbow Seamless S.40\"", () => {
  const stock = [
    item("e76", "76X4MM", "190MM", 0.78),
    item("p219", "219X5.75MM", "560MM", 10.1),
    item("s15", '11/2"XSCH40', "Standard", 0.3),
    item("s4", '4"XSCH40 90°', "Standard", 3.2),
    item("t4", '4"XSCH40 TEE', "", 4.07),
    item("s8", "219XSCH40", "Standard", 18),
    item("s14", '14"XSTD', "Standard", 63),
  ];
  const text = ["76x4 1000", "219x5.75 mm400", "Ellbow Seamless S.40", "40mm 2000", "100mm 1000", "200mm 200", "350mm 10"];
  const rows = matchCandidates(text.map(parseLine).filter((c) => c != null), stock);

  it("76x4 is 76X4MM; the quantity typed against the mm (mm400) is read", () => {
    assert.deepEqual([rows[0].status, rows[0].matches[0]?.item.id, rows[0].qty], ["matched", "e76", 1000]);
    assert.deepEqual([rows[1].matches[0]?.item.id, rows[1].qty], ["p219", 400]);
  });

  it("40 / 100 / 200 mm under S.40 are DN: 11/2\", 4\" and 8\" SCH40 elbows (219XSCH40 is 8\" SCH40)", () => {
    // Under a plain "Ellbow S.40" heading they are those items for sure.
    const plain = matchCandidates(["Ellbow S.40", "40mm 2000", "100mm 1000", "200mm 200"].map(parseLine).filter((c) => c != null), stock);
    assert.deepEqual(plain.map((r) => [r.status, r.matches[0]?.item.id, r.qty]), [
      ["matched", "s15", 2000],
      ["matched", "s4", 1000],
      ["matched", "s8", 200],
    ]);
    // The heading says Seamless and these elbows don't (the user, 2026-12-12): the same items are
    // offered first, but red, with the reason, and SEAMLESS in the line's note.
    assert.deepEqual(rows.slice(2, 5).map((r) => [r.status, r.matches[0]?.item.id, r.qty, r.note]), [
      ["check", "s15", 2000, "SEAMLESS"],
      ["check", "s4", 1000, "SEAMLESS"],
      ["check", "s8", 200, "SEAMLESS"],
    ]);
    assert.match(rows[2].why ?? "", /seamless/i);
  });

  it("350 mm = 14\" SCH40, not in stock: red, never the 14\"XSTD (another wall) taken for it", () => {
    assert.equal(rows[5].status, "check");
  });

  it("DN100 / 100 NB are always 4\"; a bare 100mm only under a heading", () => {
    assert.equal(nominalBore("DN100", false), '4"');
    assert.equal(nominalBore("100 NB elbow", false), '4" elbow');
    assert.equal(nominalBore("100mm", false), null);
    assert.equal(nominalBore("100mm", true), '4"');
    assert.equal(nominalBore("114mm", true), null, "114 is no DN");
    assert.equal(nominalBore("100mm x 4mm", true), null);
  });

  it("an OD with a schedule is that inch size: 219XSCH40 = 8\" SCH40 (8.18 mm), a bare 12XSCH40 is not read", () => {
    const s = pipeSize(normalizeName("219XSCH40"));
    assert.deepEqual([s?.key, s?.wall, s?.family], ['8"', 8.18, "sch"]);
    assert.equal(pipeSize(normalizeName("12XSCH40")), null);
  });
});

describe("a list of seamless pipes, \"Copy of ENQUIRY 12-9(1).xlsx\" (the user, 2026-12-12)", () => {
  // ITEMS | LENGTH | RMB/PCS, every item "…（SMLS）". The inventory has the plain pipes only, so the
  // file's lines took their names and prices.
  const stock = [
    item("p2", '2"XSCH40', "Standard", 0.6),
    item("p2c", '2"XSCH40 CTW', "Standard", 0.6),
    item("p219", "219XSCH40", "Standard", 18),
    item("p12", '12"XSTD', "Standard", 50),
    item("p4n", '4"XSCH80(CTW NOT SEAMLESS )', "Standard", 5),
    item("p4", '4"XSCH80', "Standard", 5),
  ];
  const table = [
    ["ITEMS", "LENGTH", "RMB/PCS"],
    ['2"XSCH40（SMLS）', "标准", "3"],
    ['219XSCH40（SMLS）', "标准", "79"],
    ['12"XSTD（SMLS）', "标准", "213"],
    ['4"XSCH80（SMLS）', "标准", "23.2"],
  ];
  const rows = matchCandidates(parseTable(table), stock);

  it("no seamless line is matched to a plain pipe: red, under the file's own name, with the reason", () => {
    assert.deepEqual(
      rows.map((r) => [r.text, r.status, r.issues.includes("size")]),
      [
        ['2"XSCH40（SMLS）', "check", true],
        ['219XSCH40（SMLS）', "check", true],
        ['12"XSTD（SMLS）', "check", true],
        ['4"XSCH80（SMLS）', "check", true],
      ],
    );
    assert.equal(rows[0].why, 'The file says seamless (SMLS); 2"XSCH40 in the inventory is not marked seamless.');
    // 4"XSCH80 and 4"XSCH80(CTW NOT SEAMLESS ) are both offered, neither taken.
    assert.deepEqual(rows[3].matches.slice(0, 2).map((m) => m.item.id).sort(), ["p4", "p4n"]);
    assert.match(rows[3].why ?? "", /^The file says seamless \(SMLS\); 4"XSCH80/);
  });

  it("once the inventory has the seamless pipe, the line is that item for sure; a plain line stays the plain pipe", () => {
    const withSmls = [...stock, item("s2", '2"XSCH40 SMLS', "Standard", 0.6)];
    const [smls] = matchCandidates(parseTable(table.slice(0, 2)), withSmls);
    assert.deepEqual([smls.status, smls.matches[0]?.item.id, smls.why], ["matched", "s2", undefined]);
    const [plain] = matchCandidates(parseTable([table[0], ['2"XSCH40', "标准", "3"]]), withSmls);
    assert.deepEqual([plain.status, plain.matches[0]?.item.id], ["matched", "p2"]);
  });

  it("seamless in every spelling: SMLS, SEAMLESS, 无缝 / 纯无缝; SEMI-SMLS; NOT SEAMLESS, ERW", () => {
    assert.deepEqual(
      ['2"XSCH40（SMLS）', "8\"XSCH20 SMLS 20#", "3\"XSCH80 1D 180° 纯无缝 20#", "Ellbow Seamless S.40", "WPB SEMI-SMLS", '4"XSCH80(CTW NOT SEAMLESS )', "ERW PIPE", '2"XSCH40'].map(seamlessOf),
      ["SMLS", "SMLS", "SMLS", "SMLS", "SEMI-SMLS", "NOT", "NOT", null],
    );
  });
});
