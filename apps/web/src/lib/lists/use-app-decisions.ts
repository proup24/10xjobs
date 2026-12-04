'use client';

import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { DismissReason } from '@xjobs/database/enums';
import { clearJobDecisionAction, decideJobAction } from '@/app/(app)/actions';
import { dismissReason } from '@/components/applications/decision-row';
import { refused, saved } from '@/components/matches/decision-feedback';
import type { AppStatus, AppView } from '@/lib/applications/view-state';
import {
  editAppJob,
  invalidateAfterDecision,
  setAppDecision,
} from './cache-edits';
import type { DecisionRow } from './fetch';
import { appCountsKey } from './keys';

export const STATUS_LABELS: Record<AppStatus, string> = {
  applied: 'Applied',
  dismissed: 'Not for me',
  expired: 'Expired',
};

export type AppSave = (
  input:
    | { status: 'applied' }
    | { status: 'expired' }
    | { status: 'dismissed'; reason?: DismissReason; note?: string },
) => Promise<boolean>;

/** The save that puts a decision back as it was (Undo of a move). */
function asBefore(row: DecisionRow) {
  if (row.status !== 'dismissed')
    return { status: row.status as 'applied' | 'expired' };
  const reason = dismissReason(row);
  const note = row.note as string | null;
  return {
    status: 'dismissed' as const,
    ...(reason ? { reason } : {}),
    ...(note ? { note } : {}),
  };
}

/**
 * The open job's decisions on Applications, through the query cache. A move to another status
 * takes the job out of its list and moves the counts at once (`editAppJob`), an edited reason
 * changes the row; a saved change sets the open job's decision, follows a moved job to its new
 * status (only while it is still open: the answer may come after the user moved on) and
 * invalidates once (Applications, the Matches lists and counts, the job's details); a refused
 * one puts the cache back, invalidates and shows today's toast. A move's toast offers Undo, which
 * saves the old decision and puts the job back where it was. Moving back to Matches leaves the
 * list at once and closes the job once saved. No router refresh.
 */
export function useAppDecisions(
  show: (v: AppView) => void,
  current: () => AppView,
): {
  save: (row: DecisionRow) => AppSave;
  clear: (row: DecisionRow) => () => Promise<void>;
} {
  const qc = useQueryClient();

  /** A fetch still running would bring the job back: Applications reads stop first. */
  const stop = () =>
    Promise.all([
      qc.cancelQueries({ queryKey: ['apps'] }),
      qc.cancelQueries({ queryKey: appCountsKey() }),
    ]);
  const invalidate = (jobId: string, left = false) =>
    invalidateAfterDecision(qc, 'applications', jobId, { left });
  const follow = (jobId: string, status: AppStatus) => {
    if (current().job === jobId) show({ status, job: jobId });
  };

  const save =
    (row: DecisionRow): AppSave =>
    async (input) => {
      const moving = input.status !== row.status;
      const after: DecisionRow = {
        ...row,
        status: input.status,
        reason:
          input.status === 'dismissed'
            ? ((input.reason ?? null) as string)
            : (null as unknown as string),
        note:
          input.status === 'dismissed'
            ? ((input.note ?? null) as string)
            : (null as unknown as string),
        decidedAt: moving ? new Date().toISOString() : row.decidedAt,
      };
      await stop();
      const undo = editAppJob(qc, row, after);
      const result = await saved(() =>
        decideJobAction({ jobId: row.jobId, ...input }),
      );
      if (result.status !== 'saved') {
        undo();
        void invalidate(row.jobId);
        refused(result);
        return false;
      }
      setAppDecision(qc, row.jobId, after);
      void invalidate(row.jobId);
      if (!moving) {
        toast.success('Reason saved');
        return true;
      }
      follow(row.jobId, after.status as AppStatus);
      toast.success(`Moved to ${STATUS_LABELS[after.status as AppStatus]}`, {
        action: {
          label: 'Undo',
          onClick: async () => {
            const back = await saved(() =>
              decideJobAction({ jobId: row.jobId, ...asBefore(row) }),
            );
            if (back.status !== 'saved') {
              refused(back);
              return;
            }
            undo();
            setAppDecision(qc, row.jobId, row);
            follow(row.jobId, row.status as AppStatus);
            await invalidate(row.jobId);
          },
        },
      });
      return true;
    };

  const clear = (row: DecisionRow) => async () => {
    await stop();
    const undo = editAppJob(qc, row, null);
    const result = await saved(() => clearJobDecisionAction(row.jobId));
    if (result.status !== 'saved') {
      undo();
      void invalidate(row.jobId);
      refused(result);
      // Keeps the confirm open; the toast has said why.
      throw new Error('not cleared');
    }
    const now = current();
    if (now.job === row.jobId) show({ ...now, job: null });
    void invalidate(row.jobId, true);
    toast.success('Moved back to Matches');
  };

  return { save, clear };
}
