import { toast } from 'sonner';
import { clearJobDecisionAction, decideJobAction } from '@/app/(app)/actions';
import type { SaveResult } from '@/lib/setup/save-result';
import type { DecideJob } from './match-detail';

/** The toast for a refused save: the form's own reason when it has one. */
export const refused = (result: SaveResult) =>
  toast.error(
    result.status === 'invalid' && result.errors._form
      ? result.errors._form
      : "Couldn't save. Try again.",
  );

/** Runs a save; a throw reads as failed. */
export async function saved(call: () => Promise<SaveResult>) {
  try {
    return await call();
  } catch {
    return { status: 'failed' } as SaveResult;
  }
}

/**
 * The job to open after `jobId` leaves the list: the next one, else the one before. None on a
 * phone, where an open job hides the list.
 */
export function nextJob(visibleJobIds: string[], jobId: string) {
  const wide =
    typeof window.matchMedia !== 'function' ||
    window.matchMedia('(min-width: 768px)').matches;
  if (!wide) return null;
  const at = visibleJobIds.indexOf(jobId);
  return visibleJobIds[at + 1] ?? visibleJobIds[at - 1] ?? null;
}

/** Saves a job decision (applied, not for me, expired). */
export const saveJobDecision = (
  jobId: string,
  status: Parameters<DecideJob>[0],
  extra: Parameters<DecideJob>[1],
) => saved(() => decideJobAction({ jobId, status, ...extra }));

/** The toast after a saved job decision; its Undo clears the decision, then calls `undone`. */
export function movedToast(jobId: string, undone: () => unknown) {
  toast.success('Moved to Applications', {
    action: {
      label: 'Undo',
      onClick: async () => {
        const result = await saved(() => clearJobDecisionAction(jobId));
        if (result.status === 'saved') await undone();
        else refused(result);
      },
    },
  });
}
