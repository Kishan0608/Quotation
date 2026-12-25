/**
 * Whether a saved quotation is for the client of a loading (the user, 2026-12-25: Prev. Quote and
 * Prev. Loading must be accurate, and empty when there is nothing certain). Whole names are compared,
 * never single words: "MANOJ JAIN" (S.K & SONS) and "VEDANT JAIN" (VVS) are two clients.
 */
const LEGAL = new Set(["PVT", "PRIVATE", "LTD", "LIMITED", "LLP", "CO", "COMPANY", "INDIA", "THE"]);
/** Words many of the companies have: sharing one says nothing. */
const COMMON = new Set(["PIPE", "TUBE", "STEEL", "METAL", "FITTING", "PRODUCT", "FLANGE", "INDUSTRY", "INDUSTRIE", "INDUSTRIAL", "ENTERPRISE", "TRADE", "TRADER", "TRADING", "GLOBAL", "ENGINEERING", "WORK", "CORPORATION", "UDYOG", "IMPEX", "SON", "STORE", "GENERAL", "IRON", "FORGE", "FORGING"]);

const words = (t: string) =>
  t
    .toUpperCase()
    .replace(/^\s*(?:COMPANY|CUSTOMER|CLIENT)\s+NAME\s*[:：]/, "")
    .replace(/\bUDHYOG\b/g, "UDYOG")
    .split(/[^A-Z0-9]+/)
    .filter((w) => w && !LEGAL.has(w))
    .map((w) => (w.length > 3 ? w.replace(/S$/, "") : w));

/** The importer several parties buy through (SKF IRON AND MINING): its name does not say which client it is. */
const isImporter = (t: string) => /^\s*SKF\s+IRON\b/i.test(t) || /^\s*SKF\s*$/i.test(t);

/** One letter missing, added or different ("CALCUTTA" / "CULCUTTA"). */
function oneLetterOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}

export function sameClientCompany(a: string, b: string): boolean {
  if (isImporter(a) || isImporter(b)) return false;
  const [wa, wb] = [words(a), words(b)];
  const [ka, kb] = [wa.join(""), wb.join("")];
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  if (Math.min(ka.length, kb.length) >= 8 && oneLetterOff(ka, kb)) return true;
  // "MAYANK STEEL" is "Mayank Steel Tube Corporation".
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  return short.length >= 2 && short[0].length >= 4 && !COMMON.has(short[0]) && short.every((w, i) => w === long[i]);
}

const TITLES = new Set(["JI", "SIR", "BHAI", "BHAIYA", "MR"]);
const plain = (t: string) => t.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** "MOTI RAM JI" -> MOTI, RAM; "VEDANTJI" -> VEDANT; "CN3NAVIN" -> NAVIN. */
const personWords = (t: string) =>
  t
    .toUpperCase()
    .replace(/^\s*CN\d+\s*#?\s*/, "")
    .split(/[^A-Z0-9]+/)
    .filter((w) => w && !TITLES.has(w))
    .map((w) => w.replace(/^(.{3,}?)(?:JI|BHAIYA|BHAI)$/, "$1"));
const personKeys = (t: string) => [plain(t), plain(t.replace(/^\s*CN\d+\s*#?\s*/i, "")), personWords(t).join("")].filter((k) => k.length >= 2);

export type Client = { companies: string[]; party?: string | null };
export type QuoteOf = { customer_name: string | null; contact_person?: string | null };

export function isClientsQuote(q: QuoteOf, client: Client): boolean {
  const name = q.customer_name ?? "";
  const contact = q.contact_person ?? "";
  if (client.companies.some((c) => sameClientCompany(c, name))) return true;
  const party = client.party?.trim() ?? "";
  if (!party) return false;
  // The party is the quotation's customer or contact by name ("NARAYANI / BHAVYA ...", "MOTI RAM JI").
  const mine = new Set(personKeys(party));
  if ([...name.split("/"), ...contact.split("/")].some((n) => personKeys(n).some((k) => mine.has(k)))) return true;
  // The contact's first name, and a word of its own in both company names ("VVS METAL" / "VVS MATELS").
  const [first] = personWords(party);
  if (!first || first.length < 3 || personWords(contact)[0] !== first) return false;
  const own = new Set(words(name).filter((w) => w.length >= 3 && !COMMON.has(w)));
  return client.companies.some((c) => !isImporter(c) && words(c).some((w) => own.has(w)));
}

/** The same party however it is spaced: "BALAJI (KOL)" = "BALAJIKOL". */
export const sameParty = (a: string | null | undefined, b: string | null | undefined) => plain(a ?? "").length >= 2 && plain(a ?? "") === plain(b ?? "");
