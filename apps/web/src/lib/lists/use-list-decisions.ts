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
import {
  decisionScopes,
  dropJob,
  invalidateAfterDecision,
  removeJob,
} from './cache-edits';
import {
  countsKey,
  listKey,
  SORTS,
  WINDOWS,
  type ListName,
  type ListParams,
  type PageScope,
} from './keys';

/**
 * The detail's decisions for the open job (`job`) of a list read through the query cache
 * (`params`). The job leaves the cached lists and their counts at once (a job decision: every
 * profile's Matches and Review; a review choice: this list); a saved decision opens the next job
 * (`openJob`; null closes it), drops the decided job's detail and invalidates once; a refused one
 * puts the lists and counts back as they were and invalidates once, the detail included. The
 * toast's Undo restores them too. The answer may come after the user moved on (`current` is the
 * view the URL has then): it opens or closes nothing unless the decided job is still open, and a
 * job decision opens the next job only in the list it was picked from. A hand-sent role
 * (`handSent`) leaves and opens the next job the same way, with no save and no toast; from Held
 * it stays (it is still held, now being emailed) and the lists and counts are read again.
 */
const sameList = (a: ListParams, b: ListParams) =>
  listKey(a).join('|') === listKey(b).join('|');

export function useListDecisions(
  job: string | null,
  params: ListParams,
  openJob: (job: string | null) => void,
  current: () => { params: ListParams; job: string | null },
): {
  decide: Decide;
  decideJob: (visibleJobIds: string[]) => DecideJob;
  handSent: (
    visibleJobIds: string[],
  ) => (jobId: string) => Promise<() => Promise<void>>;
} {
  const qc = useQueryClient();

  /**
   * Takes the job out of the list now; a fetch still running would bring it back, so it stops.
   * A review choice is one profile's: the job leaves this list only. A job decision is the
   * job's: it leaves Matches and Review of every cached profile, source and window of the scope
   * (and, on a listing page, of the other listing page, since a job can be on both)
   * (Disqualified and Junk keep decided jobs), and the undo puts it back in each.
   */
  const leave = async (jobId: string, everywhere: boolean) => {
    const lists: ListName[] = everywhere
      ? [...new Set<ListName>([params.list, 'matches', 'held', 'review'])]
      : [params.list];
    await Promise.all([
      everywhere
        ? qc.cancelQueries({
            predicate: ({ queryKey: k }) =>
              k[0] === 'list' &&
              decisionScopes(params.scope).includes(k[1] as PageScope) &&
              lists.includes(k[2] as ListName),
          })
        : Promise.all(
            SORTS.flatMap((sort) =>
              WINDOWS.map((window) =>
                qc.cancelQueries({
                  queryKey: listKey({ ...params, window, sort }),
                }),
              ),
            ),
          ),
      everywhere
        ? qc.cancelQueries({
            predicate: ({ queryKey: k }) =>
              k[0] === 'counts' &&
              decisionScopes(params.scope).includes(k[1] as PageScope),
          })
        : qc.cancelQueries({ queryKey: countsKey(params) }),
    ]);
    return everywhere
      ? dropJob(qc, params.scope, jobId, lists)
      : removeJob(qc, params, jobId);
  };
  /** `left`: the job left the list and its detail closed, so its detail is dropped, not read. */
  const invalidate = (jobId: string, left = false) =>
    invalidateAfterDecision(qc, params.scope, jobId, { left });

  /** Once the job left: if it is still open, open the next one, only in the list it was picked from. */
  const openNext = (visibleJobIds: string[], jobId: string) => {
    const now = current();
    if (now.job === jobId)
      openJob(
        sameList(now.params, params) ? nextJob(visibleJobIds, jobId) : null,
      );
  };

  // A decided review job leaves the review list: close it. The detail toasts either way.
  const decide: Decide = async (d) => {
    const jobId = job;
    const undo = jobId === null ? () => undefined : await leave(jobId, false);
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
    if (current().job === jobId) openJob(null);
    if (jobId !== null) void invalidate(jobId, true);
    return result;
  };

  // A decided job leaves Matches: open the next one in the list (none on a phone, where
  // an open job hides the list), read the lists again, and offer to take it back.
  const decideJob =
    (visibleJobIds: string[]): DecideJob =>
    async (status, extra) => {
      const jobId = job;
      if (jobId === null) return false;
      const undo = await leave(jobId, true);
      const result = await saveJobDecision(jobId, status, extra);
      if (result.status !== 'saved') {
        undo();
        void invalidate(jobId);
        refused(result);
        return false;
      }
      openNext(visibleJobIds, jobId);
      void invalidate(jobId, true);
      // A cleared decision puts the job back where it was (a refetch reads page one only, so
      // a later page would keep missing it), then reads the lists again.
      movedToast(jobId, () => {
        undo();
        return invalidate(jobId);
      });
      return true;
    };

  // A hand-sent role leaves Matches and Review like a decided job, with nothing saved here (the
  // email is its own action) and no toast (the Send's toast has the Undo): `putBack` is its undo.
  // Sent from Held, it stays in Held ("Being emailed") and open: the lists, the counts and its
  // detail are read again, and an Undo reads them again too (it is held either way).
  const handSent =
    (visibleJobIds: string[]) =>
    async (jobId: string): Promise<() => Promise<void>> => {
      if (params.list === 'held') {
        void invalidate(jobId);
        return () => invalidate(jobId);
      }
      const undo = await leave(jobId, true);
      openNext(visibleJobIds, jobId);
      void invalidate(jobId, true);
      return async () => {
        undo();
        await invalidate(jobId);
      };
    };

  return { decide, decideJob, handSent };
}
