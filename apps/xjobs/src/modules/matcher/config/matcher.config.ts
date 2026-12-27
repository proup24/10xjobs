import { MATCH_WINDOW_DAYS } from '@xjobs/database/matches';

/**
 * Bump when a rule changes, so stored decisions can be told apart.
 * 22: salary range on the job's average pay (min and/or max, margin on both edges).
 * 21: a stated place outside where you can work rejects; short location labels; tier-2 rank.
 */
export const MATCHER_VERSION = 22;
/** The oldest an original post may be, in days, before a role from it fails. */
export const POST_MAX_AGE_DAYS = 30;
/** Years above the profile's experience that a job may ask before it fails. */
export const SENIORITY_YEARS_MARGIN = 2;
/**
 * How long ago a job may have last been seen and still be matched.
 * Showing more than 7 days, or collecting older posts, needs the re-match at
 * `POST_MAX_AGE_DAYS` back (spec 2026-12-24-match-requests-design).
 */
export const MATCH_BACKFILL_DAYS = MATCH_WINDOW_DAYS;
/** The fallback sweep (MATCH_SWEEP_FALLBACK). */
export const MATCH_SWEEP = { everyMs: 60_000, limit: 200 };
/** Standard working hours, used to move a pay between periods. */
export const HOURS_PER_YEAR = 2080;
export const HOURS_PER_DAY = 8;
export const MONTHS_PER_YEAR = 12;
/** How far below the profile's minimum a pay may fall before it fails: absorbs rate and rounding noise. */
export const SALARY_MARGIN = 0.1;
