import type { LoadingItem } from "./types";

const CJK = /[　-〿㐀-鿿]/;
const WIDE: Record<string, string> = { "（": "(", "）": ")", "＂": '"', "″": '"', "”": '"', "“": '"', "’’": '"', "''": '"', "＃": "#", "：": ":", "，": ",", "×": "X", "＊": "*", "*": "X" };

/** Seamless in any spelling, as one word: 纯无缝 (pure seamless) / 无缝 / SEAMLESS = SMLS. */
const SEAMLESS_WORDS: [RegExp, string][] = [
  [/半无缝|SEMI\s*-?\s*(?:SMLS|SEAMLESS)/g, " SEMI-SMLS "],
  [/非无缝|NOT\s*-?\s*(?:SMLS|SEAMLESS)|NON\s*-?\s*(?:SMLS|SEAMLESS)/g, " NOT-SMLS "],
  [/纯?无缝|SEAMLESS/g, " SMLS "],
];

/**
 * The same item on two sheets: the name without spaces or brackets, Chinese notes ("(最薄厚度不低于
 * 9.4MM)", "做标记") or a measured wall in brackets ("(4.8-5.0MM)"), plus CONCENTRIC / ECCENTRIC for
 * reducers (the two kinds have their own prices). Seamless stays in it in every spelling
 * ("2"XSCH40（SMLS）" = "2"XSCH40 SMLS" = "2"XSCH40 无缝", never the plain 2"XSCH40).
 */
export function itemKey(description: string, length = ""): string {
  let s = description.toUpperCase();
  for (const [from, to] of Object.entries(WIDE)) s = s.split(from).join(to);
  for (const [re, to] of SEAMLESS_WORDS) s = s.replace(re, to);
  // A Chinese note in brackets goes, but seamless said in it stays.
  s = s.replace(/\(([^()]*)\)/g, (all, inner: string) =>
    CJK.test(inner) || /^\s*[\d.]+\s*-\s*[\d.,]+\s*MM\s*$/.test(inner) ? (inner.match(/(?:SEMI-|NOT-)?SMLS/)?.[0] ?? "") : all,
  );
  s = s.replace(new RegExp(CJK.source, "g"), "").replace(/[\s()]+/g, "");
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
  return keptLength(t);
}

/**
 * The LENGTH for a client who keeps the China lengths (the user's rule, 2026-12-12: no Chinese on
 * new data): "440MM" stays, but Chinese text (标准 = standard) or "Standard" is ISS.
 */
export function keptLength(chinaLength: string): string {
  const t = chinaLength.trim();
  if (MM_LENGTH.test(t)) return t; // "100～150MM": the full-width ～ is no Chinese word
  return CHINESE.test(t) || /^(?:standard|std)(?:\s+length)?$/i.test(t) ? "ISS" : t;
}

/**
 * A client that got the China lengths as they are last time ("440MM", not COMMERCIAL). ISS does not
 * count against it: those clients get ISS for 标准 too now.
 */
export const keepsChinaLengths = (lastItems: Pick<LoadingItem, "length">[]) => {
  const mm = lastItems.filter((i) => /^\d+(\.\d+)?\s*MM$/i.test(i.length.trim())).length;
  const commercial = lastItems.filter((i) => /^COMMERCIAL$/i.test(i.length.trim())).length;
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
 * The client's price for each line (the user's rule, 2026-12-08: "every price comes from the Excel
 * I upload, from nowhere else"): the uploaded China file's own price (its RMB/PCS); a line the file
 * gives no price takes the uploaded quotation's (`quotation`: only files uploaded on this loading);
 * without that too the price stays empty and the line is red. Never the party's earlier loadings,
 * the saved quotations or the inventory for a file's line: those only show beside Sheet1 (Prev.
 * Loading / Prev. Quote). Prices typed on the loading are never replaced.
 * `stock`: the lines typed or picked from the inventory (no file of their own): the uploaded
 * quotation's price, else the inventory's (their china_price, "China price").
 */
export function applyClientPrices(items: LoadingItem[], quotation: PriceBook, stock?: ReadonlySet<number>): LoadingItem[] {
  return items.map((i, k) => {
    if (i.price_from === "typed") return i;
    const own = i.china_price != null && i.china_price > 0 ? i.china_price : null;
    const quoted = quotation.get(itemKey(i.description, i.length));
    const fromQuote = quoted ? { ...i, price: quoted.price, price_from: "quotation" as const, price_ref: quoted.ref } : null;
    const none = { ...i, price: null, price_from: "none" as const, price_ref: undefined };
    if (stock?.has(k)) return fromQuote ?? (own != null ? { ...i, price: own, price_from: "china" as const, price_ref: undefined } : none);
    // A line priced from the inventory earlier keeps saying so ("china"); a file's line is "china_file".
    if (own != null) return { ...i, price: own, price_from: i.price_from === "china" ? "china" : "china_file", price_ref: undefined };
    return fromQuote ?? none;
  });
}
