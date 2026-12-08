import { Injectable } from '@nestjs/common';
import { DatabaseService } from 'src/database';
import { ingestConfig } from '../ingest/config';
import { inRetriedTransaction } from '../ingest/repositories/raw.repository';
import type { RetentionCutoffs, RetentionStep } from './retention.types';

const UUID = 'pg/uuid@1';
const INT = 'pg/int4@1';
const BOOL = 'pg/bool@1';
const FLOAT = 'pg/float8@1';
const TIMESTAMPTZ = 'pg/timestamptz-date@1';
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
  /** (channel, UTC day) folders of batches observed from `from`'s UTC day up to, not including, `c.window`'s UTC day, leaving out any folder that still holds a pending batch; `from` null means no lower bound. */
  abstract batchFileFolders(
    c: RetentionCutoffs,
    from: Date | null,
  ): Promise<{ channel: string; day: string }[]>;
  /** Rows and total bytes of the tables the sweep touches, biggest first, then the batch files' count and bytes from `storage.objects` (no such row when the table is missing). */
  abstract sizes(): Promise<{ table: string; rows: number; bytes: number }[]>;
}

type Raw = DatabaseService['db']['raw'];

/** The history steps. */
const HISTORY = [
  'sightings',
  'rawVersions',
  'normalizedVersions',
  'extractions',
  'attempts',
  'orphanRawItems',
  'batches',
  'segmentRuns',
] as const;

type HistoryStep = (typeof HISTORY)[number];

function isHistory(step: RetentionStep): step is HistoryStep {
  return (HISTORY as readonly string[]).includes(step);
}

/**
 * The rows a history step deletes, on the table's own alias. `count` and
 * `deleteSome` both splice this: the ids are picked with it, and the
 * `DELETE` checks it again on each target row, because a row ingest updates
 * meanwhile is re-checked only against the outer `WHERE` (READ COMMITTED).
 * Every one also leaves out the rows a Restrict key (or a Cascade that would
 * take a kept source) still reaches, so a step never fails on a foreign key.
 */
function historyWhere(raw: Raw, step: HistoryStep, c: RetentionCutoffs) {
  const window = c.window.toISOString();
  switch (step) {
    case 'sightings':
      // Through the batch, so the (batchId, …) unique index is used.
      return raw.sql`x."batchId" IN (
          SELECT b.id FROM collection_batches b
          WHERE b."observedAt" < ${window}::timestamptz)`.returns(BOOL);
    case 'rawVersions':
      // Cascade runs to normalized_versions and on to their sources, so a
      // version a source reaches stays.
      return raw.sql`v."lastSeenAt" < ${window}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM raw_items r WHERE r."latestVersionId" = v.id)
          AND NOT EXISTS (
            SELECT 1 FROM normalized_versions n
            JOIN normalized_job_sources s ON s."normalizedVersionId" = n.id
            WHERE n."rawVersionId" = v.id)`.returns(BOOL);
    case 'normalizedVersions':
      return raw.sql`n."createdAt" < ${window}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM normalized_job_sources s
            WHERE s."normalizedVersionId" = n.id)`.returns(BOOL);
    case 'extractions':
      // job_matches, job_facts and job_fact_conflicts are Restrict keys;
      // the others (currentExtractionId, attempts, fact reports) SET NULL,
      // but the current extraction is kept all the same.
      return raw.sql`e."createdAt" < ${window}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM normalized_jobs j
            WHERE j."currentExtractionId" = e.id)
          AND NOT EXISTS (
            SELECT 1 FROM job_matches m WHERE m."extractionId" = e.id)
          AND NOT EXISTS (
            SELECT 1 FROM job_facts f WHERE f."extractionId" = e.id)
          AND NOT EXISTS (
            SELECT 1 FROM job_fact_conflicts k WHERE k."extractionId" = e.id)`.returns(
        BOOL,
      );
    case 'orphanRawItems':
      // Cascade runs to versions, sightings and sources (all three keys onto
      // raw_items are Cascade), so a raw item stays while a source reaches it
      // directly or through one of its versions.
      return raw.sql`r."lastSeenAt" < ${window}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM normalized_job_sources s WHERE s."rawItemId" = r.id)
          AND NOT EXISTS (
            SELECT 1 FROM raw_item_versions v
            JOIN normalized_versions n ON n."rawVersionId" = v.id
            JOIN normalized_job_sources s ON s."normalizedVersionId" = n.id
            WHERE v."rawItemId" = r.id)`.returns(BOOL);
    case 'batches':
      // Sightings and versions' firstBatchId are Restrict keys. A pending
      // batch was never ingested: it stays, whatever its age. A row goes
      // with its file's folder, so only days before the cutoff's UTC day.
      return raw.sql`b."observedAt" < ${beforeCutoffDay(raw, c)}
          AND b.status <> 'pending'
          AND NOT EXISTS (
            SELECT 1 FROM raw_item_sightings x WHERE x."batchId" = b.id)
          AND NOT EXISTS (
            SELECT 1 FROM raw_item_versions v WHERE v."firstBatchId" = b.id)`.returns(
        BOOL,
      );
    case 'segmentRuns':
      // collection_batches.segmentRunId is a Restrict key.
      return raw.sql`u."startedAt" < ${window}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM collection_batches b WHERE b."segmentRunId" = u.id)`.returns(
        BOOL,
      );
    case 'attempts':
      return raw.sql`a."createdAt" < ${window}::timestamptz`.returns(BOOL);
  }
}

