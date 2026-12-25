import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { requireUser } from "@/lib/auth/dal";
import { dbErrorMessage } from "@/lib/data/errors";
import { getLoading, listParties } from "@/lib/data/loadings";
import { listShippingCompanies } from "@/lib/data/shipping-companies";
import { createClient } from "@/lib/supabase/server";
import { uuidSchema } from "@/lib/validation";
import { LoadingEditor } from "../loading-editor";

export const metadata: Metadata = { title: "Loading" };

export default async function LoadingPage({ params }: PageProps<"/loadings/[id]">) {
  const id = uuidSchema.safeParse((await params).id);
  if (!id.success) notFound();
  const supabase = await createClient();
  const [, { loading, error }, { parties }, { rows: companies }] = await Promise.all([requireUser(), getLoading(supabase, id.data), listParties(supabase), listShippingCompanies(supabase)]);
  if (error) {
    return (
      <>
        <PageHeader title="Loading" />
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{dbErrorMessage(error, "Could not load the loading.")}</p>
      </>
    );
  }
  if (!loading) notFound();
  return (
    <LoadingEditor
      // One editor per loading: a save (also the automatic one) leaves it as it is on the screen.
      key={loading.id}
      id={loading.id}
      initial={loading.doc}
      verifiedAt={loading.verifiedAt}
      parties={parties.map(({ party: p, title, customer_name, consignee }) => ({ party: p, title, customer_name, consignee }))}
      companies={companies.map(({ id: cid, name, address }) => ({ id: cid, name, address }))}
    />
  );
}
