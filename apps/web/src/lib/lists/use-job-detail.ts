'use client';

import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import type { EmailRecord } from '@/lib/applications/emails';
import { useState } from 'react';
import type { MatchRow } from '@/lib/matches/group';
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
import { jobKey, type DetailScope, type PageScope } from './keys';

type Client = ReturnType<typeof createSupabaseBrowserClient>;

/** The read of one job's detail under `jobKey(scope, jobId)`; no job reads the empty detail. */
const detailQuery = (
  supabase: Client,
  userId: string,
  scope: DetailScope,
  jobId: string | null,
  gmailFrom?: string | null,
) => ({
  queryKey: jobKey(scope, jobId ?? ''),
  queryFn: (): Promise<JobDetail> =>
    jobId
      ? fetchJobDetail(supabase, userId, scope, jobId, { gmailFrom })
      : Promise.resolve(NO_JOB_DETAIL),
});

export type OpenJob = {
  /** The job's rows for the list; null on Junk or without a job. */
  selected: MatchRow[] | null;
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
): OpenJob {
  const [supabase] = useState(createSupabaseBrowserClient);
  const { data } = useSuspenseQuery(
    detailQuery(supabase, who.userId, scope, jobId),
  );
  return {
    selected: jobId ? selectedFor(data, jobId, list, who.profiles) : null,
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
 * prefetch fills it for the URL's job), its email linked as `gmailFrom`, the page's Gmail address.
 * Suspends until it is there; opening a job reads no list.
 */
export function useAppJobDetail(
  jobId: string,
  userId: string,
  gmailFrom: string | null,
): OpenApplication {
  const [supabase] = useState(createSupabaseBrowserClient);
  const { data } = useSuspenseQuery(
    detailQuery(supabase, userId, 'applications', jobId, gmailFrom),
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
  gmailFrom: string | null,
): DecisionRow | null | undefined {
  const [supabase] = useState(createSupabaseBrowserClient);
  const { data } = useQuery({
    ...detailQuery(supabase, userId, 'applications', jobId, gmailFrom),
    enabled: jobId !== null,
  });
  return jobId === null ? null : data?.decision;
}
