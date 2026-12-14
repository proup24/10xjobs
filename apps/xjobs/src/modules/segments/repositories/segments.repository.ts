import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { or } from '@prisma/orm-postgres/orm-client';
import type { Channel } from 'src/common/enums';
import { DatabaseService, type SearchSegmentRunRow } from 'src/database';

/** Whether the segment's results were collected and stored; ingest has its own status. */
/** `partial`: stored, but the actor said it did not finish; cursors stay. */
export type SegmentRunStatus = 'succeeded' | 'partial' | 'failed';

/** Per member builder: how many items its query returned. */
export interface SegmentQueryOutcome {
  returned: number;
}

/** The stored batch of a collected segment run; it starts `pending`. */
export interface NewCollectionBatch {
  id: string;
  storageKey: string;
  formatVersion: 1 | 2;
  observedAt: Date;
  itemCount: number;
  actor: string;
  apifyRunId: string | null;
}

/** One segment run as it is saved. */
export interface NewSegmentRun {
  channel: Channel;
  segmentKey: string;
  segmentHash: string;
  queryIds: string[];
  windowStart: Date;
  windowEnd: Date;
  startedAt: Date;
  finishedAt: Date;
  status: SegmentRunStatus;
  fetched: number;
  costMicroUsd: number | null;
  capped: boolean;
  truncatedQueryIds: string[];
  perQuery: Record<string, SegmentQueryOutcome>;
  /** What the source said matched each search, untouched; null when not reported. */
  searchTotals: unknown;
  error: string | null;
  /** The Apify run, once one started; null for a search that never started. */
  apifyRunId: string | null;
  /** When the cost was last read as final; null on write. */
  costFinalAt: Date | null;
}

/** A run whose cost Apify may still revise. */
export interface UnsettledCost {
  id: string;
  apifyRunId: string;
  finishedAt: Date;
}

/**
 * One collection tick (one `collect(channel)` call) as logged: the builders it
 * planned and those that finished cleanly. `tickAt` is the tick's `until`.
 */
export interface NewCollectionTick {
  channel: Channel;
  tickAt: Date;
  plannedQueryIds: string[];
  doneQueryIds: string[];
  finishedAt: Date;
}

/** Why a member was not claimed. */
/** A failed run as `db:recover-run` reads it. */
export interface RecoverableRun {
  run: SearchSegmentRunRow;
  /** Whether a batch is already recorded for the run. */
  hasBatch: boolean;
  /** The run's queries that still exist, in the run's order. */
  queries: { id: string; keyword: string; params: Record<string, unknown> }[];
}

export type ClaimSkipReason = 'in-flight' | 'already-covered';

/** The interval a run claims its members for. */
export interface ClaimWindow {
  since: Date;
  until: Date;
}

export interface ClaimResult {
  /** Members this run now owns, with their cursor as of the claim. */
  claimed: { id: string; coveredUntil: Date | null }[];
  skipped: { id: string; reason: ClaimSkipReason }[];
}

