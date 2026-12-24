import type { DatabaseTransaction } from '@xjobs/database';
import { FACTS_VERSION } from 'src/modules/facts/config/facts.config';
import { hasLinkedInSourceSql } from 'src/modules/processor';
import { MATCHABLE_SCHEMA_VERSIONS } from 'src/modules/processor/schema/extraction';
import { MATCH_BACKFILL_DAYS, MATCHER_VERSION } from '../config/matcher.config';

/** The SQL tests for "in the matched set" and "out of date", as fragments. */

type Raw = DatabaseTransaction['raw'];

const BOOL = 'pg/bool@1';

/**
 * What makes a job matchable, over `normalized_jobs j` joined with its
 * current extraction `e`: an active, processed, open listing with a LinkedIn job
 * board or Indeed source, or a LinkedIn post role, seen within the backfill
 * window, with an extraction of a `MATCHABLE_SCHEMA_VERSIONS` version (v5, or
 * v4 that facts translate).
 * `processed` keeps archived roles out; a `post` job is never matched (its
 * roles are). The source test is the correlated one:
 * inside the OR, `id IN (linkedInJobIds)` would hash every LinkedIn source.
 * Expiry is `notExpired`, apart: a match asked for by hand still reads an expired job.
 */
export function matchable(raw: Raw) {
  // Two parameters, one per version: the raw tag takes no array parameter here.
  const [previous, current] = MATCHABLE_SCHEMA_VERSIONS;
  return raw.sql`j.status = 'active'
    AND ((j.kind = 'job' AND ${hasLinkedInSourceSql(raw, 'j')}) OR j.kind = 'post_role')
    AND j."processingStatus" = 'processed' AND NOT j.closed
    AND j."lastSeenAt" >= now() - make_interval(days => ${MATCH_BACKFILL_DAYS}::int)
    AND e."schemaVersion" IN (${previous}::int, ${current}::int)`.returns(BOOL);
}

/** The job `j` is not past its expiry. */
export const notExpired = (raw: Raw) =>
  raw.sql`(j."expiresAt" IS NULL OR j."expiresAt" > now())`.returns(BOOL);

/** The job `j` was merged or archived: it keeps no matches. */
export const INACTIVE = (raw: Raw) =>
  raw.sql`(j.status <> 'active' OR j."processingStatus" = 'archived')`.returns(
    BOOL,
  );

/** The ways the job `j`'s `job_facts f` can be stale, in the order they are named. */
export const STALE_FACTS_TESTS = {
  facts_missing: (raw: Raw) => raw.sql`f."jobId" IS NULL`.returns(BOOL),
  facts_extraction: (raw: Raw) =>
    raw.sql`f."extractionId" <> j."currentExtractionId"`.returns(BOOL),
  facts_version: (raw: Raw) =>
    raw.sql`f."factsVersion" < ${FACTS_VERSION}::int`.returns(BOOL),
  facts_inputs: (raw: Raw) =>
    raw.sql`f."inputVersion" <> j."factsInputVersion"`.returns(BOOL),
};

/**
 * The job `j`'s `job_facts f` must be built again: missing, built from another
 * extraction or an older rule set, or from older inputs than the job has now
 * (a trigger raises `factsInputVersion` when one changes).
 */
export const STALE_FACTS = (raw: Raw) =>
  raw.sql`(${STALE_FACTS_TESTS.facts_missing(raw)}
    OR ${STALE_FACTS_TESTS.facts_extraction(raw)}
    OR ${STALE_FACTS_TESTS.facts_version(raw)}
    OR ${STALE_FACTS_TESTS.facts_inputs(raw)})`.returns(BOOL);

/**
 * The row `m` (joined with its user `u`) was decided on the current state of the profile `p`
 * and of the user's eligibility. A null `profileVersion` is stale; a null `eligibilityVersion` is not by this
 * test: the MATCHER_VERSION bump that came with it already makes it stale.
 */
export const ON_CURRENT_PROFILE = (raw: Raw) =>
  raw.sql`(m."profileVersion" >= p."matchVersion")
    AND (m."eligibilityVersion" IS NULL OR m."eligibilityVersion" >= u."eligibilityVersion")`.returns(
    BOOL,
  );

/**
 * A published profile `p` has no row for the job `j` that was decided on its facts `f` and
 * its current extraction by this matcher, on the profile and eligibility as they are now.
 */
export const STALE_ROW = (raw: Raw) =>
  raw.sql`NOT EXISTS (
    SELECT 1 FROM job_matches m JOIN users u ON u.id = m."userId"
    WHERE m."profileId" = p.id AND m."jobId" = j.id
      AND m."factsHash" = f."factsHash" AND m."extractionId" = j."currentExtractionId"
      AND m."matcherVersion" >= ${MATCHER_VERSION}::int
      AND ${ON_CURRENT_PROFILE(raw)})`.returns(BOOL);

/**
 * The job `j` needs a match: its facts `f` are stale, or a published profile has no current
 * row for it. A closed job is not decided again; its rows stay as they are.
 */
export const OUT_OF_DATE = (raw: Raw) =>
  raw.sql`(${STALE_FACTS(raw)}
    OR (NOT f.closed AND EXISTS (
      SELECT 1 FROM profiles p WHERE p.state = 'published' AND ${STALE_ROW(raw)})))`.returns(
    BOOL,
  );