/** The start of `at`'s UTC day, as a timestamptz expression. */
function utcDayStart(raw: Raw, at: Date) {
  return raw.sql`(date_trunc('day', ${at.toISOString()}::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`.returns(
    TIMESTAMPTZ,
  );
}

/** Batches and their folders go only for days before the cutoff's UTC day. */
function beforeCutoffDay(raw: Raw, c: RetentionCutoffs) {
  return utcDayStart(raw, c.window);
}

/** The ids a history step deletes, at most `limit`. */
function candidateIds(
  raw: Raw,
  step: HistoryStep,
  c: RetentionCutoffs,
  limit: number,
) {
  const where = historyWhere(raw, step, c);
  // One literal statement per table: a table name can't be a parameter.
  switch (step) {
    case 'sightings':
      return raw.sql`SELECT x.id FROM raw_item_sightings x WHERE ${where}
        LIMIT ${limit}::int4`.returnsRow({ id: UUID });
    case 'rawVersions':
      return raw.sql`SELECT v.id FROM raw_item_versions v WHERE ${where}
        LIMIT ${limit}::int4`.returnsRow({ id: UUID });
    case 'normalizedVersions':
      return raw.sql`SELECT n.id FROM normalized_versions n WHERE ${where}
        LIMIT ${limit}::int4`.returnsRow({ id: UUID });
    case 'extractions':
      return raw.sql`SELECT e.id FROM job_extractions e WHERE ${where}
        LIMIT ${limit}::int4`.returnsRow({ id: UUID });
    case 'attempts':
      return raw.sql`SELECT a.id FROM processing_attempts a WHERE ${where}
        LIMIT ${limit}::int4`.returnsRow({ id: UUID });
    case 'orphanRawItems':
      return raw.sql`SELECT r.id FROM raw_items r WHERE ${where}
        LIMIT ${limit}::int4`.returnsRow({ id: UUID });
    case 'batches':
      return raw.sql`SELECT b.id FROM collection_batches b WHERE ${where}
        LIMIT ${limit}::int4`.returnsRow({ id: UUID });
    case 'segmentRuns':
      return raw.sql`SELECT u.id FROM search_segment_runs u WHERE ${where}
        LIMIT ${limit}::int4`.returnsRow({ id: UUID });
  }
}

/**
 * Deletes at most `limit` rows of a history step: the picked ids, each still
 * matching `historyWhere` when its row is locked.
 */