/** Saves segment runs, moves builder collection cursors and holds collection claims. */
export abstract class SearchSegmentsRepository {
  /**
   * Claims, for `runId`, every member that is active, not already covered up
   * to `until`, and not held by a live claim whose interval overlaps `window`.
   * Members it cannot claim are skipped; only the first run collects them.
   */
  abstract claim(
    runId: string,
    queryIds: string[],
    window: ClaimWindow,
    leaseMs: number,
  ): Promise<ClaimResult>;
  /** Clears the claims `runId` holds; never another run's. */
  abstract releaseClaims(runId: string): Promise<void>;
  /** A run with no batch, such as a failed one; releases the run's claims. */
  abstract recordRun(run: NewSegmentRun & { id: string }): Promise<void>;
  /**
   * In one transaction: the run, its pending batch, the cursors of `advance`
   * moved to the run's `windowEnd`, and the run's claims released. All of
   * them land, or none.
   */
  abstract recordCollectedRun(
    run: NewSegmentRun & { id: string },
    batch: NewCollectionBatch,
    advance: string[],
  ): Promise<void>;
  /** Sets `status` to failed and `error` on those runs only; batches and cursors stay. */
  abstract markRunsFailed(runIds: string[], error: string): Promise<void>;
  /** Sets each builder's `coveredUntil` to `until`; never moves a cursor back. */
  abstract advanceCursors(queryIds: string[], until: Date): Promise<void>;
  /** Sets `pausedAt` to `at` on those builders that are not paused yet; returns how many changed. */
  abstract markPaused(queryIds: string[], at: Date): Promise<number>;
  /**
   * Wakes the channel's active builders that are paused but not in `pausedIds`
   * (the set the caller just read): `coveredUntil` becomes `cursor`, never
   * earlier than it was, and a never-collected builder gets it too, so a
   * return starts fresh instead of at the initial look-back. Clears
   * `pausedAt`, leaves claims alone, and returns the woken ids.
   */
  abstract wake(
    channel: Channel,
    pausedIds: ReadonlySet<string>,
    cursor: Date,
  ): Promise<string[]>;
  /**
   * The cost, in micro-USD, of the channel's runs started at or after `since`.
   * A run with no recorded cost counts as `nullCostMicroUsd`.
   */
  abstract spentMicroUsd(
    channel: Channel,
    since: Date,
    nullCostMicroUsd: number,
  ): Promise<number>;
  /**
   * The channel's runs with an Apify run id whose cost is not yet final and
   * that finished at or after `finishedSince`.
   */
  abstract unsettledCosts(
    channel: Channel,
    finishedSince: Date,
  ): Promise<UnsettledCost[]>;
  /** Stores a run's re-read cost; `finalAt` is null while Apify may still revise it. */
  abstract settleCost(
    id: string,
    costMicroUsd: number,
    finalAt: Date | null,
  ): Promise<void>;
  /**
   * Logs a tick. A tick already logged for the same channel and tick time is
   * replaced (its arrays and `finishedAt`), never an error.
   */
  abstract recordTick(tick: NewCollectionTick): Promise<void>;
  /** The run with its batch flag and surviving queries, or null when unknown. */
  abstract findRunForRecovery(runId: string): Promise<RecoverableRun | null>;
  /**
   * Records a recovered run's batch as `pending`. The run keeps its status and
   * error, and no cursor moves. Rejects a second batch for the run.
   */
  abstract recordRecoveredBatch(
    run: { id: string; channel: Channel },
    batch: NewCollectionBatch,
  ): Promise<void>;
}

