import type { CellValue, Workbook, Worksheet } from "exceljs";
import { parseNumber } from "../format";
import {
  itemColsAround,
  joinCells,
  withKindFromNote,
} from "../import/item-cells";
import type { ColumnChoice } from "../import/sheet-columns";
import { cleanActualWeight, cleanNote, cleanSupplierText } from "./clean-text";
import {
  inventoryItemSchema,
  MAX_IMPORT_ROWS,
  type InventoryInput,
} from "./schema";

/** `sheet` is set when the rows come from several sheets of one file. */
export type ImportRow = { row: number; data: InventoryInput; sheet?: string };
export type ImportIssue = { row: number; message: string };
export type ImportResult = {
  sheetName: string;
  /** Every sheet read (a workbook can hold items on many sheets). */
  sheets: string[];
  rows: ImportRow[];
  issues: ImportIssue[];
  truncated: boolean;
  /** The columns read (null when no item column was found). */
  columns: InventoryColumns | null;
};

/** The fields an inventory sheet's columns can hold. */
export type InventoryField =
  | "description"
  | "weight_kg"
  | "unit_price"
  | "stock_qty"
  | "actual_weight"
  | "note";
const INVENTORY_FIELDS: { field: InventoryField; label: string }[] = [
  { field: "description", label: "Items" },
  { field: "weight_kg", label: "WT in kgs" },
  { field: "unit_price", label: "RMB/PCS" },
  { field: "stock_qty", label: "QTY" },
  { field: "actual_weight", label: "Actual thickness" },
  { field: "note", label: "Note / Length" },
];
/**
 * `actualUnlabeled`: the actual-weight column has no heading (found next to TOTAL), so only
 * values that look like one ("5.5-5.6MM") are read from it.
 */
export type InventoryColumns = ColumnChoice<InventoryField> & {
  actualUnlabeled?: boolean;
};

type Field =
  | "item_no"
  | "description"
  | "weight_kg"
  | "unit_price"
  | "stock_qty"
  | "loading"
  | "actual_weight"
  | "note"
  | "total";

// Header text -> field. Order matters: first match wins for each column.
const HEADER_RULES: [Field, RegExp][] = [
  // Item numbers are not imported; the column is only recognised so it isn't read as anything else.
  ["item_no", /^(items?\s*no\.?|item\s*code|code|sku|part\s*no\.?)$/i],
  // "Particulars" is how Indian price lists title it (2026-6-4 GROUP WISE ITEM.xlsx).
  [
    "description",
    /^(items?|description|item\s*name|item\s*description|particulars?|product|size|specification)$/i,
  ],
  [
    "weight_kg",
    /^(wt|weight)(\s*(in)?\s*kgs?)?(\s*\/\s*pcs?)?$|^unit\s*w(eigh)?t/i,
  ],
  // "QTY /PCS" is a quantity, not a price per piece. MIN PRICE: a price list's lowest supplier price
  // (PLATE_FLANGE_Q235_PRICE_LIST.xlsx, 2026-12-08: MIN PRICE, then each supplier's own column).
  [
    "unit_price",
    /^(rm[bp]|cny|price|rate|unit\s*price|(min(imum)?|best|final|net|lowest)\s*(price|rate))(\s*\/\s*pcs?)?$|^(?!qty|quantity).*\/\s*pcs$/i,
  ],
  ["stock_qty", /^(qty|quantity|stock|pcs|nos)(\s*\/\s*pcs)?$/i],
  // Loading charges are not imported; the column only helps find the unlabeled actual weight.
  ["loading", /^loading\s*charges?\W*$/i],
  // "Actual Thickness" since the user renamed the column (2026-12-05); "Actual Weight" on older files.
  ["actual_weight", /^actual\s*(w(eigh)?t|thickness|thk)\W*$/i],
  // NOTE and LENGTH are the same column (标准, 1280MM, CONCENTRIC…); sheets use either header.
  [
    "note",
    /^(note|notes|remark|remarks|length|note\s*\/\s*length|length\s*\/\s*note)$/i,
  ],
  // Also only used to find the unlabeled actual-weight column (see below).
  ["total", /^total$/i],
];

