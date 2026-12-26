import { Injectable, Logger } from '@nestjs/common';
import type { DatabaseTransaction } from '@xjobs/database';
import { DatabaseService } from 'src/database';
import { FACTS_VERSION } from 'src/modules/facts/config/facts.config';
import { inRetriedTransaction } from 'src/modules/ingest/repositories/raw.repository';
import { MATCHER_VERSION } from '../config/matcher.config';
import {
  matchable,
  notExpired,
  OUT_OF_DATE,
  STALE_FACTS,
  STALE_ROW,
} from '../repositories/staleness.sql';
import { MATCH_REQUESTS } from './requests.config';

export type RequestKind = 'job' | 'profile' | 'searches' | 'all';

/** A line of `match_requests` this worker holds until `claimedUntil`. */
export interface ClaimedRequest {
  id: string;
  kind: RequestKind;
  jobId: string | null;
  profileId: string | null;
  force: boolean;
  /** Raised by each new request, so a change made during the run is seen when it ends. */
  seq: number;
  /** This attempt included. */
  attempts: number;
  /** Also the claim's token: another claim of the line has another value. */
  claimedUntil: Date;
}

/** Every read and write of `match_requests` that the engine makes. */
export abstract class MatchRequestsRepository {
  /** Takes the next ready line and counts the attempt; null when none is ready. */
  abstract claim(): Promise<ClaimedRequest | null>;
  /** Deletes the line if `seq` is unchanged, else ends the lease. True when deleted. */
  abstract finish(line: ClaimedRequest): Promise<boolean>;
  /**
   * Ends the lease and sets when the line is tried again, or that it is not. A line this worker
   * no longer holds is left alone; the result then says how it stands, `retry` when it is gone.
   */
  abstract fail(
    line: ClaimedRequest,
    error: string,
  ): Promise<'retry' | 'failed' | 'requested_again'>;
  /** Inserts the job lines and finishes the line, in one transaction. Returns how many lines. */
  abstract expand(line: ClaimedRequest): Promise<number>;
  /** The job's line, without claiming it: for a run started by Redis. */
  abstract peek(
    jobId: string,
  ): Promise<{ id: string; seq: number; force: boolean } | null>;
  /** Deletes the line unless it was asked for again since `seq` was read. True when deleted. */
  abstract deleteIfUnchanged(id: string, seq: number): Promise<boolean>;
  /**
   * Asks for the jobs that exist; `skipFailed` leaves out those whose line failed. Returns how
   * many were asked for.
   */
  abstract requestJobs(
    jobIds: string[],
    opts: {
      reason: string;
      force: boolean;
      priority: number;
      skipFailed?: boolean;
    },
  ): Promise<number>;
  /** Asks for the searches of the profiles that exist, after fresh changes. Returns how many. */
  abstract requestSearches(
    profileIds: string[],
    reason: string,
  ): Promise<number>;
  /** Writes the `all` line when the code's rules are newer than the last requested. */
  abstract requestNewRules(): Promise<'requested' | 'rolled_back' | 'current'>;
}

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const BOOL = 'pg/bool@1';
const INT = 'pg/int4@1';
const TIMESTAMP = 'pg/timestamptz-date@1';

/** The priority of expanded lines and of what a check asks for: after fresh changes, at 0. */
export const AFTER_FRESH = 1;
const MAX_ERROR_LENGTH = 500;

/** A Postgres array literal: the raw tag takes no array parameter. */
export const uuidArray = (ids: string[]) => `{${ids.join(',')}}`;

export interface JobToRequest {
  jobId: string;
  reason: string;
  force: boolean;
}

/**
 * `requestJobs` on a given transaction, with a reason and force per job; name each job once. One
 * statement for all of them, so the jobs and then their lines are locked in id order.
 */
export async function requestJobsIn(
  tx: DatabaseTransaction,
  jobs: JobToRequest[],
  opts: { priority: number; skipFailed?: boolean },
): Promise<number> {
  if (jobs.length === 0) return 0;
  // The jobs are locked, in id order, before their lines.
  const asked = await tx.query(
    tx.raw.sql`WITH picked AS MATERIALIZED (
        SELECT j.id, a.reason, a.force FROM normalized_jobs j
        JOIN jsonb_to_recordset(${JSON.stringify(jobs)}::jsonb)
          AS a("jobId" uuid, reason text, force boolean) ON a."jobId" = j.id
        WHERE NOT (${opts.skipFailed ?? false}::boolean AND EXISTS (
            SELECT 1 FROM match_requests r
            WHERE r.kind = 'job' AND r.target = j.id::text AND r."failedAt" IS NOT NULL))
        ORDER BY j.id FOR KEY SHARE OF j
      )
      SELECT id, request_match('job', id, reason, ${opts.priority}::int, force)::text AS done
      FROM picked`
      .returnsRow({ id: UUID, done: TEXT })
      .build(),
  );
  return asked.length;
}

