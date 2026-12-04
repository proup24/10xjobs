import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import { redirect } from 'next/navigation';
import { ApplicationsView } from '@/components/applications/applications-view';
import { isAppStatus, readAppView } from '@/lib/applications/view-state';
import { engineClient } from '@/lib/engine/server';
import { fetchJobDetail, type JobDetail } from '@/lib/lists/job-detail';
import { blockedKey, jobKey } from '@/lib/lists/keys';
import { prefetchAppCounts, prefetchApps } from '@/lib/lists/prefetch';
import { getServerQueryClient } from '@/lib/lists/query-client';
import { toParams, type SearchParams } from '@/lib/lists/search-params';
import { loadBlockedAddresses } from '@/lib/preferences/sending';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { preferenceLists, preferenceProfiles } from '../preferences/data';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Applications · 10xjobs' };

/** The connected Gmail address from the engine, or null when it can't be read. */
async function gmailAddress(): Promise<string | null> {
  try {
    const r = await (await engineClient()).gmailStatus();
    return r.kind === 'ok' ? r.data.address : null;
  } catch {
    return null;
  }
}

/**
 * The server reads only what the URL shows into the query cache: its status's first page, the
 * counts, and the open job (with its decision and email); the connected Gmail address goes to the
 * view as a promise, so the engine call never delays the page. The view reads the rest in the browser
 * as the user moves. A job listed under another status than the URL's also has that status read,
 * since the view shows the job's own.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (!userId) redirect('/sign-in');

  const view = readAppView(toParams(await searchParams));
  const qc = getServerQueryClient();
  const job = view.job;
  // The engine call never holds up the page: the view's email part waits for it alone.
  const gmailFrom = gmailAddress();
  const openJob = async () => {
    if (!job) return;
    await qc.prefetchQuery({
      queryKey: jobKey('applications', job),
      queryFn: () => fetchJobDetail(supabase, userId, 'applications', job),
    });
    const status = qc.getQueryData<JobDetail>(jobKey('applications', job))
      ?.decision?.status;
    if (isAppStatus(status) && status !== view.status)
      await prefetchApps(qc, supabase, status);
  };
  const [lists, profiles] = await Promise.all([
    preferenceLists(),
    preferenceProfiles(),
    qc.prefetchQuery({
      queryKey: blockedKey(),
      queryFn: () => loadBlockedAddresses(supabase),
    }),
    prefetchApps(qc, supabase, view.status),
    prefetchAppCounts(qc, supabase),
    openJob(),
  ]);

  return (
    <HydrationBoundary state={dehydrate(qc)}>
      <ApplicationsView
        now={new Date().toISOString()}
        userId={userId}
        gmailFrom={gmailFrom}
        labels={{
          positions: lists.positions,
          seniorities: lists.seniorities,
          techs: lists.techs,
          countries: lists.countries,
          regions: lists.regions,
          cities: lists.cities,
          languages: lists.languages,
          currencies: lists.currencies,
          contractTypes: lists.contractTypes,
        }}
        profileLabels={Object.fromEntries(
          profiles.items.map((p) => [
            p.id,
            profiles.labels[p.id] ?? p.position,
          ]),
        )}
      />
    </HydrationBoundary>
  );
}
