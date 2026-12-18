import type { Metadata } from "next";
import { AccessDenied, PageHeader } from "@/components/ui/page-header";
import { requireUser } from "@/lib/auth/dal";
import { getCompanySettings } from "@/lib/data/quotations";
import { createClient } from "@/lib/supabase/server";
import { SettingsForm } from "./settings-form";

export const metadata: Metadata = { title: "Company details" };

export default async function SettingsPage() {
  const [, settings] = await Promise.all([requireUser(), createClient().then(getCompanySettings)]);
  if (!settings) return <AccessDenied message="Company details are missing. Run the database migration first." />;

  return (
    <>
      <PageHeader title="Company details" />
      <SettingsForm settings={settings} />
    </>
  );
}
