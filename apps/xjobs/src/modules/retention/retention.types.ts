import { RETENTION } from './config/retention.config';

export type RetentionStep =
  | 'sightings'
  | 'rawVersions'
  | 'normalizedVersions'
  | 'extractions'
  | 'attempts'
  | 'units'
  | 'orphanRawItems'
  | 'batches'
  | 'segmentRuns';

export interface RetentionCutoffs {
  /** now minus the history window. */
  window: Date;
  /** now minus the applied hold. */
  hold: Date;
}

const DAY_MS = 86_400_000;

export function retentionCutoffs(now: Date): RetentionCutoffs {
  return {
    window: new Date(now.getTime() - RETENTION.windowDays * DAY_MS),
    hold: new Date(now.getTime() - RETENTION.appliedHoldDays * DAY_MS),
  };
}
