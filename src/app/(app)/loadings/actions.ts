"use server";

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authorize, type ActionResult } from "@/lib/auth/dal";
import type { CustomerPick } from "@/lib/customers/schema";
import { applyCustomerSearch } from "@/lib/data/customers";
import { dbErrorMessage } from "@/lib/data/errors";
import { escapeLike } from "@/lib/data/like";
import { existingLoadingRefs, lastPartyLoading, listParties, nextLoadingNo, partyLines, partyShipmentStats } from "@/lib/data/loadings";
import { billedAtChinaPrice, guessParty, titleCode, titleMarkWords } from "@/lib/loading/defaults";
import { loadingCode } from "@/lib/loading/code";
import { syncFromSheets } from "@/lib/loading/invoice-sheets";
import { keepsChinaLengths, priceBook, type PriceEntry } from "@/lib/loading/prices";
import { loadingSchema, oldLoadingSchema } from "@/lib/loading/schema";
import type { LoadingDoc } from "@/lib/loading/types";
import { firstError, uuidSchema } from "@/lib/validation";

const done = (id?: string) => {
  revalidatePath("/loadings");
  if (id) revalidatePath(`/loadings/${id}`);
};

export async function saveLoading(id: unknown, input: unknown): Promise<ActionResult<{ id: string; loadingNo: number }>> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  const loadingId = id == null ? null : uuidSchema.safeParse(id);
  if (loadingId && !loadingId.success) return { ok: false, error: "Invalid loading." };
  const parsed = loadingSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstError(parsed.error) };

  // The invoice details and totals as ACT INV shows them.
  const { doc, itemsTotal, grandTotal } = syncFromSheets(parsed.data as LoadingDoc);
  const row = { ...doc, sheets: doc.sheets ?? null, items_total: Math.round(itemsTotal * 100) / 100, grand_total: Math.round(grandTotal * 100) / 100 };
  const query = loadingId ? auth.supabase.from("loadings").update(row).eq("id", loadingId.data) : auth.supabase.from("loadings").insert({ ...row, source_file: null });
  const { data, error } = await query.select("id, loading_no, series").maybeSingle();
  if (error?.code === "23505") return { ok: false, error: `${loadingCode(doc)} is already saved. Use another number (click the name at the top to change it).` };
  if (error) return { ok: false, error: dbErrorMessage(error, "Could not save the loading.") };
  if (!data) return { ok: false, error: "The loading was not found." };
  done(data.id);
  return { ok: true, data: { id: data.id, loadingNo: data.loading_no }, message: `${loadingCode(data)} saved.` };
}

/** Old/new loadings in batches: any loading with the same (series, loading_no) or source_file is skipped (no duplicates). */
export async function importOldLoadings(rows: unknown): Promise<ActionResult<{ inserted: number; skipped: number }>> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  return insertOldLoadings(auth.supabase, rows);
}

type Db = Extract<Awaited<ReturnType<typeof authorize>>, { ok: true }>["supabase"];

/** One batch (up to 20) of old loadings, checked and saved; ones already saved are skipped. */
async function insertOldLoadings(supabase: Db, rows: unknown): Promise<ActionResult<{ inserted: number; skipped: number }>> {
  const parsed = z.array(oldLoadingSchema).min(1).max(20).safeParse(rows);
  if (!parsed.success) return { ok: false, error: `Import rejected: ${firstError(parsed.error)}` };

  const existing = await existingLoadingRefs(supabase);
  if (existing.error) return { ok: false, error: dbErrorMessage(existing.error, "Could not check existing loadings.") };
  const takenKeys = new Set(existing.keys);
  const takenFiles = new Set(existing.sourceFiles);

  const uniqueRows = parsed.data.filter((r) => {
    const key = `${r.series.toUpperCase()}:${r.loading_no}`;
    const file = r.source_file.trim().toLowerCase();
    if (takenKeys.has(key) || (file && takenFiles.has(file))) return false;
    takenKeys.add(key);
    if (file) takenFiles.add(file);
    return true;
  });

  if (!uniqueRows.length) return { ok: true, data: { inserted: 0, skipped: parsed.data.length } };

  // The totals as the file's own ACT INV works them out (its sheets come with it).
  const records = uniqueRows.map((r) => {
    const t = syncFromSheets(r as LoadingDoc);
    return { ...r, sheets: r.sheets ?? null, items_total: Math.round(t.itemsTotal * 100) / 100, grand_total: Math.round(t.grandTotal * 100) / 100 };
  });
  const { data, error } = await supabase.from("loadings").upsert(records, { onConflict: "series,loading_no", ignoreDuplicates: true }).select("id");
  if (error) return { ok: false, error: dbErrorMessage(error, "Could not import the loadings.") };
  const inserted = data?.length ?? 0;
  if (inserted) done();
  return { ok: true, data: { inserted, skipped: parsed.data.length - inserted } };
}

/*
 * The old loadings file in this PC's "Client Loading Details" folder (made from the client loading
 * files, each loading with its own sheets). The panel runs on this PC, so it can read the file
 * itself: no file to pick. Elsewhere (no such folder) it simply isn't there.
 */