@Injectable()
export class PrismaSearchSegmentsRepository extends SearchSegmentsRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  /**
   * One UPDATE, so the check and the write are atomic. Two runs claiming the
   * same builder both find it free, but the second blocks on the row lock the
   * first UPDATE takes; once the first commits, Postgres re-checks the WHERE
   * against the new row version (READ COMMITTED re-evaluation), sees the live
   * claim, and skips the row. The follow-up read only labels the skips.
   */
  async claim(
    runId: string,
    queryIds: string[],
    window: ClaimWindow,
    leaseMs: number,
  ): Promise<ClaimResult> {
    if (queryIds.length === 0) return { claimed: [], skipped: [] };
    const { db } = this.database;
    const { raw } = db;
    // Raw SQL takes scalars only: the ids travel as an array literal, times as ISO text.
    const ids = `{${queryIds.join(',')}}`;
    const since = window.since.toISOString();
    const until = window.until.toISOString();
    const rows = await db.query(
      raw.sql`UPDATE query_search_builder SET
          "claimRunId" = ${runId}::uuid,
          "claimWindowStart" = ${since}::timestamptz,
          "claimWindowEnd" = ${until}::timestamptz,
          "claimExpiresAt" = now() + make_interval(secs => ${leaseMs / 1000}::float8)
        WHERE id = ANY(${ids}::uuid[])
          AND "isActive" AND NOT "isDeleted"
          AND ("coveredUntil" IS NULL OR "coveredUntil" < ${until}::timestamptz)
          AND ("claimExpiresAt" IS NULL OR "claimExpiresAt" <= now()
            OR "claimWindowEnd" <= ${since}::timestamptz
            OR "claimWindowStart" >= ${until}::timestamptz)
        RETURNING id, "coveredUntil"`
        .returnsRow({ id: UUID, coveredUntil: TIMESTAMP })
        .build(),
    );
    const claimed = rows.map((row) => ({
      id: row.id as string,
      coveredUntil: (row.coveredUntil as Date | null) ?? null,
    }));
    const owned = new Set(claimed.map(({ id }) => id));
    const rest = queryIds.filter((id) => !owned.has(id));
    if (rest.length === 0) return { claimed, skipped: [] };
    const others = await db.orm.public.QuerySearchBuilder.where((row) =>
      row.id.in(rest),
    ).all();
    const covered = new Set(
      others
        .filter((row) => row.coveredUntil && row.coveredUntil >= window.until)
        .map((row) => row.id),
    );
    return {
      claimed,
      skipped: rest.map((id) => ({
        id,
        reason: covered.has(id) ? 'already-covered' : 'in-flight',
      })),
    };
  }

  async releaseClaims(runId: string): Promise<void> {
    await clearClaims(this.database.db.orm, runId);
  }

  async recordRun(run: NewSegmentRun & { id: string }): Promise<void> {
    await this.database.db.transaction(async (tx) => {
      await tx.orm.public.SearchSegmentRun.create({
        ...run,
        perQuery: run.perQuery as unknown as SearchSegmentRunRow['perQuery'],
        searchTotals: (run.searchTotals ??
          null) as SearchSegmentRunRow['searchTotals'],
      });
      await clearClaims(tx.orm, run.id);
    });
  }

  async recordCollectedRun(
    run: NewSegmentRun & { id: string },
    batch: NewCollectionBatch,
    advance: string[],
  ): Promise<void> {
    await this.database.db.transaction(async (tx) => {
      await tx.orm.public.SearchSegmentRun.create({
        ...run,
        perQuery: run.perQuery as unknown as SearchSegmentRunRow['perQuery'],
        searchTotals: (run.searchTotals ??
          null) as SearchSegmentRunRow['searchTotals'],
      });
      await tx.orm.public.CollectionBatch.create({
        ...batch,
        channel: run.channel,
        segmentRunId: run.id,
        status: 'pending',
      });
      await moveCursors(tx.orm, advance, run.windowEnd);
      await clearClaims(tx.orm, run.id);
    });
  }

  async advanceCursors(queryIds: string[], until: Date): Promise<void> {
    await moveCursors(this.database.db.orm, queryIds, until);
  }

  async markRunsFailed(runIds: string[], error: string): Promise<void> {
    if (runIds.length === 0) return;
    const { db } = this.database;
    const { raw } = db;
    const ids = `{${runIds.join(',')}}`;
    await db.execute(
      raw.sql`UPDATE search_segment_runs SET status = 'failed', error = ${error}
        WHERE id = ANY(${ids}::uuid[])`
        .affectedCount()
        .build(),
    );
  }

  async markPaused(queryIds: string[], at: Date): Promise<number> {
    if (queryIds.length === 0) return 0;
    const { db } = this.database;
    const { raw } = db;
    const ids = `{${queryIds.join(',')}}`;
    const rows = await db.query(
      raw.sql`UPDATE query_search_builder SET "pausedAt" = ${at.toISOString()}::timestamptz
        WHERE id = ANY(${ids}::uuid[]) AND "pausedAt" IS NULL
        RETURNING id`
        .returnsRow({ id: UUID })
        .build(),
    );
    return rows.length;
  }

  async wake(
    channel: Channel,
    pausedIds: ReadonlySet<string>,
    cursor: Date,
  ): Promise<string[]> {
    const { db } = this.database;
    const { raw } = db;
    const keep = `{${[...pausedIds].join(',')}}`;
    const rows = await db.query(
      raw.sql`UPDATE query_search_builder SET
          "coveredUntil" = GREATEST(COALESCE("coveredUntil", ${cursor.toISOString()}::timestamptz), ${cursor.toISOString()}::timestamptz),
          "pausedAt" = NULL
        WHERE channel = ${channel}
          AND "isActive" AND NOT "isDeleted"
          AND "pausedAt" IS NOT NULL
          AND NOT (id = ANY(${keep}::uuid[]))
        RETURNING id`
        .returnsRow({ id: UUID })
        .build(),
    );
    return rows.map((row) => row.id as string);
  }

  async spentMicroUsd(
    channel: Channel,
    since: Date,
    nullCostMicroUsd: number,
  ): Promise<number> {
    const runs = await this.database.db.orm.public.SearchSegmentRun.where(
      (row) => row.channel.eq(channel),
    )
      .where((row) => row.startedAt.gte(since))
      .all();
    return runs.reduce(
      (total, run) => total + (run.costMicroUsd ?? nullCostMicroUsd),
      0,
    );
  }

  async unsettledCosts(
    channel: Channel,
    finishedSince: Date,
  ): Promise<UnsettledCost[]> {
    const runs = await this.database.db.orm.public.SearchSegmentRun.where(
      (row) => row.channel.eq(channel),
    )
      .where((row) => row.apifyRunId.isNotNull())
      .where((row) => row.costFinalAt.isNull())
      .where((row) => row.finishedAt.gte(finishedSince))
      .all();
    return runs.map((run) => ({
      id: run.id,
      apifyRunId: run.apifyRunId as string,
      finishedAt: run.finishedAt,
    }));
  }

  async settleCost(
    id: string,
    costMicroUsd: number,
    finalAt: Date | null,
  ): Promise<void> {
    await this.database.db.orm.public.SearchSegmentRun.where((row) =>
      row.id.eq(id),
    ).updateAll({ costMicroUsd, costFinalAt: finalAt });
  }

  async findRunForRecovery(runId: string): Promise<RecoverableRun | null> {
    const { orm } = this.database.db;
    const run = await orm.public.SearchSegmentRun.where({ id: runId }).first();
    if (!run) return null;
    const batch = await orm.public.CollectionBatch.where({
      segmentRunId: runId,
    }).first();
    const rows =
      run.queryIds.length === 0
        ? []
        : await orm.public.QuerySearchBuilder.where((row) =>
            row.id.in(run.queryIds),
          ).all();
    const byId = new Map(rows.map((row) => [row.id, row]));
    const queries = run.queryIds.flatMap((id) => {
      const row = byId.get(id);
      return row
        ? [
            {
              id: row.id,
              keyword: row.keyword,
              params: row.params as Record<string, unknown>,
            },
          ]
        : [];
    });
    return { run, hasBatch: batch != null, queries };
  }

  async recordRecoveredBatch(
    run: { id: string; channel: Channel },
    batch: NewCollectionBatch,
  ): Promise<void> {
    await this.database.db.orm.public.CollectionBatch.create({
      ...batch,
      channel: run.channel,
      segmentRunId: run.id,
      status: 'pending',
    });
  }

  async recordTick(tick: NewCollectionTick): Promise<void> {
    const { db } = this.database;
    const { raw } = db;
    // Raw SQL takes scalars only: the ids travel as array literals, times as ISO text.
    // The id is written here: `@onCreate` ids come from the ORM, not a column default.
    const planned = `{${tick.plannedQueryIds.join(',')}}`;
    const done = `{${tick.doneQueryIds.join(',')}}`;
    await db.execute(
      raw.sql`INSERT INTO collection_ticks (id, channel, "tickAt", "plannedQueryIds", "doneQueryIds", "finishedAt")
        VALUES (${randomUUID()}::uuid, ${tick.channel}::text, ${tick.tickAt.toISOString()}::timestamptz,
          ${planned}::uuid[], ${done}::uuid[], ${tick.finishedAt.toISOString()}::timestamptz)
        ON CONFLICT (channel, "tickAt") DO UPDATE SET
          "plannedQueryIds" = EXCLUDED."plannedQueryIds",
          "doneQueryIds" = EXCLUDED."doneQueryIds",
          "finishedAt" = EXCLUDED."finishedAt"`
        .affectedCount()
        .build(),
    );
  }
}

type Orm = DatabaseService['db']['orm'];

const TIMESTAMP = 'pg/timestamptz-date@1';
const UUID = 'pg/uuid@1';

async function clearClaims(orm: Orm, runId: string): Promise<void> {
  await orm.public.QuerySearchBuilder.where((row) =>
    row.claimRunId.eq(runId),
  ).updateAll({
    claimRunId: null,
    claimWindowStart: null,
    claimWindowEnd: null,
    claimExpiresAt: null,
  });
}

async function moveCursors(
  orm: Orm,
  queryIds: string[],
  until: Date,
): Promise<void> {
  if (queryIds.length === 0) return;
  await orm.public.QuerySearchBuilder.where((row) => row.id.in(queryIds))
    .where((row) => or(row.coveredUntil.isNull(), row.coveredUntil.lt(until)))
    .updateAll({ coveredUntil: until });
}