/** `requestSearches` on a given transaction. */
export async function requestSearchesIn(
  tx: DatabaseTransaction,
  profileIds: string[],
  reason: string,
): Promise<number> {
  if (profileIds.length === 0) return 0;
  const asked = await tx.query(
    tx.raw.sql`WITH picked AS MATERIALIZED (
        SELECT id FROM profiles WHERE id = ANY(${uuidArray(profileIds)}::text::uuid[])
        ORDER BY id FOR KEY SHARE
      )
      SELECT id, request_match('searches', id, ${reason}::text, ${AFTER_FRESH}::int,
        false)::text AS done
      FROM picked`
      .returnsRow({ id: UUID, done: TEXT })
      .build(),
  );
  return asked.length;
}

@Injectable()
export class PrismaMatchRequestsRepository extends MatchRequestsRepository {
  private readonly logger = new Logger(PrismaMatchRequestsRepository.name);

  constructor(private readonly database: DatabaseService) {
    super();
  }

  private get db() {
    return this.database.db;
  }

  async claim(): Promise<ClaimedRequest | null> {
    await this.failSpentLeases();
    const { raw } = this.db;
    // `attempts` is tested again: a fifth lease may run out between the two statements.
    const [row] = await this.db.query(
      raw.sql`UPDATE match_requests r SET attempts = r.attempts + 1,
          "claimedUntil" = now() + ${MATCH_REQUESTS.leaseMs}::int * interval '1 millisecond'
        WHERE r.id = (
          SELECT q.id FROM match_requests q
          WHERE q."failedAt" IS NULL AND (q."notBefore" IS NULL OR q."notBefore" <= now())
            AND (q."claimedUntil" IS NULL OR q."claimedUntil" <= now())
            AND q.attempts < ${MATCH_REQUESTS.maxAttempts}::int
            -- A role waits for its post: the new verdict and roles are not stored yet.
            AND NOT EXISTS (
              SELECT 1 FROM normalized_jobs j JOIN normalized_jobs p ON p.id = j."parentJobId"
              WHERE j.id = q."jobId" AND p."processingStatus" = 'processing')
          ORDER BY q.priority, q."position", q."createdAt"
          LIMIT 1 FOR UPDATE OF q SKIP LOCKED)
        RETURNING r.id, r.kind, r."jobId", r."profileId", r.force, r.seq, r.attempts,
          r."claimedUntil"`
        .returnsRow({
          id: UUID,
          kind: TEXT,
          jobId: UUID,
          profileId: UUID,
          force: BOOL,
          seq: INT,
          attempts: INT,
          claimedUntil: TIMESTAMP,
        })
        .build(),
    );
    if (!row) return null;
    return {
      id: row.id as string,
      kind: row.kind as RequestKind,
      jobId: (row.jobId as string | null) ?? null,
      profileId: (row.profileId as string | null) ?? null,
      force: row.force as boolean,
      seq: row.seq as number,
      attempts: row.attempts as number,
      // The column keeps milliseconds, so the Date is exact.
      claimedUntil: row.claimedUntil as Date,
    };
  }

  /** Fails the lines whose last attempt never ended: the worker died, maybe because of them. */
  private async failSpentLeases(): Promise<void> {
    const { raw } = this.db;
    const failed = await this.db.query(
      raw.sql`UPDATE match_requests SET "failedAt" = now(), "claimedUntil" = NULL,
          "updatedAt" = now(), "lastError" = COALESCE("lastError", 'the lease ran out')
        WHERE id IN (
          SELECT id FROM match_requests
          WHERE "failedAt" IS NULL AND attempts >= ${MATCH_REQUESTS.maxAttempts}::int
            AND "claimedUntil" <= now()
          ORDER BY id FOR UPDATE SKIP LOCKED)
        RETURNING kind, target`
        .returnsRow({ kind: TEXT, target: TEXT })
        .build(),
    );
    for (const { kind, target } of failed)
      this.logger.error(
        `Match request ${kind} ${target} failed: the lease of its last attempt ran out`,
      );
  }

