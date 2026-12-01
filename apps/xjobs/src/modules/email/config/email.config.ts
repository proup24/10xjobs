export const EMAIL_CONFIG = {
  /** The wait before retry n (1-based) after a Gmail 5xx, 429 or network error. */
  retryDelaysMs: [60_000, 300_000, 1_800_000, 7_200_000, 21_600_000],
  /** email_recover_stuck's cut-off (fixed in SQL; kept here for the docs and tests). */
  stuckSendingMs: 300_000,
  /**
   * No Gmail call starts this long after the claim (below stuckSendingMs): the row goes back
   * to pending instead, so a live send never races email_recover_stuck.
   */
  abandonBeforeSendMs: 240_000,
  /** The resume download gives up after this (an engine error). */
  resumeTimeoutMs: 60_000,
  sweep: { everyMs: 60_000, limit: 200 },
  /** A hand row's retry never goes out more than this after the row was created. */
  handRetryWindowMs: 86_400_000,
  /** An automatic row's retry never goes out once its post is this old. */
  autoRetryWindowMs: 259_200_000,
  /** An engine error after the claim: the row is due again after this. */
  engineRetryMs: 60_000,
  /** A draft whose writer call failed this many times is held draft_failed. */
  draftTries: 5,
} as const;
