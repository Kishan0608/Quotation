import { invoiceNoFor } from "./calc";
import { DEFAULT_SERIES, loadingCode, titleWithCode } from "./code";
import { keepsChinaLengths, keptLength } from "./prices";
import { DEFAULT_DESCRIPTION, DEFAULT_FREIGHT_USD, type LoadingCharge, type LoadingContainer, type LoadingDoc, type LoadingItem } from "./types";

export const blankContainer = (date = ""): LoadingContainer => ({ date, number: "", seal: "", label: "", actual_weight: null });

/**
 * A party billed at the China price (CA, MJ, Mayank, Moti, Dubai ... on the old files): on its
 * last loading with China prices, at least 4 lines in 5 carry exactly the China price (the
 * commission is added on the invoice instead).
 */
export function billedAtChinaPrice(history: Pick<LoadingDoc, "items">[]): boolean {
  for (const l of history) {
    // A line that took the China file's price only because the client never had the item says
    // nothing about how the party is billed.
    const known = l.items.filter((i) => i.china_price != null && i.price != null && i.price_from !== "china_file");
    if (known.length < 3) continue;
    return known.filter((i) => i.price === i.china_price).length >= 0.8 * known.length;
  }
  return false;
}

/** The text the client's previous invoice had in the first words of a charge label ("CMSN", "TAX"). */
const plainLabel = (label: string) => (/\d/.test(label) ? "" : label);

/**
 * The charge lines of a new loading, from the party's last loading (the user's rule): the
 * commission and the tax as they were (% or × or amount), inland and loading / CO charges and
 * other fixed lines as they were, and the freight always as USD 3,300 × containers × today's
 * USD→RMB rate. No last loading: the same lines, empty.
 */
export function chargesFrom(last: LoadingCharge[] | null, containers: number, rate: number | null, lastContainers = containers): LoadingCharge[] {
  const prev = last ?? [];
  const find = (kind: LoadingCharge["kind"]) => prev.find((c) => c.kind === kind);
  const commission = find("commission");
  const tax = find("tax");
  const freight = find("freight");
  const out: LoadingCharge[] = [
    commission
      ? { kind: "commission", label: plainLabel(commission.label), mode: commission.mode ?? "pct", value: commission.value ?? null }
      : { kind: "commission", label: "", mode: "pct", value: null },
    { kind: "freight", label: "", usd: freight?.usd != null && freight.usd > 0 && freight.label.trim() === "" ? freight.usd : DEFAULT_FREIGHT_USD, containers: Math.max(1, containers), rate },
  ];
  const fixed = prev.filter((c) => c.kind === "inland" || c.kind === "loading" || c.kind === "other");
  if (!fixed.some((c) => c.kind === "inland")) out.push({ kind: "inland", label: "", value: null });
  if (!fixed.some((c) => c.kind === "loading")) out.push({ kind: "loading", label: "", value: null });
  // Inland and loading go by the containers: 9000 for 2 is 4500 for 1 (the user's rule).
  const perCont = (c: LoadingCharge) => (c.kind !== "other" && c.value != null && lastContainers > 0 ? Math.round(((c.value * containers) / lastContainers) * 100) / 100 : (c.value ?? null));
  out.push(...fixed.map((c) => ({ kind: c.kind, label: c.label, value: perCont(c) })));
  out.push(tax ? { kind: "tax", label: plainLabel(tax.label), mode: tax.mode ?? "pct", value: tax.value ?? null } : { kind: "tax", label: "", mode: "pct", value: null });
  return out;
}

/** "1ST", "2ND", "3RD", "4TH", "52ND"... */
export function ordinal(n: number): string {
  const mod100 = n % 100;
  const suffix = mod100 >= 11 && mod100 <= 13 ? "TH" : ({ 1: "ST", 2: "ND", 3: "RD" } as Record<number, string>)[n % 10] ?? "TH";
  return `${n}${suffix}`;
}

