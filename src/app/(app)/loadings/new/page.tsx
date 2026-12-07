import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/page-header";
import { requireUser } from "@/lib/auth/dal";
import { dbErrorMessage } from "@/lib/data/errors";
import { listParties, loadingSummary } from "@/lib/data/loadings";
import { todayISO } from "@/lib/format";
import { newLoading } from "@/lib/loading/defaults";
import { createClient } from "@/lib/supabase/server";
import { LoadingEditor } from "../loading-editor";

export const metadata: Metadata = { title: "New loading" };

export default async function NewLoadingPage() {
  const supabase = await createClient();
  const [, { parties, error }, summary] = await Promise.all([requireUser(), listParties(supabase), loadingSummary(supabase)]);
  if (error) {
    return (
      <>
        <PageHeader title="New loading" />
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{dbErrorMessage(error, "Could not start a loading.")}</p>
      </>
    );
  }
  const doc = newLoading({ loadingNo: summary.nextNo, date: todayISO(), rate: null });
  return (
    <LoadingEditor
      id={null}
      initial={doc}
      parties={parties.map(({ party, title, customer_name, consignee }) => ({ party, title, customer_name, consignee }))}
      stats={{ totalLoadings: summary.totalLoadings, totalContainers: summary.totalContainers }}
    />
  );
}
