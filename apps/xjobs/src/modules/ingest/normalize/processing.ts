import { normalizeConfig } from '../config';

export type ProcessingStatus =
  | 'pending'
  | 'processing'
  | 'processed'
  | 'failed'
  | 'archived'
  /** The prefilter found no published profile that could take it; it was never processed. */
  | 'skipped';
/**
 * 'joined': harvestapi's first source joined a job only trial actors had seen;
 * the processor may reuse the trial's extraction. 'folded': a prefilter-skipped
 * job gained a place from a copy folded into it, so the prefilter checks it again.
 */
export type ProcessingReason = 'new' | 'reopened' | 'joined' | 'folded';

export interface ProcessingState {
  status: ProcessingStatus | null;
  reason: ProcessingReason | null;
  requestedAt: Date | null;
}

/**
 * Whether this observation sends the job to Process: when it creates the job,
 * or when the job had gone unseen for `reopenAfterMs`. Uses observation time,
 * so replaying an old batch never reopens anything. An `archived` job goes
 * back to `pending` on an observation newer than its last one (never on a
 * replay or a rebuild), and so does a `skipped` one, so the prefilter checks it
 * again on the spot. Ingest only
 * ever sets `pending`; the other statuses belong to Process.
 */
export function nextProcessing(input: {
  created: boolean;
  previousLastSeenAt: Date | null;
  observedAt: Date;
  current: ProcessingState;
  rebuild: boolean;
  /** A trial actor's sighting of a job harvestapi has: it never changes processing. */
  sightingOnly: boolean;
}): ProcessingState {
  if (input.rebuild || input.sightingOnly) return input.current;
  if (input.created)
    return { status: 'pending', reason: 'new', requestedAt: input.observedAt };
  if (
    input.current.status === 'archived' ||
    input.current.status === 'skipped'
  ) {
    if (
      input.previousLastSeenAt &&
      input.observedAt.getTime() <= input.previousLastSeenAt.getTime()
    )
      return input.current;
    return {
      status: 'pending',
      reason: 'reopened',
      requestedAt: input.observedAt,
    };
  }
  if (
    input.previousLastSeenAt &&
    input.observedAt.getTime() - input.previousLastSeenAt.getTime() >=
      normalizeConfig.reopenAfterMs
  )
    return {
      status: 'pending',
      reason: 'reopened',
      requestedAt: input.observedAt,
    };
  return input.current;
}
