import type { LoadingItem } from "./types";

/** An item with a key that stays with its row on the sheet while the loading is edited. */
export type KeyedItem = LoadingItem & { key: string };

/** Where the price came from (shown next to the formula bar on Sheet1). */
export function priceFromText(i: Pick<LoadingItem, "price_from" | "price_ref" | "price" | "description">): string {
  if (!i.description.trim()) return "";
  switch (i.price_from) {
    case "last":
      return `Last given${i.price_ref ? ` · ${i.price_ref}` : ""}`;
    case "china":
      return "China price";
    case "china_file":
      return "Uploaded China file's price";
    case "quotation":
      return `Quotation${i.price_ref ? ` · ${i.price_ref}` : ""}`;
    case "file":
      return `Uploaded file${i.price_ref ? ` · ${i.price_ref}` : ""}`;
    case "typed":
      return i.price == null ? "NO PRICE" : "Typed";
    case "none":
      return "NO PRICE";
    default:
      return i.price == null ? "NO PRICE" : "";
  }
}

export const needsPrice = (i: Pick<LoadingItem, "price" | "price_from" | "description">) => i.description.trim() !== "" && (i.price == null || i.price_from === "none");

/** A row with nothing in it (kept while editing, left out when saved). */
export const isBlankItem = (i: LoadingItem) => !i.description.trim() && i.qty == null && i.price == null && i.weight_kg == null && !i.length.trim();
