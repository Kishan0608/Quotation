import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { FreshPage } from "@/components/ui/fresh-page";
import { PageHeader } from "@/components/ui/page-header";
import { requireUser } from "@/lib/auth/dal";
import { dbErrorMessage } from "@/lib/data/errors";
import { getLoading, listParties, loadingSummary } from "@/lib/data/loadings";
import { todayISO } from "@/lib/format";
import { newLoading } from "@/lib/loading/defaults";
import { listShippingCompanies } from "@/lib/data/shipping-companies";
import { createClient } from "@/lib/supabase/server";
import { uuidSchema } from "@/lib/validation";
import { LoadingEditor } from "../loading-editor";

export const metadata: Metadata = { title: "New loading" };

export default async function NewLoadingPage({ searchParams }: PageProps<"/loadings/new">) {
  const supabase = await createClient();
  // ?id=: the new loading of this page after its first save (keepPageAs).
  const saved = uuidSchema.safeParse((await searchParams).id);
  const [, { parties, error }, summary, { rows: companies }, made] = await Promise.all([requireUser(), listParties(supabase), loadingSummary(supabase), listShippingCompanies(supabase), saved.success ? getLoading(supabase, saved.data) : null]);
  if (made && !made.error && !made.loading) notFound();
  const failed = error ?? made?.error;
  if (failed) {
    return (
      <>
        <PageHeader title="New loading" />
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{dbErrorMessage(failed, "Could not start a loading.")}</p>
      </>
    );
  }
  const doc = newLoading({ loadingNo: summary.nextNo, date: todayISO(), rate: null });
  return (
    <FreshPage>
      <LoadingEditor
        id={made?.loading?.id ?? null}
        initial={made?.loading?.doc ?? doc}
        verifiedAt={made?.loading ? made.loading.verifiedAt : null}
        parties={parties.map(({ party, title, customer_name, consignee }) => ({ party, title, customer_name, consignee }))}
        companies={companies.map(({ id: cid, name, address }) => ({ id: cid, name, address }))}
      />
    </FreshPage>
  );
}