/** Extracts the party's shipment count from a title ("FPP258 DEEPAK 3TH SHIPMENT" -> 3), else null. */
export function shipmentOrdinal(title: string): number | null {
  const t = title.replace(/^\s*[A-Za-z][A-Za-z-]{0,19}\s?\d{1,6}(?![0-9A-Za-z])\s*/, "").trim();
  const m = t.match(/(\d{1,5})\s*(?:ST|ND|RD|TH)?\s*(?:SHIPMENT|SHIP\b)/i) ?? t.match(/\b(\d{1,5})\s*(?:ST|ND|RD|TH)\b/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * "FPP291 DEEPAK 4TH SHIPMENT" from the last title "FPP258 DEEPAK 3TH SHIPMENT": this loading's name
 * (`code`, or FPP + a number) and the party's next shipment count (`partyNextNo` when known).
 */
export function nextTitle(lastTitle: string, code: string | number, partyNextNo?: number): string {
  const name = typeof code === "number" ? `${DEFAULT_SERIES}${code}` : code;
  const t = lastTitle.replace(/[（(]\s*LOADING[^)）]*[)）]?\s*$/i, "").trim();
  if (!t) return name;
  const withNo = titleWithCode(t, name);
  const shipRe = /(\d+)\s*(ST|ND|RD|TH)(\s+SHIP)/i;
  if (shipRe.test(withNo)) {
    return withNo.replace(shipRe, (_, n: string, _s: string, rest: string) => {
      const next = Math.max(Number(n) + 1, partyNextNo ?? 0);
      return `${ordinal(next)}${rest}`;
    });
  }
  const bare = withNo.replace(/^\s*[A-Za-z][A-Za-z-]{0,19}\s?\d{1,6}\s*/, "").trim();
  if (partyNextNo && partyNextNo > 1 && bare) return `${withNo} ${ordinal(partyNextNo)} SHIPMENT`;
  return withNo;
}

/** The basic details a new loading for this party starts with. */
export function newLoading(opts: { loadingNo: number; series?: string; date: string; party?: string; last?: LoadingDoc | null; partyNextNo?: number; rate: number | null }): LoadingDoc {
  const { loadingNo, date, last, partyNextNo, rate } = opts;
  const series = opts.series ?? DEFAULT_SERIES;
  return {
    loading_no: loadingNo,
    series,
    title: last ? nextTitle(last.title, loadingCode({ series, loading_no: loadingNo }), partyNextNo) : loadingCode({ series, loading_no: loadingNo }),
    party: opts.party ?? last?.party ?? "",
    loading_date: date,
    customer_name: last?.customer_name ?? "",
    // The client block / shipping line of Sheet1 come only from this loading's own file (the user:
    // not taken from the last loading, 2026-12-05; shown as the uploaded file has them, 2026-12-07).
    client_info: "",
    client_info_2: "",
    shipping_line: "",
    container_type: "",
    consignee: last?.consignee ?? "",
    invoice_no: invoiceNoFor(loadingNo, date),
    invoice_date: null,
    bl_no: "",
    payment_term: last?.payment_term ?? "",
    terms: last?.terms ?? "",
    shipped_per: last?.shipped_per ?? "",
    notify: last?.notify || "AS ABOVE",
    description: last?.description || DEFAULT_DESCRIPTION,
    currency: "RMB",
    usd_rate: rate,
    usd_amount: null,
    items_total_override: null,
    quotation_id: null,
    items: [],
    containers: [blankContainer(date)],
    charges: chargesFrom(last?.currency === "RMB" ? last.charges : null, 1, rate),
  };
}

/** The details of the party's last loading put on this loading (after the party is picked). */
export function withPartyDetails(doc: LoadingDoc, last: LoadingDoc, partyNextNo?: number): LoadingDoc {
  return {
    ...doc,
    party: last.party,
    title: doc.title && doc.title !== loadingCode(doc) ? doc.title : nextTitle(last.title, loadingCode(doc), partyNextNo),
    customer_name: doc.customer_name || last.customer_name,
    // Sheet1's client block is this loading's own (from its file), never the last loading's.
    consignee: last.consignee || doc.consignee,
    payment_term: last.payment_term || doc.payment_term,
    terms: last.terms || doc.terms,
    shipped_per: last.shipped_per || doc.shipped_per,
    notify: last.notify || doc.notify,
    description: last.description || doc.description,
    charges: chargesFrom(last.currency === "RMB" ? last.charges : null, Math.max(1, doc.containers.length), doc.charges.find((c) => c.kind === "freight")?.rate ?? doc.usd_rate, Math.max(1, last.containers.length)),
  };
}

/** Lengths as this party gets them: COMMERCIAL / ISS, or the China lengths as they are (标准 as ISS). */
export function lengthsFor(items: (LoadingItem & { sheetLength?: string })[], lastItems: LoadingItem[] | null): LoadingItem[] {
  const keep = lastItems ? keepsChinaLengths(lastItems) : false;
  return items.map(({ sheetLength, ...i }) => (keep && sheetLength != null ? { ...i, length: keptLength(sheetLength) } : i));
}

/** The client mark in a loading title: "FPP258 DEEPAK 3TH SHIPMENT" -> "DEEPAK", "FPP289 CA(T) 57TH ..." -> "CAT". */
export function titleCode(title: string): string {
  // Without the loading's name in front (FPP258, or another series).
  const t = title.toUpperCase().replace(/^\s*[A-Z][A-Z-]{0,19}\s?\d{1,6}(?![0-9A-Z])\s*/, "");
  const head = t.split(/\s\d+\s*(?:ST|ND|RD|TH)\b|\s*SHIPMENT|[（(]\s*LOADING/)[0] ?? "";
  return head.replace(/[^A-Z0-9]/g, "");
}

/** Clean mark words from a title: "FPP290 BALAJI 5TH SHIPMENT" -> ["BALAJI"]. */
export function titleMarkWords(title: string): string[] {
  const t = title
    .toUpperCase()
    .replace(/^\s*[A-Z][A-Z-]{0,19}\s?\d{1,6}(?![0-9A-Z])\s*/, "")
    .split(/\s\d+\s*(?:ST|ND|RD|TH)\b|\s*SHIPMENT|[（(]\s*LOADING/)[0] ?? "";
  return t
    .replace(/[^A-Z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

/**
 * The party of an uploaded China file: the newest loading with the same mark in its title (of
 * those, the newest with the file's client, when there is one), else a matching saved party name,
 * else one whose mark starts the same way, else the only party with this client name.
 */
export function guessParty(rows: { party: string; title: string; customer_name: string }[], title: string, customerName: string): string | null {
  const code = titleCode(title);
  const name = customerName.trim().toLowerCase();
  if (code) {
    // Two parties can share a mark: "FPP295 KA 12TH SHIPMENT" is KA(CHENNAI) for SKF IRON (party
    // KACHENNAI), while FPP247 "KA 10TH SHIPMENT" is S.K & SONS (party KA). The file's client decides.
    const same = rows.filter((r) => r.party && titleCode(r.title) === code);
    const sameClient = name ? same.find((r) => r.customer_name.trim().toLowerCase() === name) : undefined;
    if (same.length) return (sameClient ?? same[0]).party;
    const byParty = rows.find((r) => {
      if (!r.party) return false;
      const pCode = r.party.toUpperCase().replace(/[^A-Z0-9]/g, "");
      const pWords = r.party.toUpperCase().replace(/[^A-Z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
      return pCode === code || (code.length >= 3 && pWords.includes(code));
    });
    if (byParty) return byParty.party;
    const near = rows.find((r) => {
      const c = titleCode(r.title);
      return r.party && c.length >= 2 && (c.startsWith(code) || code.startsWith(c));
    });
    if (near) return near.party;
  }
  if (name) {
    const parties = new Set(rows.filter((r) => r.customer_name.trim().toLowerCase() === name).map((r) => r.party));
    if (parties.size === 1) return [...parties][0];
  }
  return null;
}
