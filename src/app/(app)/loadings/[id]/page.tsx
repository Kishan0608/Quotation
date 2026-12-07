import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { requireUser } from "@/lib/auth/dal";
import { dbErrorMessage } from "@/lib/data/errors";
import { getLoading, listParties, loadingSummary, partyShipmentStats } from "@/lib/data/loadings";
import { shipmentOrdinal } from "@/lib/loading/defaults";
import { createClient } from "@/lib/supabase/server";
import { uuidSchema } from "@/lib/validation";
import { LoadingEditor } from "../loading-editor";

export const metadata: Metadata = { title: "Loading" };

export default async function LoadingPage({ params }: PageProps<"/loadings/[id]">) {
  const id = uuidSchema.safeParse((await params).id);
  if (!id.success) notFound();
  const supabase = await createClient();
  const [, { loading, error }, { parties }, summary] = await Promise.all([requireUser(), getLoading(supabase, id.data), listParties(supabase), loadingSummary(supabase)]);
  if (error) {
    return (
      <>
        <PageHeader title="Loading" />
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{dbErrorMessage(error, "Could not load the loading.")}</p>
      </>
    );
  }
  if (!loading) notFound();
  const party = loading.doc.party.trim();
  const partyStats = party ? await partyShipmentStats(supabase, party, loading.id) : null;
  const partyNo = shipmentOrdinal(loading.doc.title) ?? (partyStats ? partyStats.count + 1 : null);
  return (
    <LoadingEditor
      key={loading.updatedAt}
      id={loading.id}
      initial={loading.doc}
      parties={parties.map(({ party: p, title, customer_name, consignee }) => ({ party: p, title, customer_name, consignee }))}
      stats={{ totalLoadings: summary.totalLoadings, totalContainers: summary.totalContainers, partyNo }}
    />
  );
}
