import type { LoadingContainer, LoadingDoc, LoadingItem } from "./types";
import { evaluate, type CellStyle, type VirtualSheet, type WbCell, type WbSheet } from "./workbook";

/**
 * Sheet1, the item sheet, as in the user's loading files: the title in row 1 (green), then per
 * container its date line (green, 2 rows), a blank band (2 rows), the grey heading row, the items
 * and the totals row; with more containers a row adding them up.
 * The client's details stand in columns H and I. Every cell is tied to the loading (Sheet1Bind),
 * so typing in the sheet changes the loading.
 */

export type ItemField = "description" | "weight_kg" | "price" | "qty" | "total_kg" | "amount" | "length" | "actual_weight";
export type Sheet1Bind =
  | { k: "title" }
  | { k: "date"; ci: number }
  | { k: "item"; key: string; ci: number; f: ItemField }
  | { k: "blank"; ci: number; f: ItemField }
  ;

type Entry = { item: LoadingItem; key: string };
export type Sheet1Block = { container: LoadingContainer; entries: Entry[]; items: LoadingItem[]; dateRow: number; headRow: number; first: number; last: number; totalRow: number };
export type Sheet1Layout = { blocks: Sheet1Block[]; grandRow: number };

const keyOf = (i: LoadingItem, index: number) => (i as LoadingItem & { key?: string }).key ?? String(index);

export function sheet1Layout(doc: Pick<LoadingDoc, "containers" | "items" | "loading_date">): Sheet1Layout {
  const containers = doc.containers.length ? doc.containers : [{ date: doc.loading_date ?? "", number: "", seal: "", label: "", actual_weight: null }];
  const all = doc.items.map((item, index) => ({ item, key: keyOf(item, index) }));
  const blocks: Sheet1Block[] = [];
  let r = 2;
  containers.forEach((container, ci) => {
    const entries = all.filter(({ item }) => Math.min(Math.max(0, item.container), containers.length - 1) === ci);
    const headRow = r + 4;
    const first = headRow + 1;
    const totalRow = first + entries.length + 1;
    blocks.push({ container, entries, items: entries.map((e) => e.item), dateRow: r, headRow, first, last: totalRow - 1, totalRow });
    r = totalRow + 1;
  });
  return { blocks, grandRow: blocks.length > 1 ? r : blocks[0].totalRow };
}

// The styles of the user's Sheet1 (FPP289).
const TNR = "Times New Roman";
const GREEN = "#25FB2A";
const GREY = "#969696";
const YUAN = '"￥"#,##0.00;"￥"\\-#,##0.00';
const KG = "0.00_ ";
const box: CellStyle = { bt: "thin", bb: "thin", bl: "thin", br: "thin" };
const ST = {
  title: { font: TNR, size: 20, b: true, h: "center", v: "middle", fill: GREEN, ...box },
  date: { font: TNR, size: 14, b: true, h: "center", v: "middle", wrap: true, fill: GREEN, ...box },
  band: { font: TNR, size: 12, b: true, h: "center", v: "middle", ...box },
  head: { font: TNR, size: 10, b: true, h: "center", v: "middle", wrap: true, fill: GREY, ...box },
  item: { font: TNR, size: 10, b: true, h: "center", v: "middle", ...box },
  total: { font: TNR, size: 10, b: true, h: "center", v: "middle", ...box },
  wall: { font: TNR, size: 10, b: true, h: "center", v: "middle", ...box },
} satisfies Record<string, CellStyle>;
// ACTUAL THICKNESS after LENGTH (the user, 2026-12-05): the line's own, else the inventory's.
const HEADS = ["ITEMS", "WT IN KGS", "RMB/PCS", "QTY", "TOTAL KG", "AMOUNT", "LENGTH", "ACTUAL THICKNESS"];
const COLS = "ABCDEFGH";
const FIELDS: ItemField[] = ["description", "weight_kg", "price", "qty", "total_kg", "amount", "length", "actual_weight"];

export type Sheet1 = { sheet: WbSheet; binds: Map<string, Sheet1Bind>; layout: Sheet1Layout; names: Record<string, string> };

