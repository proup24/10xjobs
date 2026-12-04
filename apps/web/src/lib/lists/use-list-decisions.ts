'use client';

import { useQueryClient } from '@tanstack/react-query';
import { decideReviewAction } from '@/app/(app)/actions';
import {
  movedToast,
  nextJob,
  refused,
  saveJobDecision,
} from '@/components/matches/decision-feedback';
import type { Decide, DecideJob } from '@/components/matches/match-detail';
import { invalidateAfterDecision, removeJob } from './cache-edits';
import { countsKey, listKey, type ListParams } from './keys';

/**
 * The detail's decisions for the open job (`job`) of a list read through the query cache
 * (`params`). The job leaves the cached list and its counts at once; a saved decision opens the
 * next job (`openJob`; null closes it) and invalidates once; a refused one puts the list and
 * counts back as they were and invalidates once. The toast's Undo restores them too.
 */
export function useListDecisions(
  job: string | null,
  params: ListParams,
  openJob: (job: string | null) => void,
): { decide: Decide; decideJob: (visibleJobIds: string[]) => DecideJob } {
  const qc = useQueryClient();

  /** Takes the job out of the list now; a fetch still running would bring it back, so it stops. */
  const leave = async (jobId: string) => {
    await Promise.all([
      qc.cancelQueries({ queryKey: listKey({ ...params, window: '24h' }) }),
      qc.cancelQueries({ queryKey: listKey({ ...params, window: '7d' }) }),
      qc.cancelQueries({ queryKey: countsKey(params) }),
    ]);
    return removeJob(qc, params, jobId);
  };
  const invalidate = (jobId: string) =>
    invalidateAfterDecision(qc, params.scope, jobId);

  // A decided review job leaves the review list: close it. The detail toasts either way.
  const decide: Decide = async (d) => {
    const jobId = job;
    const undo = jobId === null ? () => undefined : await leave(jobId);
    let result;
    // A refused or failed save puts the job back, then reads the lists again.
    const refusedSave = () => {
      undo();
      if (jobId !== null) void invalidate(jobId);
    };
    try {
      result = await decideReviewAction(d);
    } catch (e) {
      refusedSave();
      throw e;
    }
    if (result.status !== 'saved') {
      refusedSave();
      return result;
    }
    openJob(null);
    if (jobId !== null) void invalidate(jobId);
    return result;
  };

  // A decided job leaves Matches: open the next one in the list (none on a phone, where
  // an open job hides the list), read the lists again, and offer to take it back.
  const decideJob =
    (visibleJobIds: string[]): DecideJob =>
    async (status, extra) => {
      const jobId = job;
      if (jobId === null) return false;
      const undo = await leave(jobId);
      const result = await saveJobDecision(jobId, status, extra);
      if (result.status !== 'saved') {
        undo();
        void invalidate(jobId);
        refused(result);
        return false;
      }
      openJob(nextJob(visibleJobIds, jobId));
      void invalidate(jobId);
      // A cleared decision puts the job back where it was (a refetch reads page one only, so
      // a later page would keep missing it), then reads the lists again.
      movedToast(jobId, () => {
        undo();
        return invalidate(jobId);
      });
      return true;
    };

  return { decide, decideJob };
}
