import type { Metadata } from "next";
import { Truck } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { LiveRefresh } from "@/components/live-refresh";
import { PageHeader } from "@/components/ui/page-header";
import { requireUser } from "@/lib/auth/dal";
import { dbErrorMessage } from "@/lib/data/errors";
import { listLoadings, loadingSummary, parseLoadingFilters } from "@/lib/data/loadings";
import { pageOrLast } from "@/lib/data/paging";
import { DEFAULT_SERIES } from "@/lib/loading/code";
import { createClient } from "@/lib/supabase/server";
import { BulkUpload } from "./bulk-upload";
import { ImportOldLoadings } from "./import-old";
import { LoadingsList } from "./loadings-list";

export const metadata: Metadata = { title: "Loading" };

export default async function LoadingsPage({ searchParams }: PageProps<"/loadings">) {
  const supabase = await createClient();
  const [, { filters, list }, summary] = await Promise.all([requireUser(), pageOrLast(parseLoadingFilters(await searchParams), (f) => listLoadings(supabase, f)), loadingSummary(supabase)]);

  return (
    <>
      <LiveRefresh tables={["loadings"]} />
      <PageHeader
        title="Loading"
        description={
          !summary.error && summary.totalLoadings > 0
            ? `${summary.totalLoadings} loadings · ${summary.totalContainers} containers · Next: ${DEFAULT_SERIES}${summary.nextNo}`
            : undefined
        }
        actions={
          <>
            <BulkUpload />
            <ImportOldLoadings />
            <ButtonLink href="/loadings/new" data-shortcut="n" aria-keyshortcuts="N">
              <Truck /> New loading
            </ButtonLink>
          </>
        }
      />
      <LoadingsList rows={list.rows} total={list.total} filters={filters} verifiedReady={list.verifiedReady} loadError={list.error ? dbErrorMessage(list.error, "Could not load the loadings.") : null} />
    </>
  );
}
