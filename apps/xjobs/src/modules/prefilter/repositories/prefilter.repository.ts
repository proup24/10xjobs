import { Injectable } from '@nestjs/common';
import type { DatabaseTransaction } from '@xjobs/database';
import { DatabaseService } from 'src/database';
import { loadPlaceIndex } from 'src/modules/matcher/repositories/place-index';
import {
  hasLinkedInSourceSql,
  linkedInJobIds,
} from 'src/modules/processor/repositories/processor.repository';
import type { PlacesByArrangement } from 'src/modules/users/types/place.types';
import {
  listingCountryCodes,
  onSiteDemand,
  type OnSiteDemand,
  type PrefilterJob,
  type SkipReason,
} from '../rules/check';

/** A published profile whose recheck is due. */
export interface UncheckedProfile {
  id: string;
  matchVersion: number;
  changedAt: Date;
}

/** A listing the prefilter may check: never processed, not joined, in the processor's scope. */
export type UncheckedJob = PrefilterJob & { id: string };

/**
 * Every read and write the prefilter makes. It only ever looks at `pending`
 * listing jobs (`kind = 'job'`) in the processor's scope (an active job with a
 * LinkedIn job board or Indeed source, see `processorScopeSql`) that have no current
 * extraction and were not queued as `joined`: a job that was processed once,
 * a post, a post role or a joined job is never skipped.
 */
export abstract class PrefilterRepository {
  /**
   * Unchecked `pending` listings that could be skipped at all (tagged hybrid or
   * onsite, with a country, not remote-allowed), in the order
   * `listPendingInScope` claims them. A listing that passes whatever the demand
   * is never listed, so a backlog of them cannot hide skippable ones behind it.
   */
  abstract listUncheckedPending(limit: number): Promise<UncheckedJob[]>;
  /** The same test for one job; null when it is not one the prefilter may check. */
  abstract findUncheckedPending(jobId: string): Promise<UncheckedJob | null>;
  /** Where published profiles want hybrid or onsite work. Throws when it cannot be read. */
  abstract loadDemand(): Promise<OnSiteDemand>;
  /**
   * `pending` → `skipped` with `reason`, only while the job still passes the
   * `listUncheckedPending` test, carries the tag the reason names and has
   * exactly the `countryCodes` the check saw; false when it changed since (an
   * extraction, a claim, a join, a fold that added a place).
   */
  abstract markSkipped(
    jobId: string,
    reason: SkipReason,
    countryCodes: string[],
  ): Promise<boolean>;
  /**
   * `skipped` jobs first seen since `firstSeenSince`, not closed and not past
   * `expiresAt`, go back to `pending` as `reopened`, so the prefilter checks
   * them again; `processingSkip` stays for history. Returns how many.
   */
  abstract reopenSkipped(filter: { firstSeenSince: Date }): Promise<number>;
  /** How many jobs `reopenSkipped` would reopen, for a dry run. */
  abstract countReopenable(filter: { firstSeenSince: Date }): Promise<number>;
  /**
   * Published profiles whose `matchVersion` the prefilter has not rechecked
   * at yet (a new publish, or an edit such as the places), with when each
   * changed: the later of `publishedAt` and `updatedAt`. The web app's edits
   * do not always touch `updatedAt`, so this can be earlier than the change,
   * never later than the tick that reads it.
   */
  abstract listUnrecheckedProfiles(): Promise<UncheckedProfile[]>;
  /**
   * Records the version a profile was rechecked at. Writing it never bumps
   * `matchVersion` (the profile trigger leaves the column out).
   */
  abstract setRecheckedVersion(
    profileId: string,
    matchVersion: number,
  ): Promise<void>;
}

type Raw = DatabaseTransaction['raw'];

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const BOOL = 'pg/bool@1';
const JSONB = 'pg/jsonb@1';

const JOB_COLUMNS = {
  id: UUID,
  workplaceType: TEXT,
  countryCode: TEXT,
  places: JSONB,
  remoteAllowed: BOOL,
  title: TEXT,
  location: TEXT,
  descriptionText: TEXT,
} as const;

