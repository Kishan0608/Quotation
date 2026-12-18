import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/page-header";
import { dbErrorMessage } from "@/lib/data/errors";
import { listShippingCompanies } from "@/lib/data/shipping-companies";
import { createClient } from "@/lib/supabase/server";
import { ShippingCompaniesView } from "./shipping-companies-view";

export const metadata: Metadata = { title: "Shipping companies" };

export default async function ShippingCompaniesPage() {
  const supabase = await createClient();
  const list = await listShippingCompanies(supabase);
  const missing = list.error?.code === "42P01" || list.error?.code === "PGRST205";
  const loadError = list.error
    ? missing
      ? "Shipping companies are not set up yet: run the migration supabase/migrations/20261218000001_shipping_companies.sql in Supabase, then reload."
      : dbErrorMessage(list.error, "Could not load the shipping companies.")
    : null;
  return (
    <>
      <PageHeader title="Shipping companies" description="The companies your containers are shipped with. The one picked on a loading heads its Performa, ACT INV, INVOICE and Packing List." />
      <ShippingCompaniesView rows={list.rows} loadError={loadError} />
    </>
  );
}
