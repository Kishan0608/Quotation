import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authorize } from "@/lib/auth/dal";
import { existingFor, type ExistingItem } from "@/lib/inventory/merge";
import { inventoryItemSchema, MAX_IMPORT_ROWS } from "@/lib/inventory/schema";

const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * For the Excel import's preview: each row's current inventory price when it is an item already
 * there (null = there without a price), or "new". A plain request, not a server action, so it is
 * not queued behind the AI's column check (server actions of a page run one at a time; the user,
 * 2026-12-19: the "In inventory" column stayed empty). Nothing is saved.
 */
export async function POST(request: NextRequest) {
  const auth = await authorize();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: 401, headers: NO_STORE });
  const parsed = z.array(inventoryItemSchema).max(MAX_IMPORT_ROWS).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid rows." }, { status: 400, headers: NO_STORE });

  const existing: ExistingItem[] = [];
  for (let from = 0; from < 50_000; from += 1000) {
    const { data, error } = await auth.supabase.from("inventory_items").select("id, description, note, unit_price").order("created_at").order("id").range(from, from + 999);
    if (error) return NextResponse.json({ error: "Could not read the inventory." }, { status: 500, headers: NO_STORE });
    existing.push(...((data ?? []) as ExistingItem[]));
    if (!data || data.length < 1000) break;
  }
  const was = existingFor(parsed.data, existing).map((m) => (m.length ? (m[0].unit_price == null ? null : Number(m[0].unit_price)) : "new"));
  return NextResponse.json({ was }, { headers: NO_STORE });
}
