"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authorize, type ActionResult } from "@/lib/auth/dal";
import { dbErrorMessage } from "@/lib/data/errors";
import { customerPriceHistory, type CustomerPriceHistory } from "@/lib/data/quotations";
import { saveQuotationSchema } from "@/lib/quotation/schema";
import { firstError, uuidSchema } from "@/lib/validation";

export async function saveQuotation(input: unknown): Promise<ActionResult<{ id: string; quoteNo: string }>> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  const parsed = saveQuotationSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstError(parsed.error) };

  const { id, header, lines } = parsed.data;
  const { data, error } = await auth.supabase.rpc("save_quotation", {
    p_id: id,
    p_header: header,
    p_items: lines,
  });
  if (error || !data) return { ok: false, error: dbErrorMessage(error, "Could not save the quotation.") };

  revalidatePath("/quotations");
  revalidatePath("/dashboard");
  revalidatePath(`/quotations/${data.id}`);
  return { ok: true, data: { id: data.id, quoteNo: data.quote_no }, message: `Quotation ${data.quote_no} saved.` };
}

export async function deleteQuotation(id: unknown): Promise<ActionResult> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  const parsedId = uuidSchema.safeParse(id);
  if (!parsedId.success) return { ok: false, error: "Invalid quotation." };

  const { data, error } = await auth.supabase.from("quotations").delete().eq("id", parsedId.data).select("quote_no").maybeSingle();
  if (error) return { ok: false, error: dbErrorMessage(error) };
  if (!data) return { ok: false, error: "You can only delete quotations you created." };
  revalidatePath("/quotations");
  revalidatePath("/dashboard");
  return { ok: true, data: undefined, message: `Quotation ${data.quote_no} deleted.` };
}

export async function loadCustomerPriceHistory(input: unknown): Promise<ActionResult<CustomerPriceHistory>> {
  const auth = await authorize();
  if (!auth.ok) return auth;
  const parsed = z
    .object({
      companies: z.array(z.string().trim().max(200)).max(6),
      party: z.string().trim().max(120).nullable().optional(),
      contactPerson: z.string().trim().max(120).optional().default(""),
      exceptId: uuidSchema.nullable().optional(),
      exceptLoadingId: uuidSchema.nullable().optional(),
      beforeLoadingNo: z.number().int().positive().nullable().optional(),
      onOrBefore: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    })
    .safeParse(input);
  if (!parsed.success) return { ok: true, data: { quotes: [], loadings: [] } };
  const { exceptId, ...rest } = parsed.data;
  let data: CustomerPriceHistory;
  try {
    data = await customerPriceHistory(auth.supabase, { ...rest, exceptQuotationId: exceptId ?? null });
  } catch (e) {
    console.error(e);
    return { ok: false, error: "Could not read the previous prices." };
  }
  return { ok: true, data };
}