  async finish(line: ClaimedRequest): Promise<boolean> {
    return this.finishIn(this.db, line);
  }

  private async finishIn(
    db: Pick<DatabaseTransaction, 'raw' | 'execute'>,
    line: ClaimedRequest,
  ): Promise<boolean> {
    if (await this.deleteIn(db, line.id, line.seq)) return true;
    await db.execute(
      db.raw
        .sql`UPDATE match_requests SET "claimedUntil" = NULL, "updatedAt" = now()
          WHERE id = ${line.id}::uuid
            AND "claimedUntil" = ${line.claimedUntil.toISOString()}::text::timestamptz`
        .affectedCount()
        .build(),
    );
    return false;
  }

  private async deleteIn(
    db: Pick<DatabaseTransaction, 'raw' | 'execute'>,
    id: string,
    seq: number,
  ): Promise<boolean> {
    const { affectedRows } = await db.execute(
      db.raw
        .sql`DELETE FROM match_requests WHERE id = ${id}::uuid AND seq = ${seq}::int`
        .affectedCount()
        .build(),
    );
    return affectedRows === 1;
  }

  async fail(
    line: ClaimedRequest,
    error: string,
  ): Promise<'retry' | 'failed' | 'requested_again'> {
    const { raw } = this.db;
    // Postgres text takes no NUL.
    const message = error.replaceAll('\u0000', '').slice(0, MAX_ERROR_LENGTH);
    const last = line.attempts >= MATCH_REQUESTS.maxAttempts;
    const delayMs = last ? 0 : MATCH_REQUESTS.retryDelaysMs[line.attempts - 1];
    // One statement, so a request that lands now is either seen here or resets what this wrote.
    // When `seq` moved, that request already cleared the failure: only the lease ends.
    await this.db.execute(
      raw.sql`UPDATE match_requests r SET "claimedUntil" = NULL, "updatedAt" = now(),
          "lastError" = CASE WHEN r.seq = ${line.seq}::int THEN ${message}::text
                             ELSE r."lastError" END,
          "notBefore" = CASE WHEN r.seq = ${line.seq}::int AND NOT ${last}::boolean
                             THEN now() + ${delayMs}::int * interval '1 millisecond'
                             ELSE r."notBefore" END,
          "failedAt" = CASE WHEN r.seq = ${line.seq}::int AND ${last}::boolean THEN now()
                            ELSE r."failedAt" END
        WHERE r.id = ${line.id}::uuid
          AND r."claimedUntil" = ${line.claimedUntil.toISOString()}::text::timestamptz`
        .affectedCount()
        .build(),
    );
    const [now] = await this.db.query(
      raw.sql`SELECT seq, "failedAt" IS NOT NULL AS failed FROM match_requests
        WHERE id = ${line.id}::uuid`
        .returnsRow({ seq: INT, failed: BOOL })
        .build(),
    );
    if (!now) return 'retry';
    if (now.seq !== line.seq) return 'requested_again';
    return now.failed ? 'failed' : 'retry';
  }

