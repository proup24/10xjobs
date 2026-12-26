/** How the match worker reads `match_requests`. */
export const MATCH_REQUESTS = {
  everyMs: 5_000,
  concurrency: 3,
  /** Far longer than a match or an expansion takes: only a dead worker lets it run out. */
  leaseMs: 5 * 60_000,
  maxAttempts: 5,
  /** The wait after attempts 1 to 4; the fifth fails the line. */
  retryDelaysMs: [30_000, 120_000, 600_000, 1_800_000],
};
