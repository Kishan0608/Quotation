import type { PickerItem } from "../inventory/types";
import { clientLength, itemKey } from "./prices";
import type { LoadingItem } from "./types";

type Stock = Pick<PickerItem, "description" | "note" | "weight_kg" | "actual_weight">;

/**
 * Finds the inventory item matching a manually typed description (and optional length).
 * Matches case/space-insensitively via `itemKey`, preferring a length variant when `length` is given.
 */
export function findStockItem<T extends Pick<PickerItem, "description" | "note" | "weight_kg" | "unit_price">>(
  description: string,
  length: string,
  stock: T[],
  exactLengthOnly = false,
): T | null {
  const baseKey = itemKey(description);
  if (!baseKey) return null;
  const matches = stock.filter((s) => itemKey(s.description) === baseKey);
  if (!matches.length) return null;

  const wantLen = length.trim().toUpperCase();
  if (wantLen) {
    const fullKey = itemKey(description, length);
    const byKey = fullKey !== baseKey ? matches.filter((s) => itemKey(s.description, s.note ?? "") === fullKey) : [];
    const byLen = byKey.length
      ? byKey
      : matches.filter((s) => {
          const note = (s.note ?? "").trim().toUpperCase();
          return note === wantLen || clientLength(s.note ?? "").toUpperCase() === wantLen;
        });
    if (byLen.length) return byLen[0];
    if (exactLengthOnly) return null;
  }

  const exactDesc = description.trim().toUpperCase();
  return (
    matches.find((s) => s.description.trim().toUpperCase() === exactDesc && s.unit_price != null && s.weight_kg != null) ??
    matches.find((s) => s.description.trim().toUpperCase() === exactDesc) ??
    matches.find((s) => s.unit_price != null && s.weight_kg != null) ??
    matches[0]
  );
}

/**
 * The ACTUAL THICKNESS of a line (the user's rule): its own when it has one (from the China file or
 * the old loading file), else the inventory's for the same item. When the inventory has the item in
 * several versions (440MM / Standard ...), the one with the line's weight; else the first with a
 * thickness.
 */
export function thicknessFrom(item: Pick<LoadingItem, "description" | "length" | "weight_kg">, stock: Stock[]): string | null {
  if (!item.description.trim()) return null;
  const key = itemKey(item.description, item.length);
  const same = stock.filter((s) => s.actual_weight?.trim() && itemKey(s.description, s.note ?? "") === key);
  if (!same.length) return null;
  const byWeight = item.weight_kg != null ? same.find((s) => s.weight_kg != null && Math.abs(s.weight_kg - item.weight_kg!) < 0.005) : undefined;
  return (byWeight ?? same[0]).actual_weight!.trim();
}

/** The lines with an empty thickness filled from the inventory (the same array when nothing changes). */
export function fillThickness<T extends LoadingItem>(items: T[], stock: Stock[]): T[] {
  let changed = false;
  const out = items.map((i) => {
    if (i.actual_weight.trim()) return i;
    const t = thicknessFrom(i, stock);
    if (!t) return i;
    changed = true;
    return { ...i, actual_weight: t };
  });
  return changed ? out : items;
}