  async expand(line: ClaimedRequest): Promise<number> {
    const { kind, profileId } = line;
    if (kind !== 'all' && (kind !== 'profile' || profileId === null))
      throw new Error(`a ${kind} request does not expand`);
    return inRetriedTransaction(this.database, async (tx) => {
      const { raw } = tx;
      // Read without a lock: a user's edit asks for this line, and would wait for all of this.
      const [own] = await tx.query(
        raw.sql`SELECT reason FROM match_requests WHERE id = ${line.id}::uuid`
          .returnsRow({ reason: TEXT })
          .build(),
      );
      // The profile was deleted, or another worker finished the line.
      if (!own) return 0;
      const needed =
        kind === 'all'
          ? OUT_OF_DATE(raw)
          : raw.sql`EXISTS (SELECT 1 FROM profiles p
              WHERE p.id = ${profileId as string}::uuid AND p.state = 'published'
                AND (${STALE_FACTS(raw)} OR (f.closed IS NOT TRUE AND ${STALE_ROW(raw)})))`.returns(
              BOOL,
            );
      // The jobs are locked before any line is, as everywhere: without it each new line's
      // foreign key would lock its job after the line. KEY SHARE does not block an update.
      // On a line that is there already this does what `request_match` does. DO NOTHING would lose
      // the change when that job is being decided right now, on what it was before.
      const { affectedRows } = await tx.execute(
        raw.sql`WITH picked AS MATERIALIZED (
            SELECT j.id, j."lastSeenAt" FROM normalized_jobs j
            JOIN job_extractions e ON e.id = j."currentExtractionId"
            LEFT JOIN job_facts f ON f."jobId" = j.id
            WHERE ${matchable(raw)} AND ${notExpired(raw)} AND ${needed}
            ORDER BY j.id FOR KEY SHARE OF j
          ), ranked AS (
            SELECT id, row_number() OVER (ORDER BY "lastSeenAt" DESC, id)::int AS place
            FROM picked
          )
          INSERT INTO match_requests AS r
            (id, kind, target, "jobId", reason, priority, "position", force)
          SELECT gen_random_uuid(), 'job', id::text, id, ${own.reason as string}::text,
            ${AFTER_FRESH}::int, place, false
          FROM ranked ORDER BY ranked.id
          ON CONFLICT (kind, target) DO UPDATE SET
            seq = r.seq + 1,
            priority = LEAST(r.priority, excluded.priority),
            "position" = LEAST(r."position", excluded."position"),
            force = r.force OR excluded.force,
            reason = excluded.reason,
            "updatedAt" = now(),
            attempts = 0,
            "lastError" = NULL,
            "notBefore" = NULL,
            "failedAt" = NULL`
          .affectedCount()
          .build(),
      );
      // Last: an edit made since the claim raised `seq`, and then the line stays.
      await this.finishIn(tx, line);
      return affectedRows;
    });
  }

  async peek(
    jobId: string,
  ): Promise<{ id: string; seq: number; force: boolean } | null> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT id, seq, force FROM match_requests
        WHERE kind = 'job' AND target = ${jobId}::uuid::text`
        .returnsRow({ id: UUID, seq: INT, force: BOOL })
        .build(),
    );
    return row
      ? {
          id: row.id as string,
          seq: row.seq as number,
          force: row.force as boolean,
        }
      : null;
  }

  async deleteIfUnchanged(id: string, seq: number): Promise<boolean> {
    return this.deleteIn(this.db, id, seq);
  }

  async requestJobs(
    jobIds: string[],
    opts: {
      reason: string;
      force: boolean;
      priority: number;
      skipFailed?: boolean;
    },
  ): Promise<number> {
    if (jobIds.length === 0) return 0;
    const { reason, force, ...rest } = opts;
    const jobs = [...new Set(jobIds)].map((jobId) => ({
      jobId,
      reason,
      force,
    }));
    return inRetriedTransaction(this.database, (tx) =>
      requestJobsIn(tx, jobs, rest),
    );
  }

  async requestSearches(profileIds: string[], reason: string): Promise<number> {
    if (profileIds.length === 0) return 0;
    return inRetriedTransaction(this.database, (tx) =>
      requestSearchesIn(tx, profileIds, reason),
    );
  }

  async requestNewRules(): Promise<'requested' | 'rolled_back' | 'current'> {
    return inRetriedTransaction(this.database, async (tx) => {
      const { raw } = tx;
      // A first start is an upgrade from version 0. The row is there to lock then, so of two
      // workers starting at once the second sees what the first saved.
      await tx.execute(
        raw.sql`INSERT INTO match_rules (id, "matcherVersion", "factsVersion")
          VALUES (1, 0, 0) ON CONFLICT (id) DO NOTHING`
          .affectedCount()
          .build(),
      );
      const [saved] = await tx.query(
        raw.sql`SELECT "matcherVersion", "factsVersion" FROM match_rules
          WHERE id = 1 FOR UPDATE`
          .returnsRow({ matcherVersion: INT, factsVersion: INT })
          .build(),
      );
      const matcher = saved.matcherVersion as number;
      const facts = saved.factsVersion as number;
      if (matcher === MATCHER_VERSION && facts === FACTS_VERSION)
        return 'current';
      const newer = MATCHER_VERSION > matcher || FACTS_VERSION > facts;
      await tx.execute(
        raw.sql`UPDATE match_rules SET "matcherVersion" = ${MATCHER_VERSION}::int,
            "factsVersion" = ${FACTS_VERSION}::int, "updatedAt" = now()
          WHERE id = 1`
          .affectedCount()
          .build(),
      );
      if (!newer) return 'rolled_back';
      await tx.query(
        raw.sql`SELECT request_match('all', NULL, 'new_rules', 0, false)::text AS done`
          .returnsRow({ done: TEXT })
          .build(),
      );
      return 'requested';
    });
  }
}
