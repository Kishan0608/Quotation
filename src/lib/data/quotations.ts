import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { blankLine } from "@/components/quotation/line-utils";
import { loadingCode } from "@/lib/loading/code";
import { itemKey } from "@/lib/loading/prices";
import { isClientsQuote, sameParty } from "@/lib/quotation/same-client";
import type { LoadingItem } from "@/lib/loading/types";
import { MAX_COMMISSION, MIN_COMMISSION, typedTotals } from "@/lib/quotation/calc";
import { HIDEABLE_COLUMNS, STANDARD_COLUMNS, type HideableColumn, type QuoteHeader, type QuoteLine, type StandardColumn } from "@/lib/quotation/types";
import type { CompanySettingsRow, Database, QuotationItemRow, QuotationRow, QuotationStatus } from "@/lib/supabase/database.types";

type Client = SupabaseClient<Database>;

const STATUSES: QuotationStatus[] = ["draft", "sent", "accepted", "rejected", "expired"];

export type QuotationFilters = { q: string; status: QuotationStatus | ""; page: number; pageSize: number };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** Rows per page on the Quotations list (the Pagination component's choices). */
const PAGE_SIZES = [25, 50, 100, 200];

export function parseQuotationFilters(params: Record<string, string | string[] | undefined>): QuotationFilters {
  const status = first(params.status) as QuotationStatus;
  const page = Number(first(params.page));
  const pageSize = Number(first(params.size));
  return {
    q: first(params.q).trim().slice(0, 100),
    status: STATUSES.includes(status) ? status : "",
    page: Number.isInteger(page) && page > 0 ? Math.min(page, 10_000) : 1,
    pageSize: PAGE_SIZES.includes(pageSize) ? pageSize : 25,
  };
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function listQuotations(supabase: Client, f: QuotationFilters) {
  const from = (f.page - 1) * f.pageSize;
  let query = supabase
    .from("quotations")
    .select("id, quote_no, status, quote_date, valid_until, customer_name, reference, currency, total_qty, total_weight_kg, grand_total, prepared_by, created_by, updated_at", {
      count: "exact",
    });
  for (const term of f.q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6)) {
    query = query.ilike("search_text", `%${escapeLike(term)}%`);
  }
  if (f.status) query = query.eq("status", f.status);
  const { data, count, error } = await query.order("created_at", { ascending: false }).range(from, from + f.pageSize - 1);
  return { rows: data ?? [], total: count ?? 0, error };
}

export type QuotationListRow = Awaited<ReturnType<typeof listQuotations>>["rows"][number];

type LoadedQuotation = {
  id: string;
  quoteNo: string;
  preparedBy: string | null;
  createdBy: string | null;
  header: QuoteHeader;
  lines: QuoteLine[];
};

function toHeader(q: QuotationRow): QuoteHeader {
  return {
    status: q.status,
    quote_date: q.quote_date,
    valid_until: q.valid_until ?? "",
    reference: q.reference ?? "",
    customer_name: q.customer_name,
    contact_person: q.contact_person ?? "",
    customer_email: q.customer_email ?? "",
    customer_phone: q.customer_phone ?? "",
    customer_address: q.customer_address ?? "",
    currency: q.currency,
    exchange_rate: Number(q.exchange_rate),
    margin_pct: Math.min(Math.max(Number(q.margin_pct) || 0, MIN_COMMISSION), MAX_COMMISSION),
    pricing_basis: q.pricing_basis,
    rate_per_kg: q.rate_per_kg == null ? null : Number(q.rate_per_kg),
    adjustments: (Array.isArray(q.adjustments) ? q.adjustments : []).map((a, i) => ({
      key: `a${i}`,
      kind: a.kind,
      label: a.label,
      mode: a.mode,
      value: Number(a.value),
    })),
    sheet_names: Array.isArray(q.sheet_names) && q.sheet_names.length ? q.sheet_names.map(String) : ["Quotation"],
    extra_columns: Array.isArray(q.extra_columns)
      ? q.extra_columns.map((c) => ({ key: String(c.key), name: String(c.name ?? ""), ...(c.after && STANDARD_COLUMNS.includes(c.after) ? { after: c.after } : {}) }))
      : [],
    // Only columns that can still be deleted (Total Amount always stays now).
    hidden_columns: Array.isArray(q.hidden_columns) ? q.hidden_columns.filter((h): h is HideableColumn => (HIDEABLE_COLUMNS as readonly string[]).includes(h)) : [],
    column_titles:
      q.column_titles && typeof q.column_titles === "object"
        ? Object.fromEntries(Object.entries(q.column_titles).filter(([k, v]) => STANDARD_COLUMNS.includes(k as StandardColumn) && typeof v === "string"))
        : {},
    notes: q.notes ?? "",
    terms: q.terms ?? "",
  };
}

function toLine(i: QuotationItemRow): QuoteLine {
  return {
    key: i.id,
    sheet: Number(i.sheet ?? 0),
    inventory_item_id: i.inventory_item_id,
    item_code: i.item_code ?? "",
    description: i.description,
    unit: i.unit,
    qty: Number(i.qty),
    unit_weight_kg: i.unit_weight_kg == null ? null : Number(i.unit_weight_kg),
    base_price: i.base_price == null ? null : Number(i.base_price),
    unit_price: Number(i.unit_price),
    price_overridden: i.price_overridden,
    remarks: i.remarks ?? "",
    actual_weight: i.actual_weight ?? "",
    extra: i.extra && typeof i.extra === "object" ? i.extra : {},
    fmt: i.fmt && typeof i.fmt === "object" ? i.fmt : {},
    overrides: typedTotals(i.overrides),
  };
}

/**
 * The saved lines with the empty rows between them put back, so every line opens in the row it
 * was typed in (lines saved before rows were kept simply follow each other).
 */
function withEmptyRows(items: QuotationItemRow[]): QuoteLine[] {
  const out: QuoteLine[] = [];
  const sheets = [...new Set(items.map((i) => Number(i.sheet ?? 0)))].sort((a, b) => a - b);
  for (const sheet of sheets) {
    const rows: QuoteLine[] = [];
    for (const item of items.filter((i) => Number(i.sheet ?? 0) === sheet)) {
      const at = item.row_index;
      if (at != null && at >= rows.length && at < 10_000) while (rows.length < at) rows.push(blankLine(sheet));
      rows.push(toLine(item));
    }
    out.push(...rows);
  }
  return out;
}

export async function getQuotation(supabase: Client, id: string): Promise<LoadedQuotation | null> {
  const [{ data: q }, { data: items }] = await Promise.all([
    supabase.from("quotations").select("*").eq("id", id).maybeSingle(),
    supabase.from("quotation_items").select("*").eq("quotation_id", id).order("position"),
  ]);
  if (!q) return null;
  return {
    id: q.id,
    quoteNo: q.quote_no,
    preparedBy: q.prepared_by,
    createdBy: q.created_by,
    header: toHeader(q),
    lines: withEmptyRows(items ?? []),
  };
}

export async function getCompanySettings(supabase: Client): Promise<CompanySettingsRow | null> {
  const { data } = await supabase.from("company_settings").select("*").maybeSingle();
  return data;
}

export type PriceRefEntry = { price: number; ref: string; date: string | null };
export type CustomerPriceHistory = {
  /** Newest quotation price per itemKey(description, remarks), walking older quotations when missing from the latest. */
  quotes: [string, PriceRefEntry][];
  /** Newest loading price per itemKey(description, length) across this customer's loadings / Client Loading Details. */
  loadings: [string, PriceRefEntry][];
};

/**
 * A client's previous price of each item, from its own quotations and its own loadings (the newest
 * that has the item). Only what is certainly this client's: see same-client.ts.
 */
export async function customerPriceHistory(
  supabase: Client,
  opts: {
    /** The client's company names (the loading's client and its consignee; the quotation's customer). */
    companies: string[];
    /** Asked from a loading: its party ("" when it has none). Its earlier loadings are that party's own. */
    party?: string | null;
    /** Asked from a quotation: its contact person. */
    contactPerson?: string;
    exceptQuotationId?: string | null;
    exceptLoadingId?: string | null;
    /** Only loadings numbered before this one (a loading's previous shipments, never later ones). */
    beforeLoadingNo?: number | null;
    /** Only quotations dated on or before this day (YYYY-MM-DD). */
    onOrBefore?: string | null;
  },
): Promise<CustomerPriceHistory> {
  const companies = opts.companies.map((n) => n.trim()).filter(Boolean);
  const party = opts.party?.trim() ?? "";
  const contact = opts.contactPerson?.trim() ?? "";
  if (!companies.length && !party && !contact) return { quotes: [], loadings: [] };

  let qQuery = supabase
    .from("quotations")
    .select("id, quote_no, quote_date, customer_name, contact_person")
    .order("quote_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1000);
  if (opts.exceptQuotationId) qQuery = qQuery.neq("id", opts.exceptQuotationId);
  if (opts.onOrBefore) qQuery = qQuery.lte("quote_date", opts.onOrBefore);
  let lQuery = supabase
    .from("loadings")
    .select("id, party, customer_name")
    .order("loading_date", { ascending: false, nullsFirst: false })
    .order("loading_no", { ascending: false })
    .limit(1000);
  if (opts.exceptLoadingId) lQuery = lQuery.neq("id", opts.exceptLoadingId);
  if (opts.beforeLoadingNo != null) lQuery = lQuery.lt("loading_no", opts.beforeLoadingNo);
  const [quoteRes, loadingRes] = await Promise.all([qQuery, lQuery]);
  if (quoteRes.error) throw quoteRes.error;
  if (loadingRes.error) throw loadingRes.error;

  const client = { companies, party: party || (companies.length ? "" : contact) };
  const matchedQuotes = quoteRes.data.filter((q) => isClientsQuote(q, client)).slice(0, 40);
  const ownLoadings = loadingRes.data
    .filter((l) =>
      party
        ? sameParty(l.party, party)
        : isClientsQuote({ customer_name: companies[0] ?? "", contact_person: contact }, { companies: [l.customer_name ?? ""], party: l.party }),
    )
    .slice(0, 80);
  let matchedLoadings: { loading_no: number; series: string | null; loading_date: string | null; items: unknown }[] = [];
  if (ownLoadings.length) {
    const { data, error } = await supabase.from("loadings").select("id, loading_no, series, loading_date, items").in("id", ownLoadings.map((l) => l.id));
    if (error) throw error;
    const byId = new Map(data.map((l) => [l.id, l]));
    matchedLoadings = ownLoadings.flatMap((l) => byId.get(l.id) ?? []);
  }

  const quotesMap = new Map<string, PriceRefEntry>();
  if (matchedQuotes.length) {
    const { data: itemRows, error } = await supabase
      .from("quotation_items")
      .select("quotation_id, description, remarks, unit_price, position")
      .in("quotation_id", matchedQuotes.map((q) => q.id))
      .order("position");
    if (error) throw error;
    const byQuote = new Map<string, typeof itemRows>();
    for (const item of itemRows ?? []) {
      const list = byQuote.get(item.quotation_id) ?? [];
      list.push(item);
      byQuote.set(item.quotation_id, list);
    }
    for (const q of matchedQuotes) {
      for (const it of byQuote.get(q.id) ?? []) {
        if (!it.description.trim() || !(Number(it.unit_price) > 0)) continue;
        const key = itemKey(it.description, it.remarks ?? "");
        if (!quotesMap.has(key)) quotesMap.set(key, { price: Number(it.unit_price), ref: q.quote_no, date: q.quote_date });
      }
    }
  }

  const loadingsMap = new Map<string, PriceRefEntry>();
  for (const l of matchedLoadings) {
    const items = Array.isArray(l.items) ? (l.items as LoadingItem[]) : [];
    const ref = loadingCode({ series: l.series ?? "FPP", loading_no: Number(l.loading_no) });
    for (const it of items) {
      if (!it.description?.trim() || it.price == null || !(Number(it.price) > 0)) continue;
      const key = itemKey(it.description, it.length ?? "");
      if (!loadingsMap.has(key)) loadingsMap.set(key, { price: Number(it.price), ref, date: l.loading_date });
    }
  }

  return { quotes: [...quotesMap.entries()], loadings: [...loadingsMap.entries()] };
}
