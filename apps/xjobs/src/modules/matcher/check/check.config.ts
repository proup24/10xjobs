/** The scheduled checks of the stored decisions. */
export const MATCH_CHECKS = {
  timezone: 'UTC',
  /** Hourly, between the ticks that collect on the hour. */
  stale: '45 * * * *',
  /** Daily, away from collection. */
  recompute: '30 3 * * *',
  recomputeJobs: 500,
  /** Examples kept per run; the counts are always full. */
  examples: 50,
} as const;
