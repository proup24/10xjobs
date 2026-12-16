'use client';

import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query';
import type { EmailRecord } from '@/lib/applications/emails';
import { useState, useSyncExternalStore } from 'react';
import {
  publishedRows,
  type MatchedJob,
  type MatchRow,
} from '@/lib/matches/group';
import type { JobPosting } from '@/lib/matches/postings';
import type { HandEmail } from '@/lib/posts/hand-send';
import type { PostDetails, RescueRow } from '@/lib/posts/load';
import type { PostList } from '@/lib/posts/view-state';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import type { DecisionRow } from './fetch';
import {
  fetchJobDetail,
  NO_JOB_DETAIL,
  selectedFor,
  type JobDetail,
} from './job-detail';
import { cachedBlockedAddress, cachedListJob } from './cache-edits';
import {
  jobKey,
  type DetailScope,
  type ListParams,
  type PageScope,
} from './keys';

type Client = ReturnType<typeof createSupabaseBrowserClient>;

/** The read of one job's detail under `jobKey(scope, jobId)`; no job reads the empty detail. */
const detailQuery = (
  supabase: Client,
  userId: string,
  scope: DetailScope,
  jobId: string | null,
) => ({
  queryKey: jobKey(scope, jobId ?? ''),
  queryFn: (): Promise<JobDetail> =>
    jobId
      ? fetchJobDetail(supabase, userId, scope, jobId)
      : Promise.resolve(NO_JOB_DETAIL),
});

export type OpenJob = {
  /** The job's rows for the list; null on Junk or without a job. */
  selected: MatchRow[] | null;
  /** The job's published rows of every outcome, whatever list is open. */
  allRows: MatchRow[];
  details: PostDetails | null;
  handEmail: HandEmail | null;
  /** The user's rescues that concern the job (its own, or one covering it). */
  rescues: RescueRow[];
  /** A listing's postings merged into it; empty for a post. */
  postings: JobPosting[];
};

/**
 * The open job's detail, read once per job into `jobKey` (the server prefetch fills it for the
 * URL's job). Suspends until it is there; opening a job reads no list.
 */
export function useJobDetail(
  scope: PageScope,
  jobId: string | null,
  list: PostList,
  who: {
    userId: string;
    profiles: { id: string; state: 'draft' | 'published' }[];
  },
  /** Disqualified: the job is listed there for its blocked address. */
  blockedAddress = false,
): OpenJob {
  const [supabase] = useState(createSupabaseBrowserClient);
  const { data } = useSuspenseQuery(
    detailQuery(supabase, who.userId, scope, jobId),
  );
  return {
    selected: jobId
      ? selectedFor(data, jobId, list, who.profiles, blockedAddress)
      : null,
    allRows: publishedRows(data.rows, who.profiles),
    details: data.details,
    handEmail: data.handEmail,
    rescues: data.rescues,
    postings: data.postings,
  };
}

export type OpenApplication = {
  /** The job's match rows of any outcome and kind; empty when its match is gone. */
  selected: MatchRow[];
  postings: JobPosting[];
  /** The user's decision; null when the job isn't in Applications. */
  decision: DecisionRow | null;
  email: EmailRecord | null;
};

/**
 * The open job on Applications, read once per job into `jobKey('applications', id)` (the server
 * prefetch fills it for the URL's job).
 * Suspends until it is there; opening a job reads no list.
 */
export function useAppJobDetail(
  jobId: string,
  userId: string,
): OpenApplication {
  const [supabase] = useState(createSupabaseBrowserClient);
  const { data } = useSuspenseQuery(
    detailQuery(supabase, userId, 'applications', jobId),
  );
  return {
    selected: data.rows,
    postings: data.postings,
    decision: data.decision,
    email: data.email,
  };
}

/**
 * The open job's decision on Applications when its detail is cached or read (the same read as
 * `useAppJobDetail`); undefined until then. Never suspends: the status tabs show meanwhile.
 */
export function useAppDecision(
  jobId: string | null,
  userId: string,
): DecisionRow | null | undefined {
  const [supabase] = useState(createSupabaseBrowserClient);
  const { data } = useQuery({
    ...detailQuery(supabase, userId, 'applications', jobId),
    enabled: jobId !== null,
  });
  return jobId === null ? null : data?.decision;
}

/**
 * Whether the list's cached pages hold the job as a blocked-address row (Disqualified), kept up
 * to date with the cache. False while the list is not cached.
 */
export function useBlockedAddress(p: ListParams, jobId: string): boolean {
  const qc = useQueryClient();
  const read = () => cachedBlockedAddress(qc, p, jobId);
  return useSyncExternalStore(
    (onChange) => qc.getQueryCache().subscribe(onChange),
    read,
    read,
  );
}

/**
 * The job as the list's cached pages hold it, kept up to date with the cache; undefined while
 * the list is not cached or doesn't hold it. The detail reads its time from it, so a job posted
 * in several places shows the same age as its card (the fitting place's).
 */
export function useListedJob(
  p: ListParams,
  jobId: string,
): MatchedJob | undefined {
  const qc = useQueryClient();
  const read = () => cachedListJob(qc, p, jobId);
  return useSyncExternalStore(
    (onChange) => qc.getQueryCache().subscribe(onChange),
    read,
    read,
  );
}
