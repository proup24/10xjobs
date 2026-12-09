'use client';

import {
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useState } from 'react';
import type { Decide, DecideJob } from '@/components/matches/match-detail';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { cachedJobIds } from './cache-edits';
import { fetchCounts } from './fetch';
import { countsKey, type ListParams } from './keys';
import { useListDecisions } from './use-list-decisions';
import { usePhoneScroll } from './use-phone-scroll';
import { useViewUrl } from './use-view-url';
import { useListColumn } from './wide-screen';

type Profile = { id: string; state: 'draft' | 'published' };

export type ListView<S> = {
  state: S;
  /** The list read the state names. */
  params: ListParams;
  href: (next: S) => string;
  /** Moves to a state made of this one and `next`, in place. */
  go: (next: Partial<S>) => void;
  /** Opens a job (null closes it) in the view the URL has now. */
  openJob: (job: string | null) => void;
  close: () => void;
  /** The list without the open job. */
  backHref: string;
  listColumn: ReturnType<typeof useListColumn>;
  isDraft: boolean;
  /** A published profile is picked: the list, its counts and sources are read. */
  live: boolean;
  counts: UseQueryResult<Awaited<ReturnType<typeof fetchCounts>>>;
  /** Reads the counts again if they failed (the list's Retry); a focused window does too. */
  retryCounts: () => void;
  supabase: ReturnType<typeof createSupabaseBrowserClient>;
  decide: Decide;
  decideJob: DecideJob;
  /** A role was emailed by hand: it leaves the lists and the next job opens; resolves to its undo. */
  handSent: (jobId: string) => Promise<() => Promise<void>>;
};

/**
 * A list page's view kept in the URL (the job board, Indeed, Social posts): its state, the list
 * read it names (`params`), the moves that change it in place, the list's counts, and the open
 * job's decisions. `read` turns a query string into the state (the profile already fallen back
 * to a known one), `href` the state into a link, `toParams` the state into its list read.
 */
export function useListView<S extends { job: string | null }>({
  read,
  href,
  toParams,
  profiles,
}: {
  read: (q: URLSearchParams) => S;
  href: (next: S) => string;
  toParams: (state: S) => ListParams;
  profiles: Profile[];
}): ListView<S> {
  const [state, setView] = useViewUrl(read, href);
  /** The view as the URL has it now: a decision's answer may come after the user moved on. */
  const current = () => read(new URLSearchParams(window.location.search));
  // On a phone a job opens at the top and closing it puts the list back where it was.
  const leaving = usePhoneScroll(state.job);
  const show = (next: S) => {
    leaving(current().job, next.job);
    setView(next);
  };
  const go = (next: Partial<S>) => show({ ...state, ...next });
  const openJob = (job: string | null) => show({ ...current(), job });
  const listColumn = useListColumn();

  const params = toParams(state);
  const isDraft =
    profiles.find((p) => p.id === params.profile)?.state === 'draft';
  // No profile, or a draft one, shows an empty state and reads no list.
  const live = profiles.length > 0 && !isDraft;
  const [supabase] = useState(createSupabaseBrowserClient);
  const counts = useQuery({
    queryKey: countsKey(params),
    queryFn: () => fetchCounts(supabase, params),
    enabled: live,
  });
  const qc = useQueryClient();
  const { decide, decideJob, handSent } = useListDecisions(
    state.job,
    params,
    openJob,
    () => {
      const now = current();
      return { params: toParams(now), job: now.job };
    },
  );
  /** A job decision: the next job to open is picked from the list as cached at click time. */
  const decideOpenJob: DecideJob = (status, extra) =>
    decideJob(cachedJobIds(qc, params))(status, extra);
  const handSentOpenJob = (jobId: string) =>
    handSent(cachedJobIds(qc, params))(jobId);

  return {
    state,
    params,
    href,
    go,
    openJob,
    close: () => openJob(null),
    backHref: href({ ...state, job: null }),
    listColumn,
    isDraft,
    live,
    counts,
    // Read from the cache: the render's result tracks only the data it showed, not the error.
    retryCounts: () => {
      if (qc.getQueryState(countsKey(params))?.status === 'error')
        void counts.refetch();
    },
    supabase,
    decide,
    decideJob: decideOpenJob,
    handSent: handSentOpenJob,
  };
}
