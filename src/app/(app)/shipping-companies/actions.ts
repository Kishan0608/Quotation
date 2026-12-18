"use server";

import { revalidatePath } from "next/cache";
import { authorize, type ActionResult } from "@/lib/auth/dal";
import { dbErrorMessage } from "@/lib/data/errors";
import { shippingCompanySchema } from "@/lib/shipping/schema";
import type { ShippingCompanyRow } from "@/lib/supabase/database.types";
import { fieldErrors, uuidSchema } from "@/lib/validation";

const done = () => {
  revalidatePath("/shipping-companies");
  revalidatePath("/loadings", "layout");
};

const duplicateName = (error: { code?: string } | null) => error?.code === "23505";
const DUPLICATE = "A shipping company with this name is already saved.";
/** The table is made by migration 20261218000001_shipping_companies.sql. */
const missing = (error: { code?: string } | null) => error?.code === "42P01" || error?.code === "PGRST205";
const NOT_SET_UP = "Shipping companies are not set up yet: run the migration 20261218000001_shipping_companies.sql in Supabase.";

const failed = (error: { code?: string; message?: string }) =>
  ({ ok: false, error: missing(error) ? NOT_SET_UP : duplicateName(error) ? DUPLICATE : dbErrorMessage(error), ...(duplicateName(error) ? { fieldErrors: { name: DUPLICATE } } : {}) }) as const;

export async function createShippingCompany(input: unknown): Promise<ActionResult<ShippingCompanyRow>> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  const parsed = shippingCompanySchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Please fix the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  const { data, error } = await auth.supabase.from("shipping_companies").insert(parsed.data).select("*").single();
  if (error) return failed(error);
  done();
  return { ok: true, data, message: "Shipping company saved." };
}

export async function updateShippingCompany(id: unknown, input: unknown): Promise<ActionResult<ShippingCompanyRow>> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  const companyId = uuidSchema.safeParse(id);
  if (!companyId.success) return { ok: false, error: "Invalid shipping company." };
  const parsed = shippingCompanySchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Please fix the highlighted fields.", fieldErrors: fieldErrors(parsed.error) };
  const { data, error } = await auth.supabase.from("shipping_companies").update(parsed.data).eq("id", companyId.data).select("*").maybeSingle();
  if (error) return failed(error);
  if (!data) return { ok: false, error: "The shipping company was not found." };
  done();
  return { ok: true, data, message: "Shipping company updated." };
}

export async function deleteShippingCompany(id: unknown): Promise<ActionResult<{ deleted: number }>> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  const companyId = uuidSchema.safeParse(id);
  if (!companyId.success) return { ok: false, error: "Invalid shipping company." };
  const { data, error } = await auth.supabase.from("shipping_companies").delete().eq("id", companyId.data).select("id");
  if (error) return failed(error);
  done();
  return { ok: true, data: { deleted: data?.length ?? 0 }, message: "Shipping company deleted." };
}
