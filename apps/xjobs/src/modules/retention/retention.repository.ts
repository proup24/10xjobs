import { Injectable } from '@nestjs/common';
import { DatabaseService } from 'src/database';
import type { RetentionCutoffs, RetentionStep } from './retention.types';

const UUID = 'pg/uuid@1';
const INT = 'pg/int4@1';
/** Postgres' int4 maximum: `LIMIT` with no practical limit, for `count`. */
const ALL = 2_147_483_647;

export abstract class RetentionRepository {
  /** Rows the step would delete now (for `units`: jobs). */
  abstract count(step: RetentionStep, c: RetentionCutoffs): Promise<number>;
  /** Deletes at most `limit` rows (for `units`: at most `limit` units, each in its own transaction); returns rows (jobs) deleted. */
  abstract deleteSome(
    step: RetentionStep,
    c: RetentionCutoffs,
    limit: number,
  ): Promise<number>;
}

type Raw = DatabaseService['db']['raw'];

/** The history steps. */
const HISTORY = [
  'sightings',
  'rawVersions',
  'normalizedVersions',
  'extractions',
  'attempts',
] as const;

type HistoryStep = (typeof HISTORY)[number];

function isHistory(step: RetentionStep): step is HistoryStep {
  return (HISTORY as readonly string[]).includes(step);
}

/**
 * The ids a history step deletes, at most `limit` . `count` and
 * `deleteSome` both splice this, so they never disagree. Every WHERE also
 * leaves out the rows a Restrict key (or a Cascade that would take a kept
 * source) still reaches, so a step never fails on a foreign key.
 */
function candidateIds(
  raw: Raw,
  step: HistoryStep,
  c: RetentionCutoffs,
  limit: number,
) {
  const window = c.window.toISOString();
  switch (step) {
    case 'sightings':
      // Through the batch, so the (batchId, …) unique index is used.
      return raw.sql`SELECT x.id FROM raw_item_sightings x
        WHERE x."batchId" IN (
          SELECT b.id FROM collection_batches b
          WHERE b."observedAt" < ${window}::timestamptz)
        LIMIT ${limit}::int4`.returnsRow({ id: UUID });
    case 'rawVersions':
      // Cascade runs to normalized_versions and on to their sources, so a
      // version a source reaches stays.
      return raw.sql`SELECT v.id FROM raw_item_versions v
        WHERE v."lastSeenAt" < ${window}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM raw_items r WHERE r."latestVersionId" = v.id)
          AND NOT EXISTS (
            SELECT 1 FROM normalized_versions n
            JOIN normalized_job_sources s ON s."normalizedVersionId" = n.id
            WHERE n."rawVersionId" = v.id)
        LIMIT ${limit}::int4`.returnsRow({ id: UUID });
    case 'normalizedVersions':
      return raw.sql`SELECT n.id FROM normalized_versions n
        WHERE n."createdAt" < ${window}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM normalized_job_sources s
            WHERE s."normalizedVersionId" = n.id)
        LIMIT ${limit}::int4`.returnsRow({ id: UUID });
    case 'extractions':
      // job_matches, job_facts and job_fact_conflicts are Restrict keys;
      // the others (currentExtractionId, attempts, fact reports) SET NULL,
      // but the current extraction is kept all the same.
      return raw.sql`SELECT e.id FROM job_extractions e
        WHERE e."createdAt" < ${window}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM normalized_jobs j
            WHERE j."currentExtractionId" = e.id)
          AND NOT EXISTS (
            SELECT 1 FROM job_matches m WHERE m."extractionId" = e.id)
          AND NOT EXISTS (
            SELECT 1 FROM job_facts f WHERE f."extractionId" = e.id)
          AND NOT EXISTS (
            SELECT 1 FROM job_fact_conflicts k WHERE k."extractionId" = e.id)
        LIMIT ${limit}::int4`.returnsRow({ id: UUID });
    case 'attempts':
      return raw.sql`SELECT a.id FROM processing_attempts a
        WHERE a."createdAt" < ${window}::timestamptz
        LIMIT ${limit}::int4`.returnsRow({ id: UUID });
  }
}

@Injectable()
export class PrismaRetentionRepository extends RetentionRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  async count(step: RetentionStep, c: RetentionCutoffs): Promise<number> {
    if (!isHistory(step)) throw new Error('not implemented');
    const { raw } = this.database.db;
    const [row] = await this.database.db.query(
      raw.sql`SELECT count(*)::int4 AS n FROM (${candidateIds(raw, step, c, ALL)}) c`
        .returnsRow({ n: INT })
        .build(),
    );
    return Number(row?.n ?? 0);
  }

  async deleteSome(
    step: RetentionStep,
    c: RetentionCutoffs,
    limit: number,
  ): Promise<number> {
    if (!isHistory(step)) throw new Error('not implemented');
    const { raw } = this.database.db;
    const ids = candidateIds(raw, step, c, limit);
    // One literal statement per table: a table name can't be a parameter.
    const statement = {
      sightings: raw.sql`DELETE FROM raw_item_sightings WHERE id IN (${ids})`,
      rawVersions: raw.sql`DELETE FROM raw_item_versions WHERE id IN (${ids})`,
      normalizedVersions: raw.sql`DELETE FROM normalized_versions WHERE id IN (${ids})`,
      extractions: raw.sql`DELETE FROM job_extractions WHERE id IN (${ids})`,
      attempts: raw.sql`DELETE FROM processing_attempts WHERE id IN (${ids})`,
    }[step];
    const result = await this.database.db.execute(
      statement.affectedCount().build(),
    );
    return result.affectedRows;
  }
}
