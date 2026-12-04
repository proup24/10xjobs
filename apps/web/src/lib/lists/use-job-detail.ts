'use client';

import { useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { MatchRow } from '@/lib/matches/group';
import type { JobPosting } from '@/lib/matches/postings';
import type { HandEmail } from '@/lib/posts/hand-send';
import type { PostDetails, RescueRow } from '@/lib/posts/load';
import type { PostList } from '@/lib/posts/view-state';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { fetchJobDetail, NO_JOB_DETAIL, selectedFor } from './job-detail';
import { jobKey, type PageScope } from './keys';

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
  const { data } = useSuspenseQuery({
    queryKey: jobKey(scope, jobId ?? ''),
    queryFn: () =>
      jobId
        ? fetchJobDetail(supabase, who.userId, scope, jobId)
        : Promise.resolve(NO_JOB_DETAIL),
  });
  return {
    selected: jobId ? selectedFor(data, jobId, list, who.profiles) : null,
    details: data.details,
    handEmail: data.handEmail,
    rescues: data.rescues,
    postings: data.postings,
  };
}
