'use client';

import { useRouter } from 'next/navigation';
import { decideReviewAction } from '@/app/(app)/actions';
import {
  movedToast,
  nextJob,
  refused,
  saveJobDecision,
} from './decision-feedback';
import type { Decide, DecideJob } from './match-detail';

/**
 * The detail's decisions for the job open in the URL (`job`), for the server-rendered job board.
 * `hrefFor` is the page's URL with another job open (null: none). Lists on the query cache use
 * `useListDecisions` (lib/lists) instead.
 */
export function useJobDecisions(
  job: string | null,
  hrefFor: (job: string | null) => string,
): { decide: Decide; decideJob: (visibleJobIds: string[]) => DecideJob } {
  const router = useRouter();
  // A decided job leaves the review list: close it and read the lists again.
  const decide: Decide = async (d) => {
    const result = await decideReviewAction(d);
    if (result.status === 'saved') {
      router.push(hrefFor(null));
      router.refresh();
    }
    return result;
  };

  // A decided job leaves Matches: open the next one in the list (none on a phone, where
  // an open job hides the list), read the lists again, and offer to take it back.
  const decideJob =
    (visibleJobIds: string[]): DecideJob =>
    async (status, extra) => {
      const jobId = job;
      if (jobId === null) return false;
      const result = await saveJobDecision(jobId, status, extra);
      if (result.status !== 'saved') {
        refused(result);
        return false;
      }
      router.push(hrefFor(nextJob(visibleJobIds, jobId)));
      router.refresh();
      movedToast(jobId, () => router.refresh());
      return true;
    };

  return { decide, decideJob };
}