function deleteHistory(
  raw: Raw,
  step: HistoryStep,
  c: RetentionCutoffs,
  limit: number,
) {
  const ids = candidateIds(raw, step, c, limit);
  const where = historyWhere(raw, step, c);
  switch (step) {
    case 'sightings':
      return raw.sql`DELETE FROM raw_item_sightings x
        WHERE x.id IN (${ids}) AND ${where}`;
    case 'rawVersions':
      return raw.sql`DELETE FROM raw_item_versions v
        WHERE v.id IN (${ids}) AND ${where}`;
    case 'normalizedVersions':
      return raw.sql`DELETE FROM normalized_versions n
        WHERE n.id IN (${ids}) AND ${where}`;
    case 'extractions':
      return raw.sql`DELETE FROM job_extractions e
        WHERE e.id IN (${ids}) AND ${where}`;
    case 'attempts':
      return raw.sql`DELETE FROM processing_attempts a
        WHERE a.id IN (${ids}) AND ${where}`;
    case 'orphanRawItems':
      return raw.sql`DELETE FROM raw_items r
        WHERE r.id IN (${ids}) AND ${where}`;
    case 'batches':
      return raw.sql`DELETE FROM collection_batches b
        WHERE b.id IN (${ids}) AND ${where}`;
    case 'segmentRuns':
      return raw.sql`DELETE FROM search_segment_runs u
        WHERE u.id IN (${ids}) AND ${where}`;
  }
}

/** A Postgres array literal of uuids (they come from the database). */
function uuidArray(ids: readonly string[]): string {
  return `{${ids.join(',')}}`;
}

/**
 * A walk longer than this is a cycle (or data too odd to trust): its unit is
 * held, so bad data can neither hang the sweep nor be deleted.
 */
const MAX_DEPTH = 64;

/**
 * Every job of a unit that isn't held, as `(id, root)`. A unit is the jobs
 * whose walk up `parentJobId`, then `mergedIntoId`, ends at the same root.
 * `count` and `deleteSome` both splice this, so they never disagree.
 *
 * Besides the spec's three holds (seen in the window, applied in the hold,
 * an email in the hold), a unit is held when deleting it could fail on a
 * Restrict key from a row outside it: a parent or merge key from a job of
 * another unit, or a match, facts or conflict row of another unit that reads
 * one of its extractions. Only the unit pointed at is held: the pointing unit
 * goes first, and its target in a later sweep.
 */
function deletableUnitJobs(raw: Raw, c: RetentionCutoffs) {
  const window = c.window.toISOString();
  const hold = c.hold.toISOString();
  return raw.sql`WITH RECURSIVE up(id, root, depth) AS (
      SELECT j.id, j.id, 0 FROM normalized_jobs j
      UNION ALL
      SELECT up.id, COALESCE(j."parentJobId", j."mergedIntoId"), up.depth + 1
      FROM up JOIN normalized_jobs j ON j.id = up.root
      WHERE COALESCE(j."parentJobId", j."mergedIntoId") IS NOT NULL
        AND up.depth < ${MAX_DEPTH}::int4),
    member AS (
      SELECT DISTINCT ON (id) id, root, depth FROM up ORDER BY id, depth DESC),
    held(root) AS (
      SELECT m.root FROM member m JOIN normalized_jobs j ON j.id = m.id
      WHERE m.depth >= ${MAX_DEPTH}::int4
        OR j."lastSeenAt" >= ${window}::timestamptz
      UNION
      SELECT m.root FROM member m JOIN job_decisions d ON d."jobId" = m.id
      WHERE d.status = 'applied' AND d."decidedAt" >= ${hold}::timestamptz
      UNION
      SELECT m.root FROM member m JOIN email_sends s ON s."jobId" = m.id
      WHERE s."createdAt" >= ${hold}::timestamptz
      UNION
      SELECT m.root FROM member m JOIN email_sends s ON s."postJobId" = m.id
      WHERE s."createdAt" >= ${hold}::timestamptz
      UNION
      SELECT t.root FROM normalized_jobs j
      JOIN member m ON m.id = j.id
      JOIN member t ON t.id = j."parentJobId"
      WHERE t.root <> m.root
      UNION
      SELECT t.root FROM normalized_jobs j
      JOIN member m ON m.id = j.id
      JOIN member t ON t.id = j."mergedIntoId"
      WHERE t.root <> m.root
      UNION
      SELECT m.root FROM job_extractions e
      JOIN member m ON m.id = e."jobId"
      JOIN job_matches x ON x."extractionId" = e.id
      JOIN member xm ON xm.id = x."jobId"
      WHERE xm.root <> m.root
      UNION
      SELECT m.root FROM job_extractions e
      JOIN member m ON m.id = e."jobId"
      JOIN job_facts x ON x."extractionId" = e.id
      JOIN member xm ON xm.id = x."jobId"
      WHERE xm.root <> m.root
      UNION
      SELECT m.root FROM job_extractions e
      JOIN member m ON m.id = e."jobId"
      JOIN job_fact_conflicts x ON x."extractionId" = e.id
      JOIN member xm ON xm.id = x."jobId"
      WHERE xm.root <> m.root)
    SELECT m.id, m.root FROM member m
    WHERE NOT EXISTS (SELECT 1 FROM held h WHERE h.root = m.root)`.returnsRow({
    id: UUID,
    root: UUID,
  });
}