export function buildSheet1(doc: Pick<LoadingDoc, "containers" | "items" | "loading_date" | "title">): Sheet1 {
  const layout = sheet1Layout(doc);
  const { blocks, grandRow } = layout;
  const cells: Record<string, WbCell> = {};
  const binds = new Map<string, Sheet1Bind>();
  const set = (a: string, cell: WbCell, bind?: Sheet1Bind) => {
    cells[a] = cell;
    if (bind) binds.set(a, bind);
  };
  const v = (x: string | number | null | undefined) => (x == null || x === "" ? {} : { v: x });
  const merges = ["A1:H1"];
  const heights: Record<string, number> = { "1": 38 };

  set("A1", { ...v(doc.title), s: ST.title }, { k: "title" });
  for (const c of COLS.slice(1)) set(`${c}1`, { s: ST.title });
  blocks.forEach((b, ci) => {
    const cont = b.container;
    merges.push(`A${b.dateRow}:H${b.dateRow + 1}`, `A${b.dateRow + 2}:H${b.dateRow + 3}`);
    set(`A${b.dateRow}`, { ...v([cont.date, cont.number, cont.label].filter(Boolean).join(" ")), s: ST.date }, { k: "date", ci });
    set(`A${b.dateRow + 2}`, { s: ST.band });
    HEADS.forEach((h, i) => set(`${COLS[i]}${b.headRow}`, { v: h, s: ST.head }));
    const rows: (Entry | null)[] = [...b.entries, null];
    rows.forEach((e, k) => {
      const r = b.first + k;
      const it = e?.item;
      const bind = (f: ItemField): Sheet1Bind => (e ? { k: "item", key: e.key, ci, f } : { k: "blank", ci, f });
      set(`A${r}`, { ...v(it?.description), s: ST.item }, bind("description"));
      set(`B${r}`, { ...v(it?.weight_kg), s: { ...ST.item, fmt: KG } }, bind("weight_kg"));
      set(`C${r}`, { ...v(it?.price), s: { ...ST.item, fmt: YUAN } }, bind("price"));
      set(`D${r}`, { ...v(it?.qty), s: ST.item }, bind("qty"));
      set(`E${r}`, { ...(it ? (it.total_kg != null ? { v: it.total_kg } : { f: `=B${r}*D${r}` }) : {}), s: { ...ST.item, fmt: KG } }, bind("total_kg"));
      set(`F${r}`, { ...(it ? (it.amount != null ? { v: it.amount } : { f: `=C${r}*D${r}` }) : {}), s: { ...ST.item, fmt: YUAN } }, bind("amount"));
      set(`G${r}`, { ...v(it?.length), s: { ...ST.item, font: "宋体" } }, bind("length"));
      set(`H${r}`, { ...v(it?.actual_weight), s: ST.wall }, bind("actual_weight"));
    });
    const t = b.totalRow;
    for (const c of "ABCGH") set(`${c}${t}`, { s: ST.total });
    set(`D${t}`, { f: `=SUM(D${b.first}:D${b.last})`, s: ST.total });
    set(`E${t}`, { f: `=SUM(E${b.first}:E${b.last})`, s: { ...ST.total, fmt: KG } });
    set(`F${t}`, { f: `=SUM(F${b.first}:F${b.last})`, s: { ...ST.total, fmt: YUAN } });
  });
  if (blocks.length > 1) {
    // As the user's files write it: the last container's total first (=D60+D34).
    const sum = (col: string) => `=${[...blocks].reverse().map((b) => `${col}${b.totalRow}`).join("+")}`;
    const s: CellStyle = { font: TNR, size: 10, b: true, h: "center" };
    set(`D${grandRow}`, { f: sum("D"), s });
    set(`E${grandRow}`, { f: sum("E"), s: { ...s, fmt: KG } });
    set(`F${grandRow}`, { f: sum("F"), s: { ...s, fmt: YUAN } });
  }

  // No client block in columns H / I any more (the user, 2026-12-05): column H is ACTUAL THICKNESS.

  for (let r = 2; r <= grandRow; r++) heights[String(r)] = 15.6;
  const sheet: WbSheet = { name: "Sheet1", widths: [39.8, 11.8, 15.1, 9.4, 15.1, 14.8, 16.4, 24], heights, merges, cells, rows: grandRow + 4, cols: 8 };
  return { sheet, binds, layout, names: { AMOUNT: `F${grandRow}`, QTY: `D${grandRow}`, KG: `E${grandRow}` } };
}

/** Sheet1 as the invoice sheets' formulas see it (Sheet1!F47, Sheet1!@AMOUNT). */
export function sheet1Virtual(doc: Parameters<typeof buildSheet1>[0]): VirtualSheet {
  const { sheet, names } = buildSheet1({ ...doc, title: doc.title ?? "" });
  const value = evaluate({ sheets: [sheet] });
  return { name: "Sheet1", get: (a) => value("Sheet1", a.replace(/\$/g, "").toUpperCase()), names };
}

export { FIELDS as SHEET1_FIELDS };
