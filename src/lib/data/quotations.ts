import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { blankLine } from "@/components/quotation/line-utils";
import { loadingCode } from "@/lib/loading/code";
import { itemKey } from "@/lib/loading/prices";
import type { LoadingItem } from "@/lib/loading/types";
import { MAX_COMMISSION, MIN_COMMISSION, typedTotals } from "@/lib/quotation/calc";
import { quoteValue } from "./like";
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

const normName = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const SKIP_WORDS = new Set(["co", "ltd", "pvt", "inc", "llc", "llp", "the", "and", "for", "pipe", "fittings", "fitting", "steel", "india", "company", "limited", "enterprise", "enterprises", "traders", "trading"]);

function customerTerms(...inputs: string[]): string[] {
  const raw = inputs.map(normName).filter((s) => s.length >= 2);
  const words = inputs
    .flatMap((inp) => inp.split(/[\s,./()]+/))
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w.length >= 3 && !SKIP_WORDS.has(w));
  return [...new Set([...raw, ...words])].slice(0, 10);
}

/**
 * Looks up this customer's per-item previous prices across both past quotations and past loadings
 * (newest first, falling back to older quotations/loadings when an item wasn't in the newest one).
 */
export async function customerPriceHistory(
  supabase: Client,
  opts: {
    customerName: string;
    contactPerson?: string;
    extraTerms?: string[];
    exceptQuotationId?: string | null;
    exceptLoadingId?: string | null;
    /** Only loadings numbered before this one (a loading's previous shipments, never later ones). */
    beforeLoadingNo?: number | null;
    /** Only quotations dated on or before this day (YYYY-MM-DD). */
    onOrBefore?: string | null;
    /**
     * The loading's party: its earlier loadings are that party's own (BALAJI (KOL) = BALAJIKOL),
     * never another party's with the same customer name (SKF IRON AND MINING imports for several).
     * `partyKnown`: the party has loadings, so none of its own before this one means none at all.
     */
    party?: string | null;
    partyKnown?: boolean;
  },
): Promise<CustomerPriceHistory> {
  const allInputs = [opts.customerName, opts.contactPerson ?? "", ...(opts.extraTerms ?? [])].filter((s) => s.trim().length > 0);
  const rawExact = allInputs.map(normName).filter((s) => s.length >= 2);
  let terms = customerTerms(...allInputs);
  if (!terms.length) return { quotes: [], loadings: [] };

  // Also resolve matching customers so a shipping mark ("BALAJI") links to the saved company name and vice versa.
  const cOr = terms.flatMap((t) => {
    const p = quoteValue(`%${escapeLike(t)}%`);
    return [`name.ilike.${p}`, `contact_person.ilike.${p}`, `address.ilike.${p}`, `note.ilike.${p}`];
  });
  const { data: custRows } = await supabase.from("customers").select("name, contact_person").or(cOr.join(",")).limit(10);
  if (custRows?.length) {
    terms = customerTerms(...allInputs, ...custRows.flatMap((c) => [c.name, c.contact_person ?? ""]));
  }

  const fetchQuotes = async (searchTerms: string[]) => {
    const qOr = searchTerms.flatMap((t) => {
      const p = quoteValue(`%${escapeLike(t)}%`);
      return [`customer_name.ilike.${p}`, `contact_person.ilike.${p}`, `reference.ilike.${p}`, `search_text.ilike.${p}`];
    });
    let qQuery = supabase
      .from("quotations")
      .select("id, quote_no, quote_date, reference, customer_name, contact_person, search_text, created_at")
      .or(qOr.join(","))
      .order("quote_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(40);
    if (opts.exceptQuotationId) qQuery = qQuery.neq("id", opts.exceptQuotationId);
    if (opts.onOrBefore) qQuery = qQuery.lte("quote_date", opts.onOrBefore);
    const { data } = await qQuery;
    return data ?? [];
  };

  const fetchLoadings = async (searchTerms: string[]) => {
    const lOr = searchTerms.flatMap((t) => {
      const p = quoteValue(`%${escapeLike(t)}%`);
      return [`customer_name.ilike.${p}`, `party.ilike.${p}`, `consignee.ilike.${p}`, `title.ilike.${p}`];
    });
    let lQuery = supabase
      .from("loadings")
      .select("id, loading_no, series, title, party, customer_name, consignee, loading_date, items")
      .or(lOr.join(","))
      .order("loading_date", { ascending: false, nullsFirst: false })
      .order("loading_no", { ascending: false })
      .limit(80);
    if (opts.exceptLoadingId) lQuery = lQuery.neq("id", opts.exceptLoadingId);
    if (opts.beforeLoadingNo != null) lQuery = lQuery.lt("loading_no", opts.beforeLoadingNo);
    const { data } = await lQuery;
    return data ?? [];
  };

  const [quoteRows, loadingRows] = await Promise.all([fetchQuotes(terms), fetchLoadings(terms)]);

  const matchesCustomer = (fields: (string | null | undefined)[], extraSet: string[] = []) => {
    const hay = fields.map((x) => normName(x ?? "")).filter(Boolean).join(" | ");
    if (!hay) return false;
    const allTerms = [...new Set([...rawExact, ...terms, ...extraSet])];
    return allTerms.some((t) => {
      if (t.length >= 3) return hay.includes(t);
      if (t.length === 2) return new RegExp(`(?:^|[^a-z0-9])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^a-z0-9])`).test(hay);
      return false;
    });
  };

  let matchedLoadings = loadingRows.filter((l) => matchesCustomer([l.customer_name, l.party, l.consignee, l.title]));
  let matchedQuotes = quoteRows.filter((q) => matchesCustomer([q.customer_name, q.contact_person, q.reference, q.search_text]));

  // Two-hop bridge: if a past loading gives the legal company name (or a quotation gives contact/ref), pull the other side too.
  const bridgedFromLoadings = customerTerms(
    ...matchedLoadings.flatMap((l) => [l.customer_name ?? "", l.party ?? "", (l.consignee ?? "").split(/\r?\n/)[0] ?? ""]),
  ).filter((t) => !terms.includes(t));
  const bridgedFromQuotes = customerTerms(
    ...matchedQuotes.flatMap((q) => [q.customer_name ?? "", q.contact_person ?? ""]),
  ).filter((t) => !terms.includes(t));

  if (bridgedFromLoadings.length || bridgedFromQuotes.length) {
    const [moreQuotes, moreLoadings] = await Promise.all([
      bridgedFromLoadings.length ? fetchQuotes(bridgedFromLoadings.slice(0, 6)) : Promise.resolve([]),
      bridgedFromQuotes.length ? fetchLoadings(bridgedFromQuotes.slice(0, 6)) : Promise.resolve([]),
    ]);
    const seenQ = new Set(quoteRows.map((q) => q.id));
    for (const q of moreQuotes) if (!seenQ.has(q.id)) quoteRows.push(q);
    const seenL = new Set(loadingRows.map((l) => l.id));
    for (const l of moreLoadings) if (!seenL.has(l.id)) loadingRows.push(l);
    matchedQuotes = quoteRows.filter((q) => matchesCustomer([q.customer_name, q.contact_person, q.reference, q.search_text], bridgedFromLoadings));
    matchedLoadings = loadingRows.filter((l) => matchesCustomer([l.customer_name, l.party, l.consignee, l.title], bridgedFromQuotes));
  }

  // A known party: only its own loadings (spaces / brackets aside: "BALAJI (KOL)" = "BALAJIKOL").
  const partyKey = (s: string | null | undefined) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const wanted = partyKey(opts.party);
  if (wanted.length >= 2) {
    const own = matchedLoadings.filter((l) => partyKey(l.party) === wanted);
    if (own.length || opts.partyKnown) matchedLoadings = own;
  }

  const quotesMap = new Map<string, PriceRefEntry>();
  if (matchedQuotes.length) {
    const { data: itemRows } = await supabase
      .from("quotation_items")
      .select("quotation_id, description, remarks, unit_price, position")
      .in("quotation_id", matchedQuotes.map((q) => q.id))
      .order("position");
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
    const ref = loadingCode({ series: l.series, loading_no: Number(l.loading_no) });
    for (const it of items) {
      if (!it.description?.trim() || it.price == null || !(Number(it.price) > 0)) continue;
      const key = itemKey(it.description, it.length ?? "");
      if (!loadingsMap.has(key)) loadingsMap.set(key, { price: Number(it.price), ref, date: l.loading_date });
    }
  }

  return { quotes: [...quotesMap.entries()], loadings: [...loadingsMap.entries()] };
}
