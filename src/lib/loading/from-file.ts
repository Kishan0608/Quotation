import type { CustomerPick } from "../customers/schema";
import { invoiceNoFor } from "./calc";
import { applyConsigneeToSheets, clientInDetails, consigneeOnSheets, withConsigneeAddress } from "./consignee";
import { withPartyDetails } from "./defaults";
import { ACT, buildInvoiceSheets, fixedUsdAmount, nextInvoiceSheets, rateOf, syncSheetLines, withContainers, withGoodsValue, withoutRateCell } from "./invoice-sheets";
import type { PriceRefs } from "./invoice-lines";
import type { MergedSheet } from "./merge-sheets";
import { applyClientPrices, type PriceBook } from "./prices";
import { syncInrSheet } from "./sheet2";
import type { LoadingContainer, LoadingDoc, LoadingItem } from "./types";
import type { Workbook } from "./workbook";

/** A loading with its invoice sheets (the editor's has keyed items and more). */
export type SheetsDoc<I extends LoadingItem = LoadingItem> = Omit<LoadingDoc, "items" | "sheets"> & { items: I[]; sheets: Workbook };

/** Lines whose price follows the rule (not typed, not as on an old file). */
export const followsRule = (i: LoadingItem) => i.price_from !== "typed" && i.price_from !== "file";
/** "FPP314 KUPARAMJI 1ST SHIPMENT（LOADING FROM WAREHOUSE-2)" without where it was loaded. */
export const cleanTitle = (t: string) => t.replace(/[（(]\s*LOADING[^)）]*[)）]?\s*$/i, "").replace(/[（(]\s*$/, "").trim();
/** A saved customer as consignee text: the name, then its address lines. */
export const customerConsigneeText = (c: Pick<CustomerPick, "name" | "address">) =>
  [c.name.trim(), ...(c.address ?? "").split(/\r?\n/).map((l) => l.trim())].filter(Boolean).join("\n");

/**
 * The price rule on the lines that follow it (or on the lines `only` names): the uploaded file's
 * own price, else the quotation uploaded here (`q`), else none. `stock`: lines typed or picked from
 * the inventory, which take the quotation's price, else the inventory's.
 */
export function priceLines<T extends LoadingItem>(items: T[], q: PriceBook | null, only?: Set<number>, stock?: Set<number>): T[] {
  const ruled = applyClientPrices(items, q ?? new Map(), stock);
  return ruled.map((r, k) => ((only ? only.has(k) : followsRule(items[k])) ? { ...items[k], price: r.price, price_from: r.price_from, price_ref: r.price_ref } : items[k]));
}

/**
 * A new loading's sheets: the party's last loading's (as the user copies the last file), else the
 * template. This loading's fixed USD Amount (the China file's 总货值) stays, unless `keepUsd` is false.
 */
export function sheetsFrom(last: LoadingDoc | null, next: SheetsDoc, keepUsd = true): Workbook {
  const r = rateOf(next.sheets);
  const base: LoadingDoc = { ...next, usd_rate: typeof r === "number" ? r : next.usd_rate, invoice_no: invoiceNoFor(next.loading_no, next.loading_date), bl_no: "", invoice_date: null };
  const built = last ? nextInvoiceSheets(last.sheets ?? buildInvoiceSheets(last), base, last.containers.length) : buildInvoiceSheets(base);
  const usd = keepUsd ? fixedUsdAmount(next.sheets) : null;
  return usd != null ? withGoodsValue(built, usd) : built;
}

/** The party's last loading's details on this one (its lines and sheets stay). */
export const withLastDetails = <T extends SheetsDoc>(doc: T, last: LoadingDoc, partyNextNo?: number): T => ({ ...doc, ...withPartyDetails({ ...doc, sheets: null }, last, partyNextNo), items: doc.items, sheets: doc.sheets });

export type FileLoading<I extends LoadingItem> = {
  sheet: MergedSheet;
  /** The invoice sheets of the file itself (a client loading file), else null. */
  fileSheets: Workbook | null;
  items: I[];
  containers: LoadingContainer[];
  party: string;
  /** The party came from the file (not one typed before). */
  partyFromFile: boolean;
  loadingNo: number;
  series: string;
  last: LoadingDoc | null;
  partyNextNo?: number;
  customer: CustomerPick | null;
  /** Not saved yet: the sheets are made new, from the party's last loading. */
  isNew: boolean;
  refs?: PriceRefs;
  inr?: number | null;
};

/** A loading with an uploaded loading file put in: one file typed in the editor and many at once (Upload bulk) come out the same. */
export function withLoadingFile<I extends LoadingItem, T extends SheetsDoc<I>>(cur: T, f: FileLoading<I>): T {
  const { sheet, fileSheets, last, customer } = f;
  const fileConsignee = fileSheets ? consigneeOnSheets(fileSheets) : "";
  const fileName = clientInDetails(sheet.clientInfo.join("\n")) || fileConsignee.split("\n")[0] || "";
  // The party's last loading, the customer list, the file's own sheets, what was typed, else the client on Sheet1.
  const consignee = last?.consignee?.trim() || (customer ? customerConsigneeText(customer) : "") || fileConsignee || consigneeOnSheets(cur.sheets, cur.consignee) || clientInDetails(sheet.clientInfo.join("\n"));
  let next: T = {
    ...cur,
    loading_no: f.loadingNo,
    series: f.series,
    party: f.party,
    title: cleanTitle(sheet.title) || cur.title,
    loading_date: sheet.date ?? cur.loading_date,
    containers: f.containers,
    items: f.items,
    customer_name: customer?.name || fileName || (!f.partyFromFile && !fileConsignee ? cur.customer_name : "") || consignee.split("\n")[0] || f.party || "",
    consignee,
    // Sheet1's right side as the uploaded file has it: the client's lines, the shipping line,
    // B/L number and container type (the user, 2026-12-07).
    client_info: sheet.clientInfo.join("\n").slice(0, 2000),
    client_info_2: sheet.clientInfo2.join("\n").slice(0, 2000),
    shipping_line: sheet.shippingLine.slice(0, 200),
    container_type: sheet.containerType || cur.container_type,
    bl_no: sheet.blNo ? sheet.blNo.slice(0, 200) : cur.bl_no,
  };
  if (fileSheets) {
    next.sheets = withoutRateCell(fileSheets, next.usd_rate);
    if (consignee) next.sheets = applyConsigneeToSheets(next.sheets, consignee, true);
    next.sheets = syncSheetLines(withContainers(next.sheets, next), next, f.refs);
  } else if (f.isNew) {
    if (last) next = withLastDetails(next, last, f.partyNextNo);
    if (!next.consignee.trim()) next.consignee = consignee;
    next.sheets = sheetsFrom(last, next, false);
    if (next.consignee.trim()) next.sheets = applyConsigneeToSheets(next.sheets, next.consignee, true);
  } else {
    next.sheets = syncSheetLines(withContainers(next.sheets, next), next, f.refs);
    if (consignee) next.sheets = applyConsigneeToSheets(next.sheets, consignee, true);
  }
  next.sheets = withConsigneeAddress(next.sheets, { clientInfo: next.client_info, customer });
  // The file's 总货值 is the USD Amount at the bottom, fixed (the user, 2026-12-08).
  if (sheet.goodsUsd != null) next.sheets = withGoodsValue(next.sheets, sheet.goodsUsd);
  const act = next.sheets.sheets.find((s) => s.name === ACT);
  if (act && sheet.blNo && !act.cells.D9?.v)
    next.sheets = { ...next.sheets, sheets: next.sheets.sheets.map((s) => (s === act ? { ...s, cells: { ...s.cells, D9: { v: sheet.blNo, s: s.cells.D9?.s } } } : s)) };
  next.sheets = syncInrSheet(next.sheets, next, f.inr ?? null);
  return next;
}