/**
 * The order to delete a unit's jobs in: groups, each one `DELETE`, where no
 * job references a job of its own or a later group. A job's level is one
 * more than the highest level it points at (parent or merge target), so the
 * highest level goes first. `null` on a cycle.
 */
function deletionLevels(
  jobs: readonly {
    id: string;
    parentJobId: string | null;
    mergedIntoId: string | null;
  }[],
): string[][] | null {
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const level = new Map<string, number>();
  const visiting = new Set<string>();
  const levelOf = (id: string): number | null => {
    const known = level.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return null;
    visiting.add(id);
    let l = 0;
    const j = byId.get(id);
    for (const target of [j?.parentJobId, j?.mergedIntoId]) {
      if (!target || !byId.has(target)) continue;
      const t = levelOf(target);
      if (t === null) return null;
      l = Math.max(l, t + 1);
    }
    visiting.delete(id);
    level.set(id, l);
    return l;
  };
  const groups: string[][] = [];
  for (const j of jobs) {
    const l = levelOf(j.id);
    if (l === null) return null;
    (groups[l] ??= []).push(j.id);
  }
  return groups.filter(Boolean).reverse();
}

@Injectable()
export class PrismaRetentionRepository extends RetentionRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  async sizes(): Promise<{ table: string; rows: number; bytes: number }[]> {
    const { raw } = this.database.db;
    // A fixed list of literal statements: no table name is ever a parameter.
    const row = (table: string, statement: ReturnType<Raw['sql']>) =>
      this.database.db
        .query(statement.returnsRow({ rows: FLOAT, bytes: FLOAT }).build())
        .then(([r]) => ({
          table,
          rows: Number(r?.rows ?? 0),
          bytes: Number(r?.bytes ?? 0),
        }));
    const tables = await Promise.all([
      row(
        'raw_item_versions',
        raw.sql`SELECT count(*)::float8 AS rows, pg_total_relation_size('raw_item_versions')::float8 AS bytes FROM raw_item_versions`,
      ),
      row(
        'raw_item_sightings',
        raw.sql`SELECT count(*)::float8 AS rows, pg_total_relation_size('raw_item_sightings')::float8 AS bytes FROM raw_item_sightings`,
      ),
      row(
        'raw_items',
        raw.sql`SELECT count(*)::float8 AS rows, pg_total_relation_size('raw_items')::float8 AS bytes FROM raw_items`,
      ),
      row(
        'normalized_versions',
        raw.sql`SELECT count(*)::float8 AS rows, pg_total_relation_size('normalized_versions')::float8 AS bytes FROM normalized_versions`,
      ),
      row(
        'normalized_jobs',
        raw.sql`SELECT count(*)::float8 AS rows, pg_total_relation_size('normalized_jobs')::float8 AS bytes FROM normalized_jobs`,
      ),
      row(
        'normalized_job_sources',
        raw.sql`SELECT count(*)::float8 AS rows, pg_total_relation_size('normalized_job_sources')::float8 AS bytes FROM normalized_job_sources`,
      ),
      row(
        'job_extractions',
        raw.sql`SELECT count(*)::float8 AS rows, pg_total_relation_size('job_extractions')::float8 AS bytes FROM job_extractions`,
      ),
      row(
        'processing_attempts',
        raw.sql`SELECT count(*)::float8 AS rows, pg_total_relation_size('processing_attempts')::float8 AS bytes FROM processing_attempts`,
      ),
      row(
        'job_matches',
        raw.sql`SELECT count(*)::float8 AS rows, pg_total_relation_size('job_matches')::float8 AS bytes FROM job_matches`,
      ),
      row(
        'collection_batches',
        raw.sql`SELECT count(*)::float8 AS rows, pg_total_relation_size('collection_batches')::float8 AS bytes FROM collection_batches`,
      ),
      row(
        'search_segment_runs',
        raw.sql`SELECT count(*)::float8 AS rows, pg_total_relation_size('search_segment_runs')::float8 AS bytes FROM search_segment_runs`,
      ),
    ]);
    tables.sort((a, b) => b.bytes - a.bytes);
    // The batch files, from storage's own table (read-only). A database
    // with no storage schema has no file line.
    const [storage] = await this.database.db.query(
      raw.sql`SELECT to_regclass('storage.objects') IS NOT NULL AS present`
        .returnsRow({ present: BOOL })
        .build(),
    );
    if (storage?.present !== true) return tables;
    const files = await row(
      'batch files',
      raw.sql`SELECT count(*)::float8 AS rows,
          coalesce(sum((o.metadata->>'size')::bigint), 0)::float8 AS bytes
        FROM storage.objects o WHERE o.bucket_id = ${ingestConfig.bucket}`,
    );
    return [...tables, files];
  }

  async batchFileFolders(
    c: RetentionCutoffs,
    from: Date | null,
  ): Promise<{ channel: string; day: string }[]> {
    const { raw } = this.database.db;
    // Whole UTC days before the cutoff's own day, as the batches step; a
    // folder that still holds a pending batch stays until it is ingested.
    const rows = await this.database.db.query(
      raw.sql`SELECT b.channel::text AS channel,
          to_char(b."observedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
        FROM collection_batches b
        WHERE b."observedAt" < ${beforeCutoffDay(raw, c)}
          AND (${from === null}::bool
            OR b."observedAt" >= ${utcDayStart(raw, from ?? c.window)})
        GROUP BY 1, 2
        HAVING bool_and(b.status <> 'pending')
        ORDER BY channel, day`
        .returnsRow({ channel: 'pg/text@1', day: 'pg/text@1' })
        .build(),
    );
    return rows.map((r) => ({
      channel: r.channel as string,
      day: r.day as string,
    }));
  }

  async count(step: RetentionStep, c: RetentionCutoffs): Promise<number> {
    const { raw } = this.database.db;
    let rows;
    if (step === 'units') rows = deletableUnitJobs(raw, c);
    else if (isHistory(step)) rows = candidateIds(raw, step, c, ALL);
    else throw new Error('not implemented');
    const [row] = await this.database.db.query(
      raw.sql`SELECT count(*)::int4 AS n FROM (${rows}) c`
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
    if (step === 'units') return this.deleteUnits(c, limit);
    if (!isHistory(step)) throw new Error('not implemented');
    const { raw } = this.database.db;
    const statement = deleteHistory(raw, step, c, limit);
    const result = await this.database.db.execute(
      statement.affectedCount().build(),
    );
    return result.affectedRows;
  }

  /** At most `limit` units, each in its own transaction. */
  private async deleteUnits(
    c: RetentionCutoffs,
    limit: number,
  ): Promise<number> {
    const { raw } = this.database.db;
    const rows = await this.database.db.query(
      raw.sql`SELECT id, root FROM (
          SELECT d.id, d.root, dense_rank() OVER (ORDER BY d.root) AS r
          FROM (${deletableUnitJobs(raw, c)}) d) x
        WHERE x.r <= ${limit}::int4`
        .returnsRow({ id: UUID, root: UUID })
        .build(),
    );
    const units = new Map<string, string[]>();
    for (const row of rows) {
      const root = row.root as string;
      units.set(root, [...(units.get(root) ?? []), row.id as string]);
    }
    let deleted = 0;
    for (const ids of units.values()) deleted += await this.deleteUnit(ids, c);
    return deleted;
  }

  /**
   * Deletes one unit, or nothing when it changed since it was picked. Its
   * jobs and extractions are locked first (`FOR UPDATE` blocks the key
   * checks of any new row pointing at them, and every update of a job), then
   * the unit is checked again, so a job seen or applied to meanwhile stays.
   */
  private async deleteUnit(
    unit: string[],
    c: RetentionCutoffs,
  ): Promise<number> {
    // Raw SQL takes scalars only: the ids travel as an array literal.
    const ids = uuidArray(unit);
    const window = c.window.toISOString();
    const hold = c.hold.toISOString();
    // A deadlock or serialization failure re-runs the unit from the start;
    // after the last retry the error stops the step.
    return inRetriedTransaction(this.database, async (tx) => {
      const run = (statement: ReturnType<Raw['sql']>) =>
        tx.execute(statement.affectedCount().build());
      const jobs = await tx.query(
        tx.raw.sql`SELECT id, "parentJobId", "mergedIntoId" FROM normalized_jobs
          WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`
          .returnsRow({ id: UUID, parentJobId: UUID, mergedIntoId: UUID })
          .build(),
      );
      if (jobs.length !== unit.length) return 0;
      await run(
        tx.raw.sql`SELECT id FROM job_extractions
          WHERE "jobId" = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`,
      );
      const [check] = await tx.query(
        tx.raw.sql`SELECT (
            EXISTS (SELECT 1 FROM normalized_jobs j
              WHERE j.id = ANY(${ids}::uuid[])
                AND j."lastSeenAt" >= ${window}::timestamptz)
            OR EXISTS (SELECT 1 FROM normalized_jobs k
              WHERE (k."parentJobId" = ANY(${ids}::uuid[])
                  OR k."mergedIntoId" = ANY(${ids}::uuid[]))
                AND k.id <> ALL(${ids}::uuid[]))
            OR EXISTS (SELECT 1 FROM job_decisions d
              WHERE d."jobId" = ANY(${ids}::uuid[]) AND d.status = 'applied'
                AND d."decidedAt" >= ${hold}::timestamptz)
            OR EXISTS (SELECT 1 FROM email_sends s
              WHERE (s."jobId" = ANY(${ids}::uuid[])
                  OR s."postJobId" = ANY(${ids}::uuid[]))
                AND s."createdAt" >= ${hold}::timestamptz)
            OR EXISTS (SELECT 1 FROM job_extractions e
              JOIN job_matches x ON x."extractionId" = e.id
              WHERE e."jobId" = ANY(${ids}::uuid[])
                AND x."jobId" <> ALL(${ids}::uuid[]))
            OR EXISTS (SELECT 1 FROM job_extractions e
              JOIN job_facts x ON x."extractionId" = e.id
              WHERE e."jobId" = ANY(${ids}::uuid[])
                AND x."jobId" <> ALL(${ids}::uuid[]))
            OR EXISTS (SELECT 1 FROM job_extractions e
              JOIN job_fact_conflicts x ON x."extractionId" = e.id
              WHERE e."jobId" = ANY(${ids}::uuid[])
                AND x."jobId" <> ALL(${ids}::uuid[]))
          ) AS held`
          .returnsRow({ held: BOOL })
          .build(),
      );
      if (check?.held !== false) return 0;
      const levels = deletionLevels(
        jobs.map((j) => ({
          id: j.id as string,
          parentJobId: (j.parentJobId as string | null) ?? null,
          mergedIntoId: (j.mergedIntoId as string | null) ?? null,
        })),
      );
      if (!levels) return 0;
      // The Restrict keys onto the unit's extractions and jobs go first;
      // every other key onto them cascades or sets null.
      await run(
        tx.raw
          .sql`DELETE FROM processing_attempts WHERE "jobId" = ANY(${ids}::uuid[])`,
      );
      await run(
        tx.raw.sql`DELETE FROM job_facts WHERE "jobId" = ANY(${ids}::uuid[])`,
      );
      await run(
        tx.raw
          .sql`DELETE FROM job_fact_conflicts WHERE "jobId" = ANY(${ids}::uuid[])`,
      );
      await run(
        tx.raw.sql`DELETE FROM job_matches WHERE "jobId" = ANY(${ids}::uuid[])`,
      );
      await run(
        tx.raw.sql`UPDATE normalized_jobs SET "currentExtractionId" = NULL
          WHERE id = ANY(${ids}::uuid[]) AND "currentExtractionId" IS NOT NULL`,
      );
      await run(
        tx.raw
          .sql`DELETE FROM job_extractions WHERE "jobId" = ANY(${ids}::uuid[])`,
      );
      await run(
        tx.raw
          .sql`DELETE FROM normalized_job_sources WHERE "jobId" = ANY(${ids}::uuid[])`,
      );
      let deleted = 0;
      for (const level of levels) {
        const result = await run(
          tx.raw
            .sql`DELETE FROM normalized_jobs WHERE id = ANY(${uuidArray(level)}::uuid[])`,
        );
        deleted += result.affectedRows;
      }
      return deleted;
    });
  }
}
