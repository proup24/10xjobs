/** The data-retention sweep's settings (spec: data retention). */
export const RETENTION = {
  /** History of the jobs that stay goes after this many days. */
  windowDays: 30,
  /** Applied jobs are held this many days. */
  appliedHoldDays: 180,
  /** Rows (or units) one transaction deletes at most. */
  batchSize: 500,
  /** One run's time budget. */
  budgetMs: 600_000,
  /** Batch files this many days past the window are caught up by hand. */
  fileCatchUpDays: 14,
  schedule: { pattern: '30 4 * * *', timezone: 'UTC' },
  /** Off until the first cloud run. */
  enabled: false,
} as const;
