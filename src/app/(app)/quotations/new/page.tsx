import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { newKey } from "@/components/quotation/line-utils";
import { QuotationBuilder } from "@/components/quotation/quotation-builder";
import { FreshPage } from "@/components/ui/fresh-page";
import { requireUser } from "@/lib/auth/dal";
import { defaultHeader, loadBuilderContext } from "@/lib/data/builder";
import { getQuotation } from "@/lib/data/quotations";
import { todayISO } from "@/lib/format";
import type { QuoteLine } from "@/lib/quotation/types";
import { createClient } from "@/lib/supabase/server";
import { uuidSchema } from "@/lib/validation";

export const metadata: Metadata = { title: "New quotation" };

export default async function NewQuotationPage({ searchParams }: PageProps<"/quotations/new">) {
  const supabase = await createClient();
  // ?from=<id> duplicates an existing quotation as a fresh draft.
  const params = await searchParams;
  const from = uuidSchema.safeParse(params.from);
  // ?id=<id>: the new quotation of this page after its first save (keepPageAs).
  const saved = uuidSchema.safeParse(params.id);
  const [user, ctx, source, made] = await Promise.all([requireUser(), loadBuilderContext(supabase), from.success ? getQuotation(supabase, from.data) : null, saved.success ? getQuotation(supabase, saved.data) : null]);
  if (saved.success && !made) notFound();
  let header = defaultHeader(ctx.settings);
  let lines: QuoteLine[] = [];

  if (source) {
    const today = todayISO();
    header = { ...source.header, status: "draft", quote_date: today, valid_until: "" };
    lines = source.lines.map((l) => ({ ...l, key: newKey() }));
  }

  return (
    <FreshPage>
      <QuotationBuilder
        id={made?.id ?? null}
        quoteNo={made?.quoteNo ?? null}
        preparedBy={made?.preparedBy ?? null}
        header={made?.header ?? header}
        lines={made?.lines ?? lines}
        company={ctx.company}
        readOnly={false}
        canDelete
        allowDraftRestore={!from.success && !made}
        userName={user.fullName ?? user.email}
      />
    </FreshPage>
  );
}