/** Never processed and not joined: the rows the prefilter may skip, on the job aliased `j`. */
function uncheckedSql(raw: Raw) {
  return raw.sql`j."processingStatus" = 'pending' AND j."currentExtractionId" IS NULL
    AND j."processingReason" IS DISTINCT FROM 'joined'`.returns('pg/bool@1');
}

/**
 * The first country of the job `j` as `listingCountryCodes` reads it: its `places`
 * entries' first non-null country, else its country column; uppercased.
 */
function firstCountrySql(raw: Raw) {
  return raw.sql`upper(COALESCE(
    (SELECT e->>'countryCode'
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(j.places) = 'array'
          THEN j.places ELSE '[]'::jsonb END) WITH ORDINALITY x(e, n)
      WHERE e->>'countryCode' <> '' ORDER BY n LIMIT 1),
    j."countryCode"))`.returns(TEXT);
}

/**
 * The countries of the job `j` as `listingCountryCodes` reads them, as a jsonb
 * array: its `places` entries' distinct non-empty countries in first-seen order,
 * else its country column; uppercased.
 */
function countryCodesSql(raw: Raw) {
  return raw.sql`COALESCE(
    (SELECT jsonb_agg(c ORDER BY first_n) FROM (
      SELECT upper(e->>'countryCode') AS c, min(n) AS first_n
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(j.places) = 'array'
            THEN j.places ELSE '[]'::jsonb END) WITH ORDINALITY x(e, n)
        WHERE e->>'countryCode' <> ''
        GROUP BY upper(e->>'countryCode')) codes),
    CASE WHEN j."countryCode" <> '' THEN jsonb_build_array(upper(j."countryCode"))
      ELSE '[]'::jsonb END)`.returns(JSONB);
}

function toJob(row: Record<string, unknown>): UncheckedJob {
  const places = Array.isArray(row.places)
    ? (row.places as { countryCode?: string | null }[]).map((e) => ({
        countryCode: e.countryCode ?? null,
      }))
    : null;
  return {
    id: row.id as string,
    workplaceType: (row.workplaceType as string | null) ?? null,
    countryCodes: listingCountryCodes(
      places,
      (row.countryCode as string | null) ?? null,
    ),
    remoteAllowed: (row.remoteAllowed as boolean | null) ?? null,
    title: (row.title as string | null) ?? null,
    location: (row.location as string | null) ?? null,
    descriptionText: (row.descriptionText as string | null) ?? null,
  };
}