const OLD_LOADINGS_FILE = ["Client Loading Details", "old-loadings-import.json"];

async function readOldLoadingsFile(): Promise<unknown[] | null> {
  try {
    const json = JSON.parse(await readFile(join(process.cwd(), ...OLD_LOADINGS_FILE), "utf8")) as { kind?: string; loadings?: unknown };
    return json.kind === "quotation-panel/old-loadings" && Array.isArray(json.loadings) ? json.loadings : null;
  } catch {
    return null;
  }
}

/** How many old loadings the Client Loading Details file on this PC has (0 when there is none). */
export async function oldLoadingsOnDisk(): Promise<ActionResult<{ count: number }>> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  return { ok: true, data: { count: (await readOldLoadingsFile())?.length ?? 0 } };
}

/** Saves every old loading of the Client Loading Details file on this PC (ones already saved are skipped). */
export async function importOldLoadingsFromDisk(): Promise<ActionResult<{ inserted: number; skipped: number }>> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  const rows = await readOldLoadingsFile();
  if (!rows?.length) return { ok: false, error: "The old loadings file was not found in Client Loading Details on this PC." };
  let inserted = 0;
  let skipped = 0;
  for (let i = 0; i < rows.length; i += 20) {
    const res = await insertOldLoadings(auth.supabase, rows.slice(i, i + 20));
    if (!res.ok) return { ok: false, error: `${res.error} (${inserted} saved before this)` };
    inserted += res.data.inserted;
    skipped += res.data.skipped;
  }
  return { ok: true, data: { inserted, skipped }, message: `${inserted} old loading${inserted === 1 ? "" : "s"} saved from Client Loading Details.` };
}

/** Existing loading keys, source files, and saved parties (for deduplicating folder/multi-file uploads). */
export async function existingLoadingKeys(): Promise<ActionResult<{ keys: string[]; sourceFiles: string[]; parties: { party: string; title: string; customer_name: string }[] }>> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  const [refs, partyList] = await Promise.all([existingLoadingRefs(auth.supabase), listParties(auth.supabase)]);
  const error = refs.error ?? partyList.error;
  if (error) return { ok: false, error: dbErrorMessage(error, "Could not load existing loading keys.") };
  return {
    ok: true,
    data: {
      keys: refs.keys,
      sourceFiles: refs.sourceFiles,
      parties: partyList.parties.map(({ party, title, customer_name }) => ({ party, title, customer_name })),
    },
  };
}

export async function deleteLoading(id: unknown): Promise<ActionResult> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return { ok: false, error: "Invalid loading." };
  const { data, error } = await auth.supabase.from("loadings").delete().eq("id", parsed.data).select("loading_no, series").maybeSingle();
  if (error) return { ok: false, error: dbErrorMessage(error) };
  if (!data) return { ok: false, error: "The loading was not found." };
  done();
  return { ok: true, data: undefined, message: `${loadingCode(data)} deleted.` };
}

export type PartyDefaults = {
  /** The party's last loading (its invoice details and charges), null for a new party. */
  last: LoadingDoc | null;
  /** The price the party was given last time, per item (newest loading first). */
  prices: [string, PriceEntry][];
  /** The party was billed at the China price (the commission is on the invoice). */
  chinaPrice: boolean;
  /** The party gets the China lengths ("440MM") instead of COMMERCIAL / ISS. */
  keepChinaLengths: boolean;
  /** The party's next shipment number (e.g. Mayank last = 51 -> 52). */
  partyNextNo: number;
};

/** What a loading for this party takes from its earlier loadings (not counting loading `except`). */
export async function loadPartyDefaults(party: unknown, except?: unknown, before?: unknown): Promise<ActionResult<PartyDefaults>> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  const name = z.string().trim().min(1).max(120).safeParse(party);
  if (!name.success) return { ok: false, error: "Type the party first." };
  // The loading being edited (by its id) is not one of its own earlier loadings.
  const exceptId = uuidSchema.optional().safeParse(except ?? undefined);
  const notNo = exceptId.success ? exceptId.data : undefined;
  // Its earlier loadings are the ones numbered before it (FPP277 takes FPP261's, never FPP290's).
  const beforeNo = z.number().int().positive().optional().safeParse(before ?? undefined);
  const prior = beforeNo.success ? beforeNo.data : undefined;
  // The lines of the last 30 loadings (prices), the newest RMB loading, and party shipment count together.
  const [lines, rmb, stats] = await Promise.all([
    partyLines(auth.supabase, name.data, { except: notNo, before: prior }),
    lastPartyLoading(auth.supabase, name.data, { except: notNo, before: prior, currency: "RMB" }),
    partyShipmentStats(auth.supabase, name.data, notNo),
  ]);
  const error = lines.error ?? rmb.error ?? stats.error;
  if (error) return { ok: false, error: dbErrorMessage(error) };
  // A party with only USD loadings: its newest one.
  const usd = !rmb.last && lines.rows.length ? await lastPartyLoading(auth.supabase, name.data, { except: notNo, before: prior }) : null;
  if (usd?.error) return { ok: false, error: dbErrorMessage(usd.error) };
  const history = lines.rows;
  return {
    ok: true,
    data: {
      last: rmb.last ?? usd?.last ?? null,
      prices: [...priceBook(history.map((h) => ({ ref: loadingCode(h), items: h.items }))).entries()],
      chinaPrice: billedAtChinaPrice(history),
      keepChinaLengths: history[0] ? keepsChinaLengths(history[0].items) : false,
      partyNextNo: stats.nextNo,
    },
  };
}