export function cellToValue(value: CellValue): string | number | null {
  if (value == null) return null;
  if (typeof value === "number" || typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("result" in value) {
      const r = (value as { result?: unknown }).result;
      return typeof r === "number" || typeof r === "string" ? r : null;
    }
    if ("richText" in value) return value.richText.map((t) => t.text).join("");
    if ("text" in value) return String((value as { text: unknown }).text);
    if ("error" in value) return null;
  }
  return null;
}

function text(value: CellValue) {
  const v = cellToValue(value);
  return v == null ? "" : String(v).trim();
}

function findHeader(ws: Worksheet) {
  const maxScan = Math.min(ws.rowCount, 15);
  for (let r = 1; r <= maxScan; r++) {
    const row = ws.getRow(r);
    const map = new Map<Field, number>();
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      const header = text(cell.value).replace(/\s+/g, " ");
      for (const [field, re] of HEADER_RULES) {
        if (!map.has(field) && re.test(header)) {
          map.set(field, col);
          break;
        }
      }
    });
    if (map.has("description")) return { headerRow: r, columns: map };
  }
  return null;
}

/** The sheets a person sees (hidden ones are left out, as Excel hides them too) that hold something. */
export const visibleSheets = (workbook: Workbook) =>
  workbook.worksheets.filter(
    (ws) =>
      ws.state !== "hidden" && ws.state !== "veryHidden" && ws.rowCount > 0,
  );

/**
 * The columns of every visible worksheet with an "ITEMS" / "Description" / "Particulars" header
 * (like the supplier loading plan): ITEMS, WT IN KGS, RMB/PCS, QTY, Actual Weight, NOTE (or
 * LENGTH). Each sheet has its own header, so the sheets of one file may differ. Most sheets write
 * the actual weight without a header in the column after TOTAL (two columns after LOADING
 * CHARGES when TOTAL has no header either). Item numbers and loading charges are not read.
 */
export function detectInventoryColumns(workbook: Workbook): InventoryColumns[] {
  return visibleSheets(workbook).flatMap((ws): InventoryColumns[] => {
    const header = findHeader(ws);
    if (!header) return [];
    const unlabeledActual = header.columns.has("actual_weight")
      ? undefined
      : header.columns.has("total")
        ? header.columns.get("total")! + 1
        : header.columns.has("loading")
          ? header.columns.get("loading")! + 2
          : undefined;
    const columns: Partial<Record<InventoryField, number>> = {};
    for (const { field } of INVENTORY_FIELDS) {
      const c =
        field === "actual_weight"
          ? (header.columns.get("actual_weight") ?? unlabeledActual)
          : header.columns.get(field);
      if (c != null) columns[field] = c;
    }
    return [
      {
        sheet: ws.name,
        headerRow: header.headerRow,
        columns,
        actualUnlabeled: unlabeledActual != null,
      },
    ];
  });
}

const DESCRIPTION_HEAD = HEADER_RULES.find(([f]) => f === "description")![1];

/**
 * The item's columns (1 = A): the chosen one, back to the first cell of a merged heading over it
 * and on over the cells after it under that heading, an empty one inside the table, or another
 * item heading (SIZE | SPECIFICATION). Columns chosen for other fields are never taken.
 */
function descriptionCols(ws: Worksheet, chosen: InventoryColumns): number[] {
  const col = chosen.columns.description!;
  const header = ws.getRow(chosen.headerRow);
  const heads = Array.from({ length: Math.max(ws.columnCount, col) }, (_, i) =>
    text(header.getCell(i + 1).value),
  );
  const last = heads.reduce((m, h, i) => (h ? i : m), col - 1);
  const others = new Set(
    Object.entries(chosen.columns).flatMap(([f, c]) =>
      f !== "description" && c ? [c - 1] : [],
    ),
  );
  const cols = itemColsAround(heads, col - 1, last, DESCRIPTION_HEAD);
  // Stop at a column another field took (the AI or the user may have picked it).
  const end = cols.findIndex((c) => others.has(c));
  return (end < 0 ? cols : cols.slice(0, end)).map((c) => c + 1);
}

/**
 * Turns every row of the chosen columns (default: what the headers say) into a validated
 * inventory item, sheet after sheet.
 */
