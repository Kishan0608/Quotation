/**
 * A loading (one shipment to one client): the item sheet (Sheet1 of the loading Excel) plus the
 * basic details and the charge lines of the party invoice (ACT INV). Stored on one row of
 * public.loadings; items / containers / charges are JSON arrays on it.
 */

/** Where an item's client price came from (shown on the screen, not printed). */
/** china_file: the uploaded China file's own price, for an item this client never had that no quotation has (the user, 2026-12-08). */
export type PriceFrom = "last" | "china" | "quotation" | "file" | "typed" | "none" | "china_file";

export type LoadingItem = {
  description: string;
  weight_kg: number | null;
  /** The client's price, RMB per piece. */
  price: number | null;
  qty: number | null;
  /** LENGTH column: COMMERCIAL (mm wall), ISS (schedule), CAP, TEE, CONCENTRIC / ECCENTRIC ... */
  length: string;
  /** Measured wall, e.g. "5.2-5.5MM" (next to the table on the item sheet). */
  actual_weight: string;
  /** Index into the loading's containers. */
  container: number;
  /** Amount / total kg typed over the calculation (old files: pipes sold per ton). */
  amount?: number | null;
  total_kg?: number | null;
  /**
   * The price the uploaded file gave (the LIST price, 2026-12-18): Sheet1's RMB/PCS shows the final
   * price worked out from it (invoice-lines.ts withFinalPrices); this keeps the list to work from.
   */
  list_price?: number | null;
  /** The supplier's price from the China loading file (not printed for the client). */
  china_price?: number | null;
  /** The China sheet's item no. (K2, H5 ...), kept to match the China file again. */
  code?: string;
  price_from?: PriceFrom;
  /** The loading / quotation the price came from: "FPP257", "QT-2026-0012". */
  price_ref?: string;
  /** Cell formatting typed on the sheet (bold, colours ...), by column id. */
  fmt?: Record<string, import("../quotation/types").CellFmt>;
};

export type LoadingContainer = {
  /** Loading date of this container, YYYY-MM-DD. */
  date: string;
  /** Container no., e.g. EGSU2039965. */
  number: string;
  seal: string;
  /** The client mark after the container no. on the item sheet: "CA(TAPAN)". */
  label: string;
  /** "ACTUAL WEIGHT x TONS ON B/L". */
  actual_weight: number | null;
  /**
   * The uploaded file's own cells around this container's block on Sheet1, outside the item table
   * (the client's lines, the shipping line, ACTUAL WEIGHT, "总货值： $45,646" under the table ...),
   * drawn where the file has them (the user, 2026-12-07: "all text comes, nothing left").
   */
  side?: SideCell[];
  /** The file's widths of the columns right of LENGTH (H, I, J ...), kept on the first container. */
  side_widths?: number[];
  /** Sheet1's columns the user made wider or narrower (column 0 = A -> Excel width), kept on the first container. */
  col_widths?: Record<string, number>;
};

/**
 * A cell of the uploaded file's Sheet1 outside the item table. Its row goes with its container's
 * block, so it stays in place when lines are added or removed: `at` "head" = the block's heading row
 * + r (negative: the rows above it), "total" = the block's totals row + r (the last block's rows
 * under the table too).
 */
export type SideCell = {
  at: "head" | "total";
  r: number;
  /** Column on Sheet1 (0 = A). */
  c: number;
  v?: string | number | null;
  /** A formula; its references are written {{r:c}}, a row from the same anchor and a column. */
  f?: string;
  s?: import("./workbook").CellStyle;
  /** Merged over this many rows / columns (from this cell). */
  rs?: number;
  cs?: number;
};

export type ChargeKind = "commission" | "freight" | "inland" | "loading" | "tax" | "other" | "round";
/** pct: value % of the items amount; mul: items amount × value; amount: a fixed amount. */
export type ChargeMode = "pct" | "mul" | "amount";

/**
 * One line under the items amount on ACT INV. Commission and tax are % or × of the items amount
 * (or a fixed amount); freight = USD per container × containers × USD→RMB rate; the rest are
 * amounts.
 */
export type LoadingCharge = {
  kind: ChargeKind;
  /** Printed text; empty = the standard text for its kind ("ADD: CMSN 2%", "TAX 13%" ...). */
  label: string;
  mode?: ChargeMode;
  value?: number | null;
  usd?: number | null;
  containers?: number | null;
  rate?: number | null;
};

export type LoadingCurrency = "RMB" | "USD";

/** The basic details: typed once, every sheet of the Excel takes them from ACT INV. */
export type LoadingHeader = {
  loading_no: number;
  /** The numbering series, "FPP" (the user keeps others too): the loading is called FPP300. */
  series: string;
  title: string;
  /** The user's name for the client ("B18", "NIKHIL (DEEPAK)"): prices and details come from its last loading. */
  party: string;
  loading_date: string | null;
  customer_name: string;
  client_info: string;
  client_info_2: string;
  shipping_line: string;
  container_type: string;
  consignee: string;
  invoice_no: string;
  invoice_date: string | null;
  bl_no: string;
  payment_term: string;
  terms: string;
  shipped_per: string;
  notify: string;
  description: string;
  currency: LoadingCurrency;
  usd_rate: number | null;
  usd_amount: number | null;
  items_total_override: number | null;
  quotation_id: string | null;
};

export type LoadingDoc = LoadingHeader & {
  items: LoadingItem[];
  containers: LoadingContainer[];
  charges: LoadingCharge[];
  /** The invoice sheets as typed on the screen (null = made from the fields above when opened). */
  sheets?: import("./workbook").Workbook | null;
};

export const CHARGE_KINDS: { kind: ChargeKind; title: string }[] = [
  { kind: "commission", title: "Commission" },
  { kind: "freight", title: "Freight" },
  { kind: "inland", title: "Inland charges" },
  { kind: "loading", title: "Loading charges & CO" },
  { kind: "tax", title: "Tax" },
  { kind: "other", title: "Other charge" },
  { kind: "round", title: "Round off" },
];

/** Ocean freight per container, USD (the user's figure). */
export const DEFAULT_FREIGHT_USD = 3300;
export const DEFAULT_DESCRIPTION = "M.S ELBOW & FITTINGS";