/** Picks the best matching saved customer row for a loading title / client name. */
function pickMatchingCustomer(rows: CustomerPick[], rawTerm: string, code: string): CustomerPick | null {
  if (!rows.length) return null;
  const term = rawTerm.trim().toUpperCase();
  const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const exact = rows.find((c) => c.name.trim().toUpperCase() === term || (code && norm(c.name) === code));
  if (exact) return exact;
  if (code.length >= 2) {
    const starts = rows.find((c) => c.name.trim().toUpperCase().startsWith(code));
    if (starts) return starts;
    const wordRe = new RegExp(`\\b${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    const byWord = rows.find((c) => wordRe.test(c.name) || wordRe.test(c.contact_person ?? ""));
    if (byWord) return byWord;
  }
  return rows.length === 1 ? rows[0] : null;
}

/** The parties for the party box, the next loading no., and a party/customer guess from an uploaded file or title. */
export async function loadingStart(file?: {
  title: string;
  customerName: string;
}): Promise<ActionResult<{ parties: { party: string; title: string; customer_name: string }[]; nextNo: number; guess: string | null; customer: CustomerPick | null }>> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  const titleText = String(file?.title ?? "").slice(0, 200);
  const custText = String(file?.customerName ?? "").slice(0, 200).trim();
  const code = titleCode(titleText);
  const words = titleMarkWords(titleText);
  const searchTerm = custText || (words.length ? words.join(" ") : code.length >= 2 ? code : "");

  const [{ parties, all, error }, nextNo, custRes] = await Promise.all([
    listParties(auth.supabase),
    nextLoadingNo(auth.supabase),
    searchTerm
      ? applyCustomerSearch(auth.supabase.from("customers").select("id, name, contact_person, phone, email, address"), searchTerm)
          .order("name")
          .limit(15)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (error) return { ok: false, error: dbErrorMessage(error) };
  const guess = file ? guessParty(all, titleText, custText) : null;
  const customer = file && !custRes.error ? pickMatchingCustomer((custRes.data ?? []) as CustomerPick[], searchTerm, code) : null;
  return { ok: true, data: { parties: parties.map(({ party, title, customer_name }) => ({ party, title, customer_name })), nextNo, guess, customer } };
}

export type QuotationPick = { id: string; quote_no: string; customer_name: string; quote_date: string; grand_total: number; currency: string };

/** Quotations by number or customer, newest first (the "Add from quotation" box). */
export async function searchQuotationsForLoading(q: unknown): Promise<ActionResult<QuotationPick[]>> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  const text = z.string().trim().max(60).safeParse(q ?? "");
  let query = auth.supabase.from("quotations").select("id, quote_no, customer_name, quote_date, grand_total, currency");
  for (const term of (text.success ? text.data : "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 4)) {
    query = query.ilike("search_text", `%${escapeLike(term)}%`);
  }
  const { data, error } = await query.order("created_at", { ascending: false }).limit(15);
  if (error) return { ok: false, error: dbErrorMessage(error) };
  return { ok: true, data: (data ?? []) as QuotationPick[] };
}

export type QuotationLineForLoading = { description: string; length: string; price: number; qty: number; weight_kg: number | null; china_price: number | null; actual_weight: string };

/** A quotation's lines (the customer's sheets) for a loading. */
export async function quotationForLoading(id: unknown): Promise<ActionResult<{ id: string; quoteNo: string; customer: string; lines: QuotationLineForLoading[] }>> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return { ok: false, error: "Invalid quotation." };
  const [{ data: q, error }, { data: items }] = await Promise.all([
    auth.supabase.from("quotations").select("id, quote_no, customer_name").eq("id", parsed.data).maybeSingle(),
    auth.supabase.from("quotation_items").select("description, remarks, unit_price, qty, unit_weight_kg, base_price, actual_weight, position").eq("quotation_id", parsed.data).order("position"),
  ]);
  if (error) return { ok: false, error: dbErrorMessage(error) };
  if (!q) return { ok: false, error: "The quotation was not found." };
  return {
    ok: true,
    data: {
      id: q.id,
      quoteNo: q.quote_no,
      customer: q.customer_name,
      lines: (items ?? [])
        .filter((i) => i.description.trim())
        .map((i) => ({
          description: i.description,
          length: i.remarks ?? "",
          price: Number(i.unit_price),
          qty: Number(i.qty),
          weight_kg: i.unit_weight_kg == null ? null : Number(i.unit_weight_kg),
          china_price: i.base_price == null ? null : Number(i.base_price),
          actual_weight: i.actual_weight ?? "",
        })),
    },
  };
}
