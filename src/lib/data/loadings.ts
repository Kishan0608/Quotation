import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { shipmentOrdinal } from "@/lib/loading/defaults";
import type { LoadingDoc } from "@/lib/loading/types";
import type { Database, LoadingRow } from "@/lib/supabase/database.types";
import { escapeLike, quoteValue } from "./like";

type Client = SupabaseClient<Database>;

/** Which loadings the list shows: every one, the ones ticked Verified, or the ones still to check. */
export type VerifiedFilter = "all" | "yes" | "no";
/** The list's order: last edited first unless chosen otherwise (the user, 2026-12-25), by loading date, or by number. */
export type LoadingSort = "edited" | "newest" | "oldest" | "number";
export type LoadingFilters = { q: string; page: number; pageSize: number; verified: VerifiedFilter; sort: LoadingSort };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const PAGE_SIZES = [25, 50, 100, 200];

export function parseLoadingFilters(params: Record<string, string | string[] | undefined>): LoadingFilters {
  const page = Number(first(params.page));
  const pageSize = Number(first(params.size));
  return {
    q: first(params.q).trim().slice(0, 100),
    page: Number.isInteger(page) && page > 0 ? Math.min(page, 10_000) : 1,
    pageSize: PAGE_SIZES.includes(pageSize) ? pageSize : 25,
    verified: first(params.verified) === "yes" ? "yes" : first(params.verified) === "no" ? "no" : "all",
    sort: first(params.sort) === "oldest" ? "oldest" : first(params.sort) === "number" ? "number" : first(params.sort) === "newest" ? "newest" : "edited",
  };
}

const LIST_COLUMNS = "id, loading_no, series, title, party, loading_date, customer_name, currency, items_total, grand_total, containers, invoice_no, updated_at";

/** The database has no `verified_at` yet (migration 20261225000001 not run). */
export const noVerifiedColumn = (error: { code?: string; message?: string } | null | undefined) =>
  Boolean(error && (error.code === "42703" || error.code === "PGRST204") && /verified_at/.test(error.message ?? ""));

/** Every search word must appear in the loading no., title, party, client or invoice no. */
export async function listLoadings(supabase: Client, f: LoadingFilters) {
  const from = (f.page - 1) * f.pageSize;
  const list = async (withVerified: boolean) => {
  let query = supabase.from("loadings").select(withVerified ? `${LIST_COLUMNS}, verified_at` : LIST_COLUMNS, { count: "exact" });
  if (withVerified && f.verified === "yes") query = query.not("verified_at", "is", null);
  if (withVerified && f.verified === "no") query = query.is("verified_at", null);
  for (const term of f.q.split(/\s+/).filter(Boolean).slice(0, 6)) {
    const p = quoteValue(`%${escapeLike(term.slice(0, 50))}%`);
    const no = /^\d{1,6}$/.test(term) ? `,loading_no.eq.${Number(term)}` : "";
    query = query.or(`title.ilike.${p},party.ilike.${p},customer_name.ilike.${p},invoice_no.ilike.${p}${no}`);
  }
  const ascending = f.sort === "oldest";
  if (f.sort === "edited") query = query.order("updated_at", { ascending: false });
  else if (f.sort !== "number") query = query.order("loading_date", { ascending, nullsFirst: false });
  // Same date: by number; the id last, so no row shows on two pages.
  return query.order("loading_no", { ascending }).order("id").range(from, from + f.pageSize - 1);
  };
  let res = await list(true);
  const ready = !noVerifiedColumn(res.error);
  if (!ready) res = await list(false);
  return { rows: (res.data ?? []) as unknown as LoadingListRow[], total: res.count ?? 0, error: res.error, verifiedReady: ready };
}

export type LoadingListRow = Pick<LoadingRow, "id" | "loading_no" | "series" | "title" | "party" | "loading_date" | "customer_name" | "currency" | "items_total" | "grand_total" | "containers" | "invoice_no" | "updated_at"> & { verified_at?: string | null };

const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const numOrNull = (v: unknown) => (v == null || v === "" ? null : Number(v));

