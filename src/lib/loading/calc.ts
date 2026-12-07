import { roundTo } from "../format";
import type { ChargeKind, LoadingCharge, LoadingContainer, LoadingDoc, LoadingItem } from "./types";

const n = (v: number | null | undefined) => (v != null && Number.isFinite(v) ? v : 0);

/** Item amount: price × qty, unless an amount was typed over it. */
export const itemAmount = (i: LoadingItem) => (i.amount != null ? i.amount : roundTo(n(i.price) * n(i.qty), 4));
/** Total kg: weight × qty, unless typed over. */
export const itemKg = (i: LoadingItem) => (i.total_kg != null ? i.total_kg : roundTo(n(i.weight_kg) * n(i.qty), 4));

/**
 * The commission / tax as a % of the items amount. Typed with × it is read the way the user
 * writes it in Excel (E16*0.1 = 10%), and a × 1.1 (the quotation's way) is also 10%.
 */
export function chargePct(c: Pick<LoadingCharge, "mode" | "value">): number | null {
  if (c.value == null || !Number.isFinite(c.value)) return null;
  if (c.mode === "pct") return c.value;
  if (c.mode === "mul") return roundTo((c.value < 1 ? c.value : c.value - 1) * 100, 6);
  return null;
}

/** Amount of one charge line. */
export function chargeAmount(c: LoadingCharge, itemsTotal: number): number {
  if (c.kind === "commission" || c.kind === "tax") {
    const pct = chargePct(c);
    return pct != null ? roundTo((itemsTotal * pct) / 100, 4) : n(c.value);
  }
  if (c.kind === "freight" && c.usd != null) return roundTo(n(c.usd) * (c.containers ?? 1) * n(c.rate), 4);
  return n(c.value);
}

const pctText = (p: number) => `${roundTo(p, 3)}%`;
const usdText = (v: number) => roundTo(v, 2).toString();

/** The printed text of a charge line: its own text, else the standard text for its kind. */
export function chargeLabel(c: LoadingCharge): string {
  if (c.label.trim()) return c.label.trim();
  const pct = chargePct(c);
  switch (c.kind) {
    case "commission":
      return pct != null ? `ADD: CMSN ${pctText(pct)}` : "ADD: CMSN";
    case "tax":
      return pct != null ? `TAX ${pctText(pct)}` : "TAX";
    case "freight":
      return c.usd != null ? `OCEAN FREIGHT USD ${usdText(c.usd)} X ${c.containers ?? 1} CONT.` : "ADD: FREIGHT";
    case "inland":
      return "INLAND CHARGES";
    case "loading":
      return "LOADING CHARGES & CO.";
    case "round":
      return "";
    default:
      return "OTHER CHARGES";
  }
}

export type ContainerTotals = { qty: number; kg: number; amount: number; price: number };

export type LoadingTotals = {
  /** Sum of the item sheet. */
  itemsSum: number;
  /** The items amount on ACT INV (typed over, else the item sheet's sum). */
  itemsTotal: number;
  qty: number;
  kg: number;
  containers: ContainerTotals[];
  charges: { label: string; amount: number; kind: ChargeKind }[];
  grandTotal: number;
  /** USD amount printed under the total: typed, else total ÷ USD rate (RMB loadings). */
  usdAmount: number | null;
};

export function computeLoading(doc: Pick<LoadingDoc, "items" | "containers" | "charges" | "items_total_override" | "usd_rate" | "usd_amount" | "currency">): LoadingTotals {
  const containers: ContainerTotals[] = Array.from({ length: Math.max(1, doc.containers.length) }, () => ({ qty: 0, kg: 0, amount: 0, price: 0 }));
  let itemsSum = 0;
  let qty = 0;
  let kg = 0;
  for (const i of doc.items) {
    const c = containers[Math.min(Math.max(0, i.container), containers.length - 1)];
    const a = itemAmount(i);
    const k = itemKg(i);
    itemsSum += a;
    qty += n(i.qty);
    kg += k;
    c.amount += a;
    c.qty += n(i.qty);
    c.kg += k;
    c.price += n(i.price);
  }
  const itemsTotal = doc.items_total_override ?? roundTo(itemsSum, 4);
  const charges = doc.charges.map((c) => ({ label: chargeLabel(c), amount: chargeAmount(c, itemsTotal), kind: c.kind }));
  const grandTotal = roundTo(itemsTotal + charges.reduce((s, c) => s + c.amount, 0), 4);
  const usdAmount = doc.usd_amount ?? (doc.currency === "RMB" && doc.usd_rate ? Math.round(grandTotal / doc.usd_rate) : null);
  return { itemsSum: roundTo(itemsSum, 4), itemsTotal, qty: roundTo(qty, 4), kg: roundTo(kg, 4), containers, charges, grandTotal, usdAmount };
}

/** Indian financial year of a date: 2026-10-15 -> "2026-27", 2027-02-01 -> "2026-27". */
export function financialYear(iso: string | null | undefined): string {
  const d = iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso : new Date().toISOString().slice(0, 10);
  const y = Number(d.slice(0, 4));
  const start = Number(d.slice(5, 7)) >= 4 ? y : y - 1;
  return `${start}-${String(start + 1).slice(2)}`;
}

/** "CSL 2026-27/258": the invoice no. follows the loading no. */
export const invoiceNoFor = (loadingNo: number, date: string | null | undefined) => `CSL ${financialYear(date)}/${loadingNo}`;

/** "175732 ONLY." as written under the total. */
export const amountOnly = (v: number | null) => (v == null ? "" : `${Math.round(v)} ONLY.`);

/** Containers in the file's words: "2 X 20FT CONTAINER ONLY." from "2X 20FT CONT." */
export function containersText(containerType: string, containers: LoadingContainer[]): string {
  const m = containerType.match(/(\d+)\s*X\s*(\d+\s*(?:FT|HQ|GP)[A-Z]*)/i);
  // The containers of the loading; the container type's own count when none are listed.
  const count = containers.length || (m ? Number(m[1]) : 0);
  const size = m ? m[2].replace(/\s+/g, "").toUpperCase().replace(/FT$/, "FT") : "20FT";
  return count ? `${count} X ${size} CONTAINER ONLY.` : "";
}
