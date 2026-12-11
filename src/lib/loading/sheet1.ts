import { englishNote, englishText } from "./english";
import type { LoadingContainer, LoadingDoc, LoadingItem } from "./types";
import { addr, evaluate, type CellStyle, type VirtualSheet, type WbCell, type WbSheet } from "./workbook";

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
const BLUE = "#0000FF";
const YUAN = '"￥"#,##0.00;"￥"\\-#,##0.00';
const KG = "0.00_ ";
const box: CellStyle = { bt: "thin", bb: "thin", bl: "thin", br: "thin" };
const ST = {
  title: { font: TNR, size: 20, b: true, h: "center", v: "middle", fill: GREEN, ...box },
  date: { font: TNR, size: 14, b: true, h: "center", v: "middle", wrap: true, fill: GREEN, ...box },
  band: { font: TNR, size: 12, b: true, h: "center", v: "middle", ...box },
  head: { font: TNR, size: 10, b: true, h: "center", v: "middle", wrap: true, fill: GREY, ...box },
  // The lines and their totals in blue, as on the user's files (80 of the 84 client .xlsx: #0000FF on
  // ITEMS..LENGTH and the totals; the headings and ACTUAL THICKNESS black) (the user, 2026-12-08).
  item: { font: TNR, size: 10, b: true, h: "center", v: "middle", color: BLUE, ...box },
  total: { font: TNR, size: 10, b: true, h: "center", v: "middle", color: BLUE, ...box },
  wall: { font: TNR, size: 10, b: true, h: "center", v: "middle", ...box },
} satisfies Record<string, CellStyle>;
// ACTUAL THICKNESS after LENGTH (the user, 2026-12-05): the line's own, else the inventory's.
const HEADS = ["ITEMS", "WT IN KGS", "RMB/PCS", "QTY", "TOTAL KG", "AMOUNT", "LENGTH", "ACTUAL THICKNESS"];
const COLS = "ABCDEFGH";
const FIELDS: ItemField[] = ["description", "weight_kg", "price", "qty", "total_kg", "amount", "length", "actual_weight"];

export type Sheet1 = { sheet: WbSheet; binds: Map<string, Sheet1Bind>; layout: Sheet1Layout; names: Record<string, string> };