/** A saved row as the editor works with it. */
export function toLoadingDoc(r: LoadingRow): LoadingDoc {
  return {
    loading_no: Number(r.loading_no),
    series: r.series || "FPP",
    title: r.title ?? "",
    party: r.party ?? "",
    loading_date: r.loading_date,
    customer_name: r.customer_name ?? "",
    client_info: r.client_info ?? "",
    client_info_2: r.client_info_2 ?? "",
    shipping_line: r.shipping_line ?? "",
    container_type: r.container_type ?? "",
    consignee: r.consignee ?? "",
    invoice_no: r.invoice_no ?? "",
    invoice_date: r.invoice_date,
    bl_no: r.bl_no ?? "",
    payment_term: r.payment_term ?? "",
    terms: r.terms ?? "",
    shipped_per: r.shipped_per ?? "",
    notify: r.notify ?? "AS ABOVE",
    description: r.description ?? "",
    currency: r.currency === "USD" ? "USD" : "RMB",
    usd_rate: numOrNull(r.usd_rate),
    usd_amount: numOrNull(r.usd_amount),
    items_total_override: numOrNull(r.items_total_override),
    quotation_id: r.quotation_id,
    items: arr(r.items),
    containers: arr(r.containers),
    charges: arr(r.charges),
    sheets: r.sheets && typeof r.sheets === "object" && Array.isArray(r.sheets.sheets) ? r.sheets : null,
  };
}

export async function getLoading(supabase: Client, id: string) {
  const { data, error } = await supabase.from("loadings").select("*").eq("id", id).maybeSingle();
  return { loading: data ? { id: data.id, doc: toLoadingDoc(data as LoadingRow), updatedAt: data.updated_at, verifiedAt: (data as LoadingRow).verified_at as string | null | undefined } : null, error };
}

/** The loading to check next: the not verified one numbered after `afterNo`, else the lowest one left; and how many are left. */
export async function nextNotVerified(supabase: Client, afterNo: number) {
  const base = () => supabase.from("loadings").select("id, loading_no, series", { count: "exact" }).is("verified_at", null).order("loading_no", { ascending: true }).limit(1);
  const [after, all] = await Promise.all([base().gt("loading_no", afterNo), base()]);
  const next = after.data?.[0] ?? all.data?.[0] ?? null;
  return { next: next ? { id: next.id, series: next.series || "FPP", loading_no: Number(next.loading_no) } : null, left: all.count ?? 0, error: after.error ?? all.error };
}

/** The next loading no. of a series: one more than the highest saved in it. */
export async function nextLoadingNo(supabase: Client, series = "FPP") {
  const { data } = await supabase.from("loadings").select("loading_no").eq("series", series).order("loading_no", { ascending: false }).limit(1).maybeSingle();
  return (data?.loading_no ?? 0) + 1;
}

/** The parties with their latest loading's title and client (newest first), for the party box. */
export async function listParties(supabase: Client) {
  const { data, error } = await supabase.from("loadings").select("party, title, customer_name, consignee, loading_no").order("loading_no", { ascending: false }).limit(5000);
  const seen = new Map<string, { party: string; title: string; customer_name: string; consignee: string; loading_no: number }>();
  for (const r of data ?? []) {
    const key = r.party.trim().toLowerCase();
    if (key && !seen.has(key)) seen.set(key, r);
  }
  return { parties: [...seen.values()], all: data ?? [], error };
}

/**
 * The lines of the party's loadings, newest first, without `except`: only the line columns (prices,
 * China prices, lengths), not each loading's sheets, so a party with many loadings loads fast.
 */
/**
 * The party's names as saved: spellings with the same letters and digits are one party
 * ("BALAJI (KOL)" = "BALAJIKOL", "PRAVEEN JI" = "PRAVEENJI"), as the old files name them.
 */
async function partyNames(supabase: Client, party: string): Promise<string[]> {
  const key = (p: string) => p.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const want = key(party);
  const { data } = await supabase.from("loadings").select("party").limit(5000);
  const names = [...new Set((data ?? []).map((r) => r.party as string).filter((p) => p && key(p) === want))];
  return names.length ? names : [party.trim()];
}

export async function partyLines(supabase: Client, party: string, opts: { except?: string; before?: number; limit?: number } = {}) {
  let query = supabase.from("loadings").select("loading_no, series, currency, items").in("party", await partyNames(supabase, party));
  if (opts.except != null) query = query.neq("id", opts.except);
  // Only the shipments before the loading in hand (an old loading never takes a later one's prices).
  if (opts.before != null) query = query.lt("loading_no", opts.before);
  const { data, error } = await query.order("loading_no", { ascending: false }).limit(opts.limit ?? 30);
  return { rows: (data ?? []).map((r) => ({ loading_no: Number(r.loading_no), series: r.series || "FPP", currency: r.currency, items: arr<LoadingDoc["items"][number]>(r.items) })), error };
}