@Injectable()
export class PrismaPrefilterRepository extends PrefilterRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  private get db() {
    return this.database.db;
  }

  async listUncheckedPending(limit: number): Promise<UncheckedJob[]> {
    const { raw } = this.db;
    // The scope and order of `listPendingInScope`, so every job it lists was checked.
    const rows = await this.db.query(
      raw.sql`SELECT j.id, j."workplaceType", j."countryCode", j.places, j."remoteAllowed",
          j.title, j.location, j."descriptionText"
        FROM normalized_jobs j
        WHERE ${uncheckedSql(raw)} AND j.status = 'active' AND j.kind = 'job'
          AND j."workplaceType" IN ('hybrid', 'onsite')
          AND ${firstCountrySql(raw)} IS NOT NULL AND j."remoteAllowed" IS NOT TRUE
          AND j.id IN (${linkedInJobIds(raw)})
        ORDER BY j."processingRequestedAt" ASC NULLS FIRST, j.id ASC
        LIMIT ${limit}::int`
        .returnsRow(JOB_COLUMNS)
        .build(),
    );
    return rows.map(toJob);
  }

  async findUncheckedPending(jobId: string): Promise<UncheckedJob | null> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT j.id, j."workplaceType", j."countryCode", j.places, j."remoteAllowed",
          j.title, j.location, j."descriptionText"
        FROM normalized_jobs j
        WHERE j.id = ${jobId}::uuid AND ${uncheckedSql(raw)}
          AND j.status = 'active' AND j.kind = 'job'
          AND ${hasLinkedInSourceSql(raw, 'j')}`
        .returnsRow(JOB_COLUMNS)
        .build(),
    );
    return row ? toJob(row) : null;
  }

  async loadDemand(): Promise<OnSiteDemand> {
    const profiles = await this.db.orm.public.Profile.where({
      state: 'published',
    }).all();
    const places = await loadPlaceIndex(this.db);
    return onSiteDemand(
      profiles.map((p) => ({
        locations: p.locations as unknown as PlacesByArrangement,
      })),
      places,
    );
  }

  /**
   * One UPDATE whose WHERE repeats the listing test, so a job claimed, joined
   * or given an extraction after it was listed is left alone (READ COMMITTED
   * re-checks the WHERE on the row version a concurrent write left).
   */
  async markSkipped(
    jobId: string,
    reason: SkipReason,
    countryCodes: string[],
  ): Promise<boolean> {
    const { raw } = this.db;
    const rows = await this.db.query(
      raw.sql`UPDATE normalized_jobs j SET
          "processingStatus" = 'skipped',
          "processingSkip" = ${JSON.stringify(reason)}::jsonb,
          "processingRequestedAt" = NULL,
          "updatedAt" = now()
        WHERE j.id = ${jobId}::uuid AND ${uncheckedSql(raw)}
          AND j.status = 'active' AND j.kind = 'job'
          AND j."workplaceType" = ${reason.tag}::text
          AND ${countryCodesSql(raw)} = ${JSON.stringify(countryCodes)}::jsonb
          AND ${firstCountrySql(raw)} = ${reason.country}::text
          AND ${hasLinkedInSourceSql(raw, 'j')}
        RETURNING j.id`
        .returnsRow({ id: UUID })
        .build(),
    );
    return rows.length > 0;
  }

  async countReopenable(filter: { firstSeenSince: Date }): Promise<number> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT count(*)::int AS n FROM normalized_jobs j
        WHERE j."processingStatus" = 'skipped' AND j.status = 'active'
          AND j.kind = 'job'
          AND j."firstSeenAt" >= ${filter.firstSeenSince.toISOString()}::timestamptz
          AND NOT j.closed
          AND (j."expiresAt" IS NULL OR j."expiresAt" > now())`
        .returnsRow({ n: 'pg/int4@1' })
        .build(),
    );
    return row ? Number(row.n) : 0;
  }

  async reopenSkipped(filter: { firstSeenSince: Date }): Promise<number> {
    const { raw } = this.db;
    const rows = await this.db.query(
      raw.sql`UPDATE normalized_jobs j SET
          "processingStatus" = 'pending',
          "processingReason" = 'reopened',
          "processingRequestedAt" = now(),
          "processingAttempts" = 0,
          "processingError" = NULL,
          "processingStartedAt" = NULL,
          "updatedAt" = now()
        WHERE j."processingStatus" = 'skipped' AND j.status = 'active'
          AND j.kind = 'job'
          AND j."firstSeenAt" >= ${filter.firstSeenSince.toISOString()}::timestamptz
          AND NOT j.closed
          AND (j."expiresAt" IS NULL OR j."expiresAt" > now())
        RETURNING j.id`
        .returnsRow({ id: UUID })
        .build(),
    );
    return rows.length;
  }

  async listUnrecheckedProfiles(): Promise<UncheckedProfile[]> {
    const profiles = await this.db.orm.public.Profile.where({
      state: 'published',
    }).all();
    return profiles
      .filter((p) => p.prefilterCheckedVersion !== p.matchVersion)
      .map((p) => ({
        id: p.id,
        matchVersion: p.matchVersion,
        changedAt: new Date(
          Math.max(p.updatedAt.getTime(), p.publishedAt?.getTime() ?? 0),
        ),
      }));
  }

  async setRecheckedVersion(
    profileId: string,
    matchVersion: number,
  ): Promise<void> {
    await this.db.orm.public.Profile.where({ id: profileId }).updateAll({
      prefilterCheckedVersion: matchVersion,
    });
  }
}