/** The file's details on the right of Sheet1 (client, shipping line, B/L, container type): shown as the uploaded file has them. */
type SideDetails = Partial<Pick<LoadingDoc, "client_info" | "client_info_2" | "shipping_line" | "bl_no" | "container_type">>;
const SIDE = {
  client: { font: TNR, size: 12, v: "middle", color: "#000000" },
  ship: { font: TNR, size: 12, b: true, h: "center", v: "middle" },
  awLabel: { font: TNR, size: 12, b: true, h: "center", v: "middle" },
  aw: { font: TNR, size: 11, b: true, h: "center", v: "middle" },
  awRed: { font: TNR, size: 11, b: true, h: "center", v: "middle", color: "#FF0000" },
  tons: { font: TNR, size: 12, h: "center", v: "middle" },
} satisfies Record<string, CellStyle>;
const linesOf = (s: string | undefined) => (s ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

export function buildSheet1(doc: Pick<LoadingDoc, "containers" | "items" | "loading_date" | "title"> & SideDetails): Sheet1 {
  const layout = sheet1Layout(doc);
  const { blocks, grandRow } = layout;
  const cells: Record<string, WbCell> = {};
  const binds = new Map<string, Sheet1Bind>();
  const set = (a: string, cell: WbCell, bind?: Sheet1Bind) => {
    cells[a] = cell;
    if (bind) binds.set(a, bind);
  };
  const v = (x: string | number | null | undefined) => (x == null || x === "" ? {} : { v: x });
  // An uploaded file's own details (the user, 2026-12-07: "when I upload a file ... this all comes
  // as it is"), laid out as the user's Sheet1 (FPP289): the title and bands over A:G, the client in
  // H / I, the shipping line under it, ACTUAL WEIGHT on each total row. A loading without them keeps
  // the plain sheet (the client block is not copied from the last loading: the user, 2026-12-05).
  const client1 = linesOf(doc.client_info);
  const client2 = linesOf(doc.client_info_2);
  // A file uploaded since 2026-12-07 brings its own cells (every text at the side and under the
  // table, where the file has it); older loadings have only the fields, laid out as FPP289.
  const own = blocks.some((b) => b.container.side?.length);
  const side = own || client1.length > 0 || client2.length > 0 || Boolean(doc.shipping_line?.trim());
  const end = side ? "G" : "H";
  const merges = [`A1:${end}1`];
  const heights: Record<string, number> = { "1": 38 };

  set("A1", { ...v(doc.title), s: ST.title }, { k: "title" });
  for (const c of COLS.slice(1, side ? 7 : 8)) set(`${c}1`, { s: ST.title });
  blocks.forEach((b, ci) => {
    const cont = b.container;
    merges.push(`A${b.dateRow}:${end}${b.dateRow + 1}`, `A${b.dateRow + 2}:${end}${b.dateRow + 3}`);
    set(`A${b.dateRow}`, { ...v([cont.date, cont.number, cont.label].filter(Boolean).join(" ")), s: ST.date }, { k: "date", ci });
    set(`A${b.dateRow + 2}`, { s: ST.band });
    HEADS.forEach((h, i) => set(`${COLS[i]}${b.headRow}`, { v: h, s: ST.head }));
    const rows: (Entry | null)[] = [...b.entries, null];
    rows.forEach((e, k) => {
      const r = b.first + k;
      const it = e?.item;
      const bind = (f: ItemField): Sheet1Bind => (e ? { k: "item", key: e.key, ci, f } : { k: "blank", ci, f });
      // Shown in English (the China side's Chinese remarks and 标准 are not for the client).
      set(`A${r}`, { ...v(it ? englishText(it.description) : null), s: ST.item }, bind("description"));
      set(`B${r}`, { ...v(it?.weight_kg), s: { ...ST.item, fmt: KG } }, bind("weight_kg"));
      set(`C${r}`, { ...v(it?.price), s: { ...ST.item, fmt: YUAN } }, bind("price"));
      set(`D${r}`, { ...v(it?.qty), s: ST.item }, bind("qty"));
      set(`E${r}`, { ...(it ? (it.total_kg != null ? { v: it.total_kg } : { f: `=B${r}*D${r}` }) : {}), s: { ...ST.item, fmt: KG } }, bind("total_kg"));
      set(`F${r}`, { ...(it ? (it.amount != null ? { v: it.amount } : { f: `=C${r}*D${r}` }) : {}), s: { ...ST.item, fmt: YUAN } }, bind("amount"));
      set(`G${r}`, { ...v(it ? englishNote(it.length) : null), s: { ...ST.item, font: "宋体" } }, bind("length"));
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

  let lastRow = grandRow;
  let lastCol = side ? 11 : 7;
  if (own) {
    for (const b of blocks) {
      for (const x of b.container.side ?? []) {
        const base = x.at === "total" ? b.totalRow : b.headRow;
        const r = base + x.r;
        if (r < 1 || r > 500) continue;
        const a = addr(x.c, r);
        const f = x.f?.replace(/\{\{(-?\d+):(\d+)\}\}/g, (_, dr: string, c: string) => addr(Number(c), base + Number(dr)));
        set(a, { ...(f ? { f } : v(x.v)), ...(x.s ? { s: x.s } : {}) });
        binds.delete(a);
        if ((x.rs ?? 1) > 1 || (x.cs ?? 1) > 1) merges.push(`${a}:${addr(x.c + (x.cs ?? 1) - 1, r + (x.rs ?? 1) - 1)}`);
        lastRow = Math.max(lastRow, r + (x.rs ?? 1) - 1);
        lastCol = Math.max(lastCol, x.c + (x.cs ?? 1) - 1);
      }
    }
  } else if (side) {
    // Rows 1..6 next to the title and the first heading: the client's lines, two columns.
    const head = blocks[0].headRow;
    client1.slice(0, head).forEach((t, i) => set(`H${i + 1}`, { v: t, s: SIDE.client }));
    client2.slice(0, head).forEach((t, i) => set(`I${i + 1}`, { v: t, s: SIDE.client }));
    const ship = [doc.shipping_line?.trim() ?? "", doc.bl_no?.trim() ? `B/L NUMBER： ${doc.bl_no.trim()}` : "", doc.container_type?.trim() ? `CONTAINER TYPE： ${doc.container_type.trim()}` : ""];
    ship.forEach((t, i) => t && set(`I${head + 1 + i}`, { v: t, s: SIDE.ship }));
    // Each container's weight on the B/L, on its total row: ACTUAL WEIGHT | 28.3 | =I | TONS | ON B/L.
    for (const b of blocks) {
      const w = b.container.actual_weight;
      if (w == null) continue;
      const t = b.totalRow;
      set(`H${t}`, { v: "ACTUAL WEIGHT", s: SIDE.awLabel });
      set(`I${t}`, { v: w, s: SIDE.aw });
      set(`J${t}`, { f: `=I${t}`, s: SIDE.awRed });
      set(`K${t}`, { v: "TONS", s: SIDE.tons });
      set(`L${t}`, { v: "ON B/L", s: SIDE.tons });
    }
  }

  for (let r = 2; r <= grandRow; r++) heights[String(r)] = 15.6;
  // The user's widths (FPP289); with the file's details the wide H / I / J / K / L columns as there,
  // or the uploaded file's own widths right of LENGTH.
  const widths = side ? [39.8, 11.8, 15.1, 9.4, 15.1, 14.8, 16.4, 54, 61, 36.25, 14.4, 12.25] : [39.8, 11.8, 15.1, 9.4, 15.1, 14.8, 16.4, 24];
  const fileWidths = own ? (doc.containers.find((c) => c.side_widths?.length)?.side_widths ?? []) : [];
  fileWidths.forEach((w, i) => (widths[7 + i] = w));
  while (widths.length <= lastCol) widths.push(9.1);
  const sheet: WbSheet = { name: "Sheet1", widths, heights, merges, cells, rows: Math.max(grandRow + 4, lastRow + 2), cols: widths.length };
  return { sheet, binds, layout, names: { AMOUNT: `F${grandRow}`, QTY: `D${grandRow}`, KG: `E${grandRow}` } };
}

/** Sheet1 as the invoice sheets' formulas see it (Sheet1!F47, Sheet1!@AMOUNT). */
export function sheet1Virtual(doc: Parameters<typeof buildSheet1>[0]): VirtualSheet {
  const { sheet, names } = buildSheet1({ ...doc, title: doc.title ?? "" });
  const value = evaluate({ sheets: [sheet] });
  return { name: "Sheet1", get: (a) => value("Sheet1", a.replace(/\$/g, "").toUpperCase()), names };
}

export { FIELDS as SHEET1_FIELDS };
