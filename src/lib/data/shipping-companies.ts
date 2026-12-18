import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, ShippingCompanyRow } from "@/lib/supabase/database.types";

type Client = SupabaseClient<Database>;

/** Every shipping company, by name (there are only a few). */
export async function listShippingCompanies(supabase: Client) {
  const { data, error } = await supabase.from("shipping_companies").select("*").order("name").order("id").limit(500);
  return { rows: (data ?? []) as ShippingCompanyRow[], error };
}
