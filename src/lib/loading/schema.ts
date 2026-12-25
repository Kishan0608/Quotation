import { z } from "zod";
import { cellFmtSchema } from "../quotation/schema";
import { isoDate } from "../validation";
import { DEFAULT_SERIES, SERIES_RE } from "./code";

const BIG = 1e12;
const num = z.number().min(-BIG).max(BIG).nullable();
const text = (max: number) => z.preprocess((v) => (v == null ? "" : String(v)), z.string().max(max));
const date = z.preprocess((v) => (v === "" || v == null ? null : v), isoDate.nullable());

export const loadingItemSchema = z.object({
  description: text(300),
  weight_kg: num,
  price: num,
  qty: num,
  length: text(100),
  actual_weight: text(100),
  container: z.number().int().min(0).max(49),
  amount: num.optional(),
  total_kg: num.optional(),
  china_price: num.optional(),
  list_price: num.optional(),
  code: text(40).optional(),
  price_from: z.enum(["last", "quotation", "file", "typed", "none", "china", "china_file"]).optional(),
  price_ref: text(60).optional(),
  /** Cell formatting from the sheet (bold, colours ...), by column id. */
  fmt: z
    .record(z.string().regex(/^(x:[a-z0-9]{1,24}|[a-z_]{2,20})$/i), cellFmtSchema)
    .refine((o) => Object.keys(o).length <= 40, "Too many formatted cells in one row")
    .optional(),
});

export const loadingChargeSchema = z.object({
  kind: z.enum(["commission", "freight", "inland", "loading", "tax", "other", "round"]),
  label: text(200),
  mode: z.enum(["pct", "mul", "amount"]).optional(),
  value: num.optional(),
  usd: num.optional(),
  containers: z.number().int().min(0).max(100).nullable().optional(),
  rate: num.optional(),
});

const hex = z.string().regex(/^#[0-9a-f]{6}$/i);
const edge = z.enum(["thin", "double", "medium"]).optional();
const styleSchema = z
  .object({
    font: z.string().max(40).optional(),
    size: z.number().min(4).max(96).optional(),
    b: z.boolean().optional(),
    i: z.boolean().optional(),
    u: z.union([z.boolean(), z.literal("double")]).optional(),
    color: hex.optional(),
    fill: hex.optional(),
    h: z.enum(["left", "center", "right"]).optional(),
    v: z.enum(["top", "middle", "bottom"]).optional(),
    wrap: z.boolean().optional(),
    indent: z.number().int().min(0).max(15).optional(),
    rot: z.union([z.literal(45), z.literal(-45), z.literal(90), z.literal(-90), z.literal("v")]).optional(),
    fmt: z.string().max(80).optional(),
    bt: edge,
    bb: edge,
    bl: edge,
    br: edge,
  })
  .strict();
const cellSchema = z
  .object({
    v: z.union([z.string().max(2000), z.number().min(-BIG).max(BIG), z.null()]).optional(),
    f: z.string().max(2000).regex(/^=/).optional(),
    s: styleSchema.optional(),
  })
  .strict();

/** A cell of the uploaded file's Sheet1 outside the item table, tied to its container's block. */
const sideCellSchema = z
  .object({
    at: z.enum(["head", "total"]),
    r: z.number().int().min(-60).max(500),
    c: z.number().int().min(0).max(59),
    v: z.union([z.string().max(2000), z.number().min(-BIG).max(BIG), z.null()]).optional(),
    f: z.string().max(2000).regex(/^=/).optional(),
    s: styleSchema.optional(),
    rs: z.number().int().min(1).max(60).optional(),
    cs: z.number().int().min(1).max(60).optional(),
  })
  .strict();

export const loadingContainerSchema = z.object({
  date: z.preprocess((v) => (v == null ? "" : v), z.union([z.literal(""), isoDate])),
  number: text(40),
  seal: text(40),
  label: text(80),
  actual_weight: num,
  side: z.array(sideCellSchema).max(400).optional(),
  side_widths: z.array(z.number().min(0).max(255)).max(60).optional(),
  col_widths: z.record(z.string().regex(/^[1-5]?\d$/), z.number().min(0).max(255)).optional(),
});

/** The invoice sheets typed on the screen (Performa, ACT INV, INVOICE, Packing List, C.O). */
export const workbookSchema = z.object({
  sheets: z
    .array(
      z.object({
        name: z.string().min(1).max(31),
        widths: z.array(z.number().min(0).max(255)).max(60),
        heights: z.record(z.string().regex(/^\d{1,4}$/), z.number().min(0).max(409)).optional(),
        merges: z.array(z.string().regex(/^[A-Z]{1,3}\d{1,4}:[A-Z]{1,3}\d{1,4}$/)).max(300),
        cells: z.record(z.string().regex(/^[A-Z]{1,3}\d{1,4}$/), cellSchema).refine((o) => Object.keys(o).length <= 5000, "Too many cells on one sheet"),
        rows: z.number().int().min(1).max(500),
        cols: z.number().int().min(1).max(60),
      }),
    )
    .min(1)
    .max(20, "At most 20 sheets"),
  /** The INVOICE's typed price increase, % (null = the average of the others). */
  increasePct: z.number().min(-100).max(1000).nullable().optional(),
  /** A line's own % (its Diff % typed on the screen), by line key. */
  linePct: z
    .record(z.string().min(1).max(300), z.number().min(-100).max(1000))
    .refine((o) => Object.keys(o).length <= 2000, "Too many line %")
    .optional(),
});

export const loadingSchema = z.object({
  loading_no: z.number({ error: "Enter the loading no." }).int("Enter a whole number").min(1).max(999_999),
  series: z.preprocess((v) => (v == null || v === "" ? DEFAULT_SERIES : String(v).trim().toUpperCase()), z.string().regex(SERIES_RE, "A series is a letter, then letters, digits or -, up to 20 (FPP)")),
  title: text(200),
  party: text(120),
  loading_date: date,
  customer_name: text(200),
  client_info: text(2000),
  client_info_2: text(2000),
  shipping_line: text(200),
  container_type: text(200),
  consignee: text(1000),
  invoice_no: text(100),
  invoice_date: date,
  bl_no: text(200),
  payment_term: text(200),
  terms: text(200),
  shipped_per: text(300),
  notify: text(500),
  description: text(200),
  currency: z.enum(["RMB", "USD"]),
  usd_rate: z.number().positive().max(1e6).nullable(),
  usd_amount: num,
  items_total_override: num,
  quotation_id: z.uuid().nullable(),
  items: z.array(loadingItemSchema).max(1000, "At most 1000 lines"),
  containers: z.array(loadingContainerSchema).max(50),
  charges: z.array(loadingChargeSchema).max(40),
  sheets: workbookSchema.nullable().optional(),
});

export type LoadingInput = z.infer<typeof loadingSchema>;

/** An old loading file read by the one-time import (as built from the user's client loading files). */
export const oldLoadingSchema = loadingSchema.extend({
  source_file: text(300),
  quotation_id: z.uuid().nullable().default(null),
});