/** The party's newest loading in full (sheets, invoice details, charges), in `currency` if given, without `except`. */
export async function lastPartyLoading(supabase: Client, party: string, opts: { except?: string; before?: number; currency?: "RMB" | "USD" } = {}) {
  let query = supabase.from("loadings").select("*").in("party", await partyNames(supabase, party));
  if (opts.except != null) query = query.neq("id", opts.except);
  if (opts.before != null) query = query.lt("loading_no", opts.before);
  if (opts.currency) query = query.eq("currency", opts.currency);
  const { data, error } = await query.order("loading_no", { ascending: false }).limit(1).maybeSingle();
  return { last: data ? toLoadingDoc(data as LoadingRow) : null, error };
}

/** The party's loadings, newest first (its prices and invoice details), without `except`. */
export async function partyHistory(supabase: Client, party: string, opts: { except?: string; limit?: number } = {}) {
  let query = supabase.from("loadings").select("*").ilike("party", escapeLike(party.trim()));
  if (opts.except != null) query = query.neq("id", opts.except);
  const { data, error } = await query.order("loading_no", { ascending: false }).limit(opts.limit ?? 30);
  return { history: (data ?? []).map((r) => toLoadingDoc(r as LoadingRow)), error };
}

/** Counts of a party's earlier loadings + highest shipment ordinal in titles (for Mayank #51 -> #52). */
export async function partyShipmentStats(supabase: Client, party: string, except?: string) {
  let query = supabase.from("loadings").select("id, title").ilike("party", escapeLike(party.trim()));
  if (except != null) query = query.neq("id", except);
  const { data, error } = await query.limit(5000);
  let maxOrd = 0;
  for (const r of data ?? []) {
    const ord = shipmentOrdinal(r.title ?? "");
    if (ord != null && ord > maxOrd) maxOrd = ord;
  }
  const count = (data ?? []).length;
  return { count, maxOrdinal: maxOrd, nextNo: Math.max(count, maxOrd) + 1, error };
}

/** Global loading and container totals (for showing e.g. Total #200 -> #201). */
export async function loadingSummary(supabase: Client, series = "FPP") {
  const { data, error } = await supabase.from("loadings").select("loading_no, series, containers, party, title").order("loading_no", { ascending: false }).limit(5000);
  let totalContainers = 0;
  let maxNo = 0;
  const partyLast = new Map<string, number>();
  const partyCount = new Map<string, number>();
  for (const r of data ?? []) {
    const n = Array.isArray(r.containers) ? r.containers.length : 0;
    totalContainers += n;
    if ((r.series || "FPP") === series && Number(r.loading_no) > maxNo) maxNo = Number(r.loading_no);
    const key = (r.party ?? "").trim().toLowerCase();
    if (key) {
      partyCount.set(key, (partyCount.get(key) ?? 0) + 1);
      const ord = shipmentOrdinal(r.title ?? "");
      if (ord != null && ord > (partyLast.get(key) ?? 0)) partyLast.set(key, ord);
    }
  }
  const partyNextNo: Record<string, number> = {};
  /** Loadings per party (trimmed, lower case), this one included. */
  const partyLoadings: Record<string, number> = Object.fromEntries(partyCount);
  for (const [k, c] of partyCount) partyNextNo[k] = Math.max(c, partyLast.get(k) ?? 0) + 1;
  return {
    totalLoadings: (data ?? []).length,
    totalContainers,
    nextNo: maxNo + 1,
    partyNextNo,
    partyLoadings,
    error,
  };
}

/** Existing (series:loading_no) keys and source_file names for upload deduplication. */
export async function existingLoadingRefs(supabase: Client) {
  const { data, error } = await supabase.from("loadings").select("series, loading_no, source_file").limit(10000);
  const keys: string[] = [];
  const sourceFiles: string[] = [];
  for (const r of data ?? []) {
    keys.push(`${(r.series || "FPP").toUpperCase()}:${Number(r.loading_no)}`);
    if (r.source_file) sourceFiles.push(r.source_file.trim().toLowerCase());
  }
  return { keys, sourceFiles, error };
}
