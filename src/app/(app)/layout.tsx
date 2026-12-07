import { AppShell } from "@/components/layout/app-shell";
import { requireUser } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const supabase = await createClient();
  // Together, not one after the other (RLS keeps the settings from anyone not signed in).
  const [user, { data: company }] = await Promise.all([requireUser(), supabase.from("company_settings").select("company_name").maybeSingle()]);

  return (
    <AppShell user={{ name: user.fullName ?? "", email: user.email }} companyName={company?.company_name ?? ""}>
      {children}
    </AppShell>
  );
}
