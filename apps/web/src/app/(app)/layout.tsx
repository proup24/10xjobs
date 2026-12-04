import { redirect } from 'next/navigation';
import { QueryProvider } from '@/components/lists/query-provider';
import { AppShell } from '@/components/layout/app-shell';
import { isAdmin } from '@/lib/admin/is-admin';
import { preferenceProfiles } from '@/app/(app)/preferences/data';
import { loadSendingStatus } from '@/lib/sending/status';
import { landingPath } from '@/lib/auth/landing';
import { createSupabaseServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims) redirect('/sign-in');
  if ((await landingPath(supabase)) === '/setup') redirect('/setup');
  // Not awaited: the menu shows the admin item when the engine answers.
  return (
    <AppShell
      admin={isAdmin()}
      sending={loadSendingStatus()}
      profileLabels={profileLabels()}
    >
      <QueryProvider>{children}</QueryProvider>
    </AppShell>
  );
}

/** The web's profile labels for the banner; empty when they can't be read (the engine's label is used then). */
async function profileLabels(): Promise<Record<string, string>> {
  try {
    return (await preferenceProfiles()).labels;
  } catch {
    return {};
  }
}
