import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { DatabaseTransaction } from '@xjobs/database';
import { DatabaseService } from 'src/database';
import { deleteJobMatches } from 'src/database/job-matches';
import { inRetriedTransaction } from 'src/modules/ingest/repositories/raw.repository';
import { INACTIVE } from '../repositories/staleness.sql';
import {
  AFTER_FRESH,
  requestJobsIn,
  requestSearchesIn,
  uuidArray,
  type JobToRequest,
} from '../requests/match-requests.repository';
import type { StaleTest } from './match-check.repository';

export type MatchCheckKind = 'stale' | 'recompute';

/** What a check found, in numbers. */
export interface FoundCounts {
  /** Every out-of-date job and every job with leftover matches, as `isClean` counts them. */
  stale: number;
  searchesBehind: number;
  failed: number;
  waiting: number;
  asked: number;
  sampled: number;
  recomputed: number;
  dropped: number;
  notComputed: number;
  /** Wrong facts and decisions, without the two kinds below, which are expected. */
  differences: number;
  rates: number;
  newCity: number;
}

/** What was written because of it. */
export interface RepairCounts {
  requestedJobs: number;
  requestedSearches: number;
  /** Rows of `job_matches`, not jobs. */
  deletedMatches: number;
}

export type CheckCounts = FoundCounts & RepairCounts;

/** Ids and field names only: never an error text or a posting. */
export interface CheckExample {
  found:
    | 'stale'
    | 'difference'
    | 'searches_behind'
    | 'failed'
    | 'waiting'
    | 'new_city';
  jobId?: string;
  profileId?: string;
  test?: StaleTest;
  fields?: string[];
  /** Of the difference, or of the line of `match_requests`. */
  kind?: string;
  target?: string;
}

export interface CheckRepairs {
  /** Each job once. */
  jobs: JobToRequest[];
  /** Profiles whose searches are asked for. */
  searches: string[];
  /** Merged or archived jobs whose matches are deleted. */
  leftover: string[];
}

/** The rows of `match_check_runs`, and the repairs stored together with them. */
export abstract class CheckRunsRepository {
  /** Stores a run that has not ended. Returns its id. */
  abstract start(kind: MatchCheckKind): Promise<string>;
  /** Makes the repairs and stores the result, in one transaction: both or neither. */
  abstract finish(
    id: string,
    result: {
      clean: boolean;
      counts: FoundCounts;
      examples: CheckExample[];
      repairs: CheckRepairs;
    },
  ): Promise<CheckCounts>;
  /** Ends a run that threw. `error` must hold no message text. */
  abstract fail(id: string, error: string): Promise<void>;
}

const UUID = 'pg/uuid@1';

@Injectable()
export class PrismaCheckRunsRepository extends CheckRunsRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  async start(kind: MatchCheckKind): Promise<string> {
    const { db } = this.database;
    const id = randomUUID();
    await db.execute(
      db.raw.sql`INSERT INTO match_check_runs (id, kind, "startedAt")
        VALUES (${id}::uuid, ${kind}::text, now())`
        .affectedCount()
        .build(),
    );
    return id;
  }

  async finish(
    id: string,
    result: {
      clean: boolean;
      counts: FoundCounts;
      examples: CheckExample[];
      repairs: CheckRepairs;
    },
  ): Promise<CheckCounts> {
    const { clean, examples, repairs } = result;
    return inRetriedTransaction(this.database, async (tx) => {
      const deletedMatches = await this.deleteLeftover(tx, repairs);
      const requestedJobs = await requestJobsIn(tx, repairs.jobs, {
        priority: AFTER_FRESH,
        skipFailed: true,
      });
      const requestedSearches = await requestSearchesIn(
        tx,
        repairs.searches,
        'check_searches',
      );
      const counts = {
        ...result.counts,
        requestedJobs,
        requestedSearches,
        deletedMatches,
      };
      const { affectedRows } = await tx.execute(
        tx.raw.sql`UPDATE match_check_runs SET "finishedAt" = clock_timestamp(),
            clean = ${clean}::boolean, counts = ${JSON.stringify(counts)}::jsonb,
            examples = ${JSON.stringify(examples)}::jsonb
          WHERE id = ${id}::uuid AND "finishedAt" IS NULL`
          .affectedCount()
          .build(),
      );
      // Undoes the repairs: none is made without its record.
      if (affectedRows !== 1)
        throw new Error(`no open run ${id} of the match check`);
      return counts;
    });
  }

  /**
   * Deletes the matches of the jobs that are still merged or archived. Returns how many.
   * The jobs asked for next are locked here too, so all of them are locked in id order.
   */
  private async deleteLeftover(
    tx: DatabaseTransaction,
    { leftover, jobs }: CheckRepairs,
  ): Promise<number> {
    if (leftover.length === 0) return 0;
    const locked = uuidArray([...leftover, ...jobs.map((j) => j.jobId)]);
    // Until the end no job becomes active again, and no decision is saved for one.
    await tx.query(
      tx.raw.sql`SELECT id FROM normalized_jobs
        WHERE id = ANY(${locked}::text::uuid[]) ORDER BY id FOR NO KEY UPDATE`
        .returnsRow({ id: UUID })
        .build(),
    );
    // Its own statement, so it reads the jobs as they are once locked.
    const inactive = await tx.query(
      tx.raw.sql`SELECT j.id FROM normalized_jobs j
        WHERE j.id = ANY(${uuidArray(leftover)}::text::uuid[]) AND ${INACTIVE(tx.raw)}`
        .returnsRow({ id: UUID })
        .build(),
    );
    return deleteJobMatches(
      tx,
      inactive.map((j) => j.id as string),
    );
  }

  async fail(id: string, error: string): Promise<void> {
    const { db } = this.database;
    // Not over a stored result: a commit may succeed and still look failed from here.
    await db.execute(
      db.raw
        .sql`UPDATE match_check_runs SET "finishedAt" = clock_timestamp(), clean = false,
          error = ${error}::text
        WHERE id = ${id}::uuid AND "finishedAt" IS NULL`
        .affectedCount()
        .build(),
    );
  }
}
