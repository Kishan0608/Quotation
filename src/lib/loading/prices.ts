import type { LoadingItem } from "./types";

const CJK = /[　-〿㐀-鿿]/;
const WIDE: Record<string, string> = { "（": "(", "）": ")", "＂": '"', "″": '"', "”": '"', "“": '"', "’’": '"', "''": '"', "＃": "#", "：": ":", "，": ",", "×": "X", "＊": "*", "*": "X" };

/**
 * The same item on two sheets: the name without spaces, Chinese notes ("(最薄厚度不低于9.4MM)",
 * "做标记") or a measured wall in brackets ("(4.8-5.0MM)"), plus CONCENTRIC / ECCENTRIC for
 * reducers (the two kinds have their own prices).
 */
export function itemKey(description: string, length = ""): string {
  let s = description.toUpperCase();
  for (const [from, to] of Object.entries(WIDE)) s = s.split(from).join(to);
  s = s.replace(/\(([^()]*)\)/g, (all, inner: string) => (CJK.test(inner) || /^\s*[\d.]+\s*-\s*[\d.,]+\s*MM\s*$/.test(inner) ? "" : all));
  s = s.replace(new RegExp(CJK.source, "g"), "").replace(/\s+/g, "");
  const kind = /ECCENTRIC/i.test(length) ? "|ECC" : /CONCENTRIC/i.test(length) ? "|CON" : "";
  return s + kind;
}

/** A length in mm, or a range of them: "1750MM", "100-150MM", "100MM-150MM", "100 ~ 150 mm". */
const MM_LENGTH = /^\d+(?:\.\d+)?\s*(?:MM)?(?:\s*[-~–—～〜]\s*\d+(?:\.\d+)?\s*(?:MM)?)?\s*$/i;
/** Chinese (or full-width) characters anywhere in the text. */
const CHINESE = /[　-〿㐀-鿿豈-﫿＀-￯]/;

/**
 * The LENGTH the client sees (the user's rule): a length in mm or a range of them ("1750MM",
 * "100-150MM") is COMMERCIAL, Chinese text (标准 = standard) or "Standard" is ISS, anything else
 * (CAP, TEE, CONCENTRIC, Q235 ...) stays as written. This is how the old loadings were written.
 */
export function clientLength(chinaLength: string): string {
  const t = chinaLength.trim();
  if (/MM\s*$/i.test(t) && MM_LENGTH.test(t)) return "COMMERCIAL";
  if (CHINESE.test(t) || /^(?:standard|std)(?:\s+length)?$/i.test(t)) return "ISS";
  return t;
}

/** A client that got the China lengths as they are last time ("440MM", not COMMERCIAL). */
export const keepsChinaLengths = (lastItems: Pick<LoadingItem, "length">[]) => {
  const mm = lastItems.filter((i) => /^\d+(\.\d+)?\s*MM$/i.test(i.length.trim())).length;
  const commercial = lastItems.filter((i) => /^(COMMERCIAL|ISS)$/i.test(i.length.trim())).length;
  return mm > commercial;
};

export type PriceEntry = { price: number; ref: string };
export type PriceBook = Map<string, PriceEntry>;

/** Prices by item from sheets given newest first: the newest sheet's price of an item wins. */
export function priceBook(sheets: { ref: string; items: { description: string; length?: string | null; price: number | null }[] }[]): PriceBook {
  const book: PriceBook = new Map();
  for (const sheet of sheets) {
    for (const i of sheet.items) {
      if (i.price == null || !(i.price > 0)) continue;
      const key = itemKey(i.description, i.length ?? "");
      if (!book.has(key)) book.set(key, { price: i.price, ref: sheet.ref });
    }
  }
  return book;
}

/**
 * The client's price for each line (the user's rule): the price this client was given last time
 * for the item; an item the client never had takes the quotation's price; without either the
 * price stays empty and the line is red. A party billed at the China price (`chinaPrice`) gets
 * the China file's price. Prices typed on the loading are never replaced.
 */
export function applyClientPrices(items: LoadingItem[], books: { last: PriceBook; quotation: PriceBook }, chinaPrice = false): LoadingItem[] {
  return items.map((i) => {
    if (i.price_from === "typed") return i;
    if (chinaPrice && i.china_price != null) return { ...i, price: i.china_price, price_from: "china", price_ref: undefined };
    const key = itemKey(i.description, i.length);
    const last = books.last.get(key);
    if (last) return { ...i, price: last.price, price_from: "last", price_ref: last.ref };
    const quoted = books.quotation.get(key);
    if (quoted) return { ...i, price: quoted.price, price_from: "quotation", price_ref: quoted.ref };
    return { ...i, price: null, price_from: "none", price_ref: undefined };
  });
}