export function parseInventoryWorkbook(
  workbook: Workbook,
  choices?: InventoryColumns[] | null,
): ImportResult {
  const sheets = (choices ?? detectInventoryColumns(workbook)).filter(
    (c) => c.columns.description != null && workbook.getWorksheet(c.sheet),
  );
  if (!sheets.length)
    return {
      sheetName: "",
      sheets: [],
      rows: [],
      issues: [
        {
          row: 0,
          message:
            "No sheet with an ITEMS / Description / Particulars header was found.",
        },
      ],
      truncated: false,
      columns: null,
    };
  const many = sheets.length > 1;
  const rows: ImportRow[] = [];
  const issues: ImportIssue[] = [];
  let truncated = false;
  for (const chosen of sheets) {
    const ws = workbook.getWorksheet(chosen.sheet)!;
    const actualIsUnlabeled = Boolean(chosen.actualUnlabeled);
    const itemCols = descriptionCols(ws, chosen);
    // A price column per reducer kind (ITEMS | CONCENTRIC | ECCENTRIC, the user's reducer enquiry,
    // 2026-12-19): each row is one item per kind, the kind its note, as the inventory keeps them.
    const kindCols: { col: number; kind: string }[] = [];
    ws.getRow(chosen.headerRow).eachCell(
      { includeEmpty: false },
      (cell, col) => {
        const h = text(cell.value)
          .toUpperCase()
          .replace(/[^A-Z]/g, "");
        const kind = /^(CONCENTRIC|CON|CONC)$/.test(h)
          ? "CONCENTRIC"
          : /^(ECCENTRIC|ECC)$/.test(h)
            ? "ECCENTRIC"
            : null;
        if (kind && !itemCols.includes(col)) kindCols.push({ col, kind });
      },
    );

    for (let r = chosen.headerRow + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const get = (f: InventoryField) => {
        const c = chosen.columns[f];
        return c ? cellToValue(row.getCell(c).value) : null;
      };

      // The item over its cells: SIZE merged over 2" | Flange 150# is "2" Flange 150#".
      const rawDescription = joinCells(
        itemCols.map((c) => text(row.getCell(c).value)),
      );
      if (rawDescription === "") continue; // blank / totals row
      if (rows.length >= MAX_IMPORT_ROWS) {
        truncated = true;
        break;
      }

      const weight = parseNumber(get("weight_kg"));
      const qty = parseNumber(get("stock_qty"));
      const variants: { price: number | null; kind?: string }[] =
        kindCols.length
          ? kindCols
              .map((k) => ({
                price: parseNumber(cellToValue(row.getCell(k.col).value)),
                kind: k.kind,
              }))
              .filter((v) => v.price != null)
          : [{ price: parseNumber(get("unit_price")) }];
      // Sheets with several containers repeat the title and header rows between
      // them; those rows have no numbers at all.
      if (
        weight == null &&
        qty == null &&
        !variants.some((v) => v.price != null)
      )
        continue;
      for (const variant of variants) {
        const price = variant.price;

        // "2"" with NOTE "Q235 (Flange 150#)": the kind goes to the item.
        const named = withKindFromNote(
          rawDescription,
          text(
            chosen.columns.note ? row.getCell(chosen.columns.note).value : null,
          ),
        );
        const description = cleanSupplierText(named.item);
        const rawNote = chosen.columns.note ? named.note || null : null;
        let rawActual = get("actual_weight");
        if (actualIsUnlabeled && !/\d.*MM/i.test(String(rawActual ?? "")))
          rawActual = null;

        const candidate = {
          description,
          weight_kg: weight,
          unit_price: price,
          stock_qty: qty ?? 0,
          actual_weight: cleanActualWeight(
            rawActual == null ? null : String(rawActual),
          ),
          note:
            variant.kind ?? cleanNote(rawNote == null ? null : String(rawNote)),
        };

        const result = inventoryItemSchema.safeParse(candidate);
        const message = () =>
          result
            .error!.issues.map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; ");
        if (result.success)
          rows.push({
            row: r,
            data: result.data,
            ...(many ? { sheet: ws.name } : {}),
          });
        else
          issues.push({
            row: r,
            message: many ? `${ws.name}: ${message()}` : message(),
          });
      }
    }
    if (truncated) break;
  }
  return {
    sheetName: sheets.map((c) => c.sheet).join(", "),
    sheets: sheets.map((c) => c.sheet),
    rows,
    issues,
    truncated,
    columns: sheets[0],
  };
}
