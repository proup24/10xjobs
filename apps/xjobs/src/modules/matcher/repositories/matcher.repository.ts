import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Injectable } from '@nestjs/common';
import type { DatabaseTransaction } from '@xjobs/database';
import { DatabaseService } from 'src/database';
import { inRetriedTransaction } from 'src/modules/ingest/repositories/raw.repository';
import { RatesRepository } from 'src/modules/rates';
import type { Place } from 'src/modules/users/types/place.types';
import { MATCHER_VERSION } from '../config/matcher.config';
import type { Decision, MatchContext } from '../rules/decide';
import { loadPlaceIndex } from './place-index';
import {
  INACTIVE,
  matchable,
  notExpired,
  ON_CURRENT_PROFILE,
  OUT_OF_DATE,
} from './staleness.sql';
import { workPlaceCodes } from 'src/modules/users/rules/work-places';
import type {
  Check,
  LocationRank,
  LocationTier,
  MatchEligibility,
  MatchProfile,
  RuleName,
} from '../rules/types';
import type { PlaceEntry } from 'src/modules/ingest/normalize/merge';

/** A decision as stored: one row per profile and job. */
export interface StoredMatch
  extends Omit<Decision, 'locationTier' | 'locationRank'> {
  /** The location rank within tier 2 (Top's order); null on a row decided before ranks. */
  locationRank: LocationRank | null;
  /** The location check's tier; null on a row decided before tiers. */
  locationTier: LocationTier | null;
  profileId: string;
  userId: string;
  jobId: string;
  extractionId: string;
  /** The hash of the `job_facts` the decision read; `''` on a row decided before job facts (never current). */
  factsHash: string;
  /** The profile's `matchVersion` the decision read; null on a row decided before it was recorded (stale). */
  profileVersion: number | null;
  /** The user's `eligibilityVersion` the decision read; null on a row decided before it was recorded. */
  eligibilityVersion: number | null;
  /**
   * A job posted in several places: the raw items of the places that fit the profile, and
   * the earliest posted (open places first) and first-seen times among them (`fitPlaces`).
   * Set only on qualified and review rows; null when the job's own times apply.
   * `placePostedAt` may be null while `placeFirstSeenAt` is set (no fitting place has a
   * posted time): readers then fall back to the job's effective posted time (posted, else
   * the published date, else first seen).
   */
  fitSources: string[] | null;
  placePostedAt: Date | null;
  placeFirstSeenAt: Date | null;
}

/** What a current row was decided on: the job's facts and its current extraction. */
export interface StaleFor {
  jobId: string;
  factsHash: string;
  extractionId: string;
}

/** What a role job's post adds: read from the parent post job and the role job. */
export interface CandidatePost {
  postId: string;
  /** The post's current extraction, which the verdict was read from; null when it has none. */
  extractionId: string | null;
  /** The parent's post extraction's verdict confidence; a null one counts as unsure. */
  verdictConfidence: 'sure' | 'unsure';
  /** Every source's author and each share's original author, deduplicated by key. */
  authors: { key: string; name: string }[];
  /** The role job's `postedAt`: the original post's date. */
  postedAt: Date | null;
}

/** A matchable job's current extraction, which the facts are built from. */
export interface MatchCandidate {
  extractionId: string;
  /** The job's `factsInputVersion`, read with its places. */
  inputVersion: number;
  kind: 'job' | 'post_role';
  /** Set on a `post_role` job, null on a listing. */
  post: CandidatePost | null;
  /** The job's `places` (every source's place); null on a post role and on rows not yet remerged. */
  places: PlaceEntry[] | null;
}

/** The inputs a run read, which must still be the current ones when it saves. */
export interface DecisionInputs {
  /** The job's `factsInputVersion`. */
  inputVersion: number;
  /** The job's current extraction. */
  extractionId: string;
  /** The hash of the facts the run built: a new city can change them with the version unchanged. */
  factsHash: string;
  /** A role's post; null on a listing. `authorKeys` are sorted. */
  post: {
    postId: string;
    extractionId: string | null;
    authorKeys: string[];
  } | null;
}

export type UpsertResult =
  | { status: 'saved'; deliveryIds: string[]; emailIds: string[] }
  | { status: 'outdated' };

/** Post authors' keys, sorted, so two readings of one post compare equal in any order. */
export function sortedAuthorKeys(authors: { key: string }[]): string[] {
  return authors.map((a) => a.key).sort();
}

/**
 * The authors of a post job's `postSources` (`{ sources: PostDetail[] }`): each
 * source's author and each share's original author, in order, deduplicated by
 * key. An author with no key cannot be blocked and is left out. Keys are
 * lowercased, as Prepare writes them, so they compare with the blocked keys.
 */
export function postAuthors(
  postSources: unknown,
): { key: string; name: string }[] {
  const field = (v: unknown, key: string): unknown =>
    v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : null;
  const sources = field(postSources, 'sources');
  const out = new Map<string, string>();
  const add = (author: unknown) => {
    const key = field(author, 'key');
    if (typeof key !== 'string' || key === '') return;
    const name = field(author, 'name');
    const k = key.toLowerCase();
    if (!out.has(k)) out.set(k, typeof name === 'string' ? name : '');
  };
  for (const s of Array.isArray(sources) ? sources : []) {
    add(field(s, 'author'));
    add(field(field(s, 'original'), 'author'));
  }
  return [...out].map(([key, name]) => ({ key, name }));
}

/** Every read and write the matcher makes. */
export abstract class MatcherRepository {
  /** The job's current extraction when the job is matchable, else null. */
  abstract loadCandidate(jobId: string): Promise<MatchCandidate | null>;
  /**
   * Published profiles. `onlyStaleFor`: only those whose row for that job is
   * missing, or has another factsHash, another extractionId, or an older matcherVersion,
   * or was decided before the profile's last edit or the user's last eligibility change.
   * The search switches don't count: a role job is decided for every published profile.
   */
  abstract listPublishedProfiles(opts?: {
    onlyStaleFor?: StaleFor;
  }): Promise<MatchProfile[]>;
  abstract loadContext(): Promise<MatchContext>;
  /**
   * Changes whenever the technology tags `loadContext` reads change, and not when they are only
   * sighted again. Read it before the context, like `citiesSignature`.
   */
  abstract tagsSignature(): Promise<string>;
  /**
   * Stores one job's decisions, except on a job that is merged or archived by then (`saved`,
   * with no ids). `outdated`, and nothing written, when an input in `read` is no longer the
   * current one or a stored row was decided on a newer profile or eligibility version. For each
   * qualified row it also asks the database for an email row (a post role:
   * email_enqueue_match) and then a webhook delivery, in the same transaction, and returns the
   * ids of the email rows and deliveries created.
   */
  abstract upsertMatches(
    jobId: string,
    rows: StoredMatch[],
    read: DecisionInputs,
  ): Promise<UpsertResult>;
  /**
   * Matchable jobs whose facts are stale (so building them may change them),
   * or whose open facts have a stale or missing row for a published profile.
   */
  abstract listStaleJobs(limit: number): Promise<string[]>;
  /** Every matchable job id that has not expired (for db:rematch). */
  abstract listMatchableJobs(sinceDays?: number): Promise<string[]>;
  /** Deletes rows of jobs that are no longer status='active' or are archived; returns how many. */
  abstract deleteInactive(): Promise<number>;
  abstract matchesForJob(jobId: string): Promise<StoredMatch[]>;
}

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const BOOL = 'pg/bool@1';
const INT = 'pg/int4@1';
const JSONB = 'pg/jsonb@1';
const TIMESTAMP = 'pg/timestamptz-date@1';

@Injectable()
export class PrismaMatcherRepository extends MatcherRepository {
  constructor(
    private readonly database: DatabaseService,
    private readonly rates: RatesRepository,
  ) {
    super();
  }

  private get db() {
    return this.database.db;
  }

  async loadCandidate(jobId: string): Promise<MatchCandidate | null> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT e.id AS "extractionId", j.kind, j."postedAt",
          j."factsInputVersion", pj.id AS "postId", pj."currentExtractionId" AS "postExtractionId",
          pe."verdictConfidence", pj."postSources", j.places
        FROM normalized_jobs j JOIN job_extractions e ON e.id = j."currentExtractionId"
        LEFT JOIN normalized_jobs pj ON pj.id = j."parentJobId"
        LEFT JOIN job_extractions pe ON pe.id = pj."currentExtractionId" AND pe."docType" = 'post'
        WHERE j.id = ${jobId}::uuid AND ${matchable(raw)}`
        .returnsRow({
          extractionId: UUID,
          kind: TEXT,
          postedAt: TIMESTAMP,
          factsInputVersion: INT,
          postId: UUID,
          postExtractionId: UUID,
          verdictConfidence: TEXT,
          postSources: JSONB,
          places: JSONB,
        })
        .build(),
    );
    if (!row) return null;
    const kind = row.kind as MatchCandidate['kind'];
    return {
      extractionId: row.extractionId as string,
      inputVersion: row.factsInputVersion as number,
      kind,
      post:
        kind === 'post_role'
          ? {
              postId: row.postId as string,
              extractionId: (row.postExtractionId as string | null) ?? null,
              verdictConfidence:
                row.verdictConfidence === 'sure' ? 'sure' : 'unsure',
              authors: postAuthors(row.postSources),
              postedAt: (row.postedAt as Date | null) ?? null,
            }
          : null,
      places: (row.places as unknown as PlaceEntry[] | null) ?? null,
    };
  }

  async listPublishedProfiles(
    opts: { onlyStaleFor?: StaleFor } = {},
  ): Promise<MatchProfile[]> {
    const { raw, orm } = this.db;
    const stale = opts.onlyStaleFor;
    const staleIds = stale
      ? new Set(
          (
            await this.db.query(
              raw.sql`SELECT p.id FROM profiles p
                JOIN normalized_jobs j ON j.id = ${stale.jobId}::uuid
                WHERE p.state = 'published' AND NOT EXISTS (
                  SELECT 1 FROM job_matches m JOIN users u ON u.id = m."userId"
                  WHERE m."profileId" = p.id AND m."jobId" = j.id
                    AND m."factsHash" = ${stale.factsHash}::text
                    AND m."extractionId" = ${stale.extractionId}::uuid
                    AND m."matcherVersion" >= ${MATCHER_VERSION}::int
                    AND ${ON_CURRENT_PROFILE(raw)})`
                .returnsRow({ id: UUID })
                .build(),
            )
          ).map((r) => r.id as string),
        )
      : null;
    const profiles = (
      await orm.public.Profile.where({ state: 'published' }).all()
    ).filter((p) => !staleIds || staleIds.has(p.id));
    if (profiles.length === 0) return [];
    const ids = new Set(profiles.map((p) => p.id));
    const skills = new Map<string, MatchProfile['skills']>();
    for (const s of await orm.public.ProfileSkill.where((row) =>
      row.profileId.in([...ids]),
    ).all()) {
      const list = skills.get(s.profileId) ?? [];
      list.push({
        technology: s.technology,
        isMain: s.isMain,
      });
      skills.set(s.profileId, list);
    }
    const userIds = new Set(profiles.map((p) => p.userId));
    const eligibility = await this.loadEligibility(userIds);
    const blocked = await this.loadBlockedAuthors(userIds);
    return profiles.map((p) => ({
      id: p.id,
      matchVersion: p.matchVersion,
      userId: p.userId,
      position: p.position,
      seniorities: [...p.seniorities],
      yearsOfExperience: p.yearsOfExperience,
      timezoneMin: p.timezoneMin,
      timezoneMax: p.timezoneMax,
      // The database checks the shapes (assert_places); keep only the office lists.
      locations: {
        hybrid: (p.locations as unknown as MatchProfile['locations']).hybrid,
        onsite: (p.locations as unknown as MatchProfile['locations']).onsite,
      },
      remoteAlsoOk: p.remoteAlsoOk as unknown as Place[],
      workPlaces: workPlaceCodes(
        eligibility.get(p.userId)?.eligibility.residenceCountry ?? null,
        eligibility.get(p.userId)?.eligibility.authorizations ?? [],
      ),
      skills: skills.get(p.id) ?? [],
      salaryMin: p.salaryMin,
      salaryMax: p.salaryMax,
      salaryCurrency: p.salaryCurrency,
      salaryPeriod: p.salaryPeriod as MatchProfile['salaryPeriod'],
      acceptsAnyCurrency: p.acceptsAnyCurrency,
      acceptedCurrencies: [...p.acceptedCurrencies],
      contractTypes: [...p.contractTypes],
      // The database checks the shape (assert_languages); keep only what the rule reads.
      languages: (p.languages as unknown as MatchProfile['languages']).map(
        ({ lang, level }) => ({ lang, level }),
      ),
      acceptsOtherPostingLanguages: p.acceptsOtherPostingLanguages,
      eligibility: eligibility.get(p.userId)?.eligibility ?? {
        authorizations: [],
        residenceCountry: null,
        acceptsSponsorship: null,
      },
      eligibilityVersion: eligibility.get(p.userId)?.version ?? 0,
      blockedAuthors: blocked.get(p.userId) ?? [],
    }));
  }

  /**
   * Each user's eligibility and its version, read once for every profile of the batch. The
   * version is read before the authorizations: a change in between leaves the row stale.
   */
  private async loadEligibility(
    userIds: Set<string>,
  ): Promise<Map<string, { eligibility: MatchEligibility; version: number }>> {
    const { orm } = this.db;
    const ids = [...userIds];
    const out = new Map<
      string,
      { eligibility: MatchEligibility; version: number }
    >();
    for (const u of await orm.public.User.where((row) => row.id.in(ids)).all())
      out.set(u.id, {
        eligibility: {
          authorizations: [],
          residenceCountry: u.residenceCountry,
          acceptsSponsorship: u.acceptsSponsorship,
        },
        version: u.eligibilityVersion,
      });
    for (const a of await orm.public.WorkAuthorization.where((row) =>
      row.userId.in(ids),
    ).all())
      out
        .get(a.userId)
        ?.eligibility.authorizations.push({ kind: a.kind, place: a.place });
    return out;
  }

  /**
   * Each user's blocked author keys, lowercased like the post authors' keys, read once
   * for every profile of the batch.
   */
  private async loadBlockedAuthors(
    userIds: Set<string>,
  ): Promise<Map<string, string[]>> {
    const { orm } = this.db;
    const ids = [...userIds];
    const out = new Map<string, string[]>();
    for (const b of await orm.public.BlockedAuthor.where((row) =>
      row.userId.in(ids),
    ).all()) {
      const list = out.get(b.userId) ?? [];
      list.push(b.authorKey.toLowerCase());
      out.set(b.userId, list);
    }
    return out;
  }

  async loadContext(): Promise<MatchContext> {
    const { raw } = this.db;
    const tags = await this.db.query(
      raw.sql`SELECT code, to_jsonb(implies) AS implies, "isLanguage" FROM tech_tags WHERE status = 'approved'`
        .returnsRow({ code: TEXT, implies: JSONB, isLanguage: BOOL })
        .build(),
    );
    return {
      rates: await this.rates.all(),
      places: await loadPlaceIndex(this.db),
      tech: {
        implies: new Map(
          tags.map((t) => [
            t.code as string,
            (t.implies as unknown as string[]) ?? [],
          ]),
        ),
        languages: new Set(
          tags
            .filter((t) => t.isLanguage === true)
            .map((t) => t.code as string),
        ),
      },
    };
  }

  async tagsSignature(): Promise<string> {
    // The columns and rows `loadContext` reads: a new one there belongs here too. A row's text
    // quotes its values, so two different lists never read the same.
    const [row] = await this.db.query(
      this.db.raw
        .sql`SELECT COALESCE(md5(string_agg(ROW(code, implies, "isLanguage")::text, ',' ORDER BY code)), '') AS signature
          FROM tech_tags WHERE status = 'approved'`
        .returnsRow({ signature: TEXT })
        .build(),
    );
    return row.signature as string;
  }

  /** `decidedAt` moves only when the outcome changes. */
  async upsertMatches(
    jobId: string,
    rows: StoredMatch[],
    read: DecisionInputs,
  ): Promise<UpsertResult> {
    if (rows.length === 0)
      return { status: 'saved', deliveryIds: [], emailIds: [] };
    // Retried: this locks a role's post and then the role, while retention locks a post and its
    // roles in plain id order, so the two can deadlock.
    return inRetriedTransaction(this.database, async (tx) => {
      // Inside the body, so a failed try leaves no ids behind.
      const deliveryIds: string[] = [];
      const emailIds: string[] = [];
      // Every lock on the job and its post comes before the first insert.
      const inputs = await this.lockInputs(tx, jobId, read);
      if (inputs === 'left') return { status: 'saved', deliveryIds, emailIds };
      if (inputs === 'outdated' || (await this.hasNewerRow(tx, jobId, rows)))
        return { status: 'outdated' };
      for (const r of rows) {
        const [stored] = await tx.query(
          tx.raw.sql`INSERT INTO job_matches
              (id, "userId", "profileId", "jobId", "extractionId", "factsHash", "matcherVersion",
               "profileVersion", "eligibilityVersion", "locationTier", "locationRank",
               "fitSources", "placePostedAt", "placeFirstSeenAt",
               outcome, unverified, "reviewRule", "reviewField", "stackMissing", checks, "decidedAt")
            VALUES (${randomUUID()}::uuid, ${r.userId}::uuid, ${r.profileId}::uuid, ${jobId}::uuid,
              ${r.extractionId}::uuid, ${r.factsHash}::text, ${MATCHER_VERSION}::int,
              NULLIF(${r.profileVersion === null ? '' : String(r.profileVersion)}::text, '')::int,
              NULLIF(${r.eligibilityVersion === null ? '' : String(r.eligibilityVersion)}::text, '')::int,
              NULLIF(${r.locationTier === null ? '' : String(r.locationTier)}::text, '')::smallint,
              NULLIF(${r.locationRank === null ? '' : String(r.locationRank)}::text, '')::smallint,
              NULLIF(${r.fitSources === null ? '' : `{${r.fitSources.join(',')}}`}::text, '')::uuid[],
              NULLIF(${r.placePostedAt?.toISOString() ?? ''}::text, '')::timestamptz,
              NULLIF(${r.placeFirstSeenAt?.toISOString() ?? ''}::text, '')::timestamptz,
              ${r.outcome}::text,
              ${r.unverified}::boolean,
              NULLIF(${r.review?.rule ?? ''}::text, ''), NULLIF(${r.review?.field ?? ''}::text, ''),
              NULLIF(${r.stackMissing === null ? '' : String(r.stackMissing)}::text, '')::smallint,
              ${JSON.stringify(r.checks)}::jsonb, now())
            ON CONFLICT ("profileId", "jobId") DO UPDATE SET
              "extractionId" = EXCLUDED."extractionId", "factsHash" = EXCLUDED."factsHash",
              "matcherVersion" = EXCLUDED."matcherVersion",
              "profileVersion" = EXCLUDED."profileVersion",
              "eligibilityVersion" = EXCLUDED."eligibilityVersion",
              "locationTier" = EXCLUDED."locationTier",
              "locationRank" = EXCLUDED."locationRank",
              "fitSources" = EXCLUDED."fitSources", "placePostedAt" = EXCLUDED."placePostedAt",
              "placeFirstSeenAt" = EXCLUDED."placeFirstSeenAt",
              outcome = EXCLUDED.outcome, unverified = EXCLUDED.unverified,
              "reviewRule" = EXCLUDED."reviewRule", "reviewField" = EXCLUDED."reviewField",
              "stackMissing" = EXCLUDED."stackMissing", checks = EXCLUDED.checks, "updatedAt" = now(),
              "decidedAt" = CASE WHEN job_matches.outcome = EXCLUDED.outcome
                                 THEN job_matches."decidedAt" ELSE now() END
            RETURNING id`
            .returnsRow({ id: UUID })
            .build(),
        );
        if (r.outcome !== 'qualified' || !stored) continue;
        // A location dismissal steps aside for a fitting place its user never saw, before the
        // email and webhook calls, so the job is back in Matches and may notify.
        await tx.query(
          tx.raw
            .sql`SELECT drop_unseen_location_dismissal(${stored.id as string}::uuid) AS dropped`
            .returnsRow({ dropped: BOOL })
            .build(),
        );
        // The email row first: lock order email lock -> email row -> webhook lock (migration
        // 20261130T0246_email_queue), so the webhook rule sees the pending email. Nothing else
        // may take a lock between these two calls.
        const [email] = await tx.query(
          tx.raw
            .sql`SELECT email_enqueue_match(${stored.id as string}::uuid) AS id`
            .returnsRow({ id: UUID })
            .build(),
        );
        if (email?.id) emailIds.push(email.id as string);
        const [delivery] = await tx.query(
          tx.raw
            .sql`SELECT webhook_enqueue_match(${stored.id as string}::uuid, 'decision') AS id`
            .returnsRow({ id: UUID })
            .build(),
        );
        if (delivery?.id) deliveryIds.push(delivery.id as string);
      }
      return { status: 'saved', deliveryIds, emailIds };
    });
  }

  /**
   * Locks the job, and a role's post before it, then says whether the run may save: `left`
   * when the job is merged, archived or gone. The locks hold until the transaction ends.
   */
  private async lockInputs(
    tx: DatabaseTransaction,
    jobId: string,
    read: DecisionInputs,
  ): Promise<'current' | 'left' | 'outdated'> {
    const [post] = read.post
      ? await tx.query(
          tx.raw
            .sql`SELECT "currentExtractionId", "postSources" FROM normalized_jobs
            WHERE id = ${read.post.postId}::uuid FOR SHARE`
            .returnsRow({ currentExtractionId: UUID, postSources: JSONB })
            .build(),
        )
      : [];
    // FOR NO KEY UPDATE waits for a merge or archive in progress and holds off a later one. It
    // also makes two saves of one job run one after the other, so the second sees the
    // versions the first stored.
    const [job] = await tx.query(
      tx.raw.sql`SELECT "factsInputVersion", "currentExtractionId",
          (status = 'active' AND "processingStatus" IS DISTINCT FROM 'archived') AS matched
        FROM normalized_jobs WHERE id = ${jobId}::uuid FOR NO KEY UPDATE`
        .returnsRow({
          factsInputVersion: INT,
          currentExtractionId: UUID,
          matched: BOOL,
        })
        .build(),
    );
    if (!job?.matched) return 'left';
    if (
      job.factsInputVersion !== read.inputVersion ||
      job.currentExtractionId !== read.extractionId
    )
      return 'outdated';
    // Read once the job is locked, not in the statement that waits for the lock: that one would
    // return the facts as they were before the wait.
    const [facts] = await tx.query(
      tx.raw
        .sql`SELECT "factsHash" FROM job_facts WHERE "jobId" = ${jobId}::uuid`
        .returnsRow({ factsHash: TEXT })
        .build(),
    );
    if (facts?.factsHash !== read.factsHash) return 'outdated';
    if (!read.post) return 'current';
    const keys = sortedAuthorKeys(postAuthors(post?.postSources));
    return post &&
      (post.currentExtractionId ?? null) === read.post.extractionId &&
      isDeepStrictEqual(keys, read.post.authorKeys)
      ? 'current'
      : 'outdated';
  }

  /** Whether a stored row was decided on a newer profile or eligibility version than its new one. */
  private async hasNewerRow(
    tx: DatabaseTransaction,
    jobId: string,
    rows: StoredMatch[],
  ): Promise<boolean> {
    const stored = await tx.query(
      tx.raw.sql`SELECT "profileId", "profileVersion", "eligibilityVersion"
        FROM job_matches WHERE "jobId" = ${jobId}::uuid`
        .returnsRow({
          profileId: UUID,
          profileVersion: INT,
          eligibilityVersion: INT,
        })
        .build(),
    );
    const byProfile = new Map(stored.map((s) => [s.profileId as string, s]));
    return rows.some((r) => {
      const s = byProfile.get(r.profileId);
      return (
        isNewer(s?.profileVersion, r.profileVersion) ||
        isNewer(s?.eligibilityVersion, r.eligibilityVersion)
      );
    });
  }

  async listStaleJobs(limit: number): Promise<string[]> {
    const { raw } = this.db;
    const rows = await this.db.query(
      raw.sql`SELECT j.id FROM normalized_jobs j
        JOIN job_extractions e ON e.id = j."currentExtractionId"
        LEFT JOIN job_facts f ON f."jobId" = j.id
        WHERE ${matchable(raw)} AND ${notExpired(raw)} AND ${OUT_OF_DATE(raw)}
        ORDER BY j."lastSeenAt" DESC, j.id ASC
        LIMIT ${limit}::int`
        .returnsRow({ id: UUID })
        .build(),
    );
    return rows.map((r) => r.id as string);
  }

  async listMatchableJobs(sinceDays?: number): Promise<string[]> {
    const { raw } = this.db;
    const rows = await this.db.query(
      sinceDays === undefined
        ? raw.sql`SELECT j.id FROM normalized_jobs j
        JOIN job_extractions e ON e.id = j."currentExtractionId"
        WHERE ${matchable(raw)} AND ${notExpired(raw)}
        ORDER BY j.id ASC`
            .returnsRow({ id: UUID })
            .build()
        : raw.sql`SELECT j.id FROM normalized_jobs j
        JOIN job_extractions e ON e.id = j."currentExtractionId"
        WHERE ${matchable(raw)} AND ${notExpired(raw)}
          AND j."firstSeenAt" > now() - make_interval(days => ${sinceDays}::int)
        ORDER BY j.id ASC`
            .returnsRow({ id: UUID })
            .build(),
    );
    return rows.map((r) => r.id as string);
  }

  async deleteInactive(): Promise<number> {
    const { raw } = this.db;
    const rows = await this.db.query(
      raw.sql`DELETE FROM job_matches m USING normalized_jobs j, profiles p
        WHERE j.id = m."jobId" AND p.id = m."profileId"
          AND ${INACTIVE(raw)}
        RETURNING m.id`
        .returnsRow({ id: UUID })
        .build(),
    );
    return rows.length;
  }

  async matchesForJob(jobId: string): Promise<StoredMatch[]> {
    const { raw } = this.db;
    const rows = await this.db.query(
      raw.sql`SELECT "profileId", "userId", "jobId", "extractionId", "factsHash",
          "profileVersion", "eligibilityVersion", "locationTier", "locationRank", outcome,
          unverified, "reviewRule", "reviewField", "stackMissing", checks,
          to_jsonb("fitSources") AS "fitSources", "placePostedAt", "placeFirstSeenAt"
        FROM job_matches WHERE "jobId" = ${jobId}::uuid
        ORDER BY "profileId" ASC`
        .returnsRow({
          profileId: UUID,
          userId: UUID,
          jobId: UUID,
          extractionId: UUID,
          factsHash: TEXT,
          profileVersion: 'pg/int4@1',
          eligibilityVersion: 'pg/int4@1',
          locationTier: 'pg/int2@1',
          locationRank: 'pg/int2@1',
          outcome: TEXT,
          unverified: BOOL,
          reviewRule: TEXT,
          reviewField: TEXT,
          stackMissing: 'pg/int2@1',
          checks: JSONB,
          fitSources: JSONB,
          placePostedAt: TIMESTAMP,
          placeFirstSeenAt: TIMESTAMP,
        })
        .build(),
    );
    return rows.map((r) => ({
      profileId: r.profileId as string,
      userId: r.userId as string,
      jobId: r.jobId as string,
      extractionId: r.extractionId as string,
      factsHash: (r.factsHash as string | null) ?? '',
      profileVersion: (r.profileVersion as number | null) ?? null,
      eligibilityVersion: (r.eligibilityVersion as number | null) ?? null,
      outcome: r.outcome as Decision['outcome'],
      unverified: r.unverified as boolean,
      review:
        r.reviewRule === null
          ? null
          : {
              rule: r.reviewRule as RuleName,
              field: r.reviewField as string,
            },
      stackMissing: (r.stackMissing as number | null) ?? null,
      checks: r.checks as unknown as Check[],
      locationTier: toTier(r.locationTier),
      locationRank: toRank(r.locationRank),
      fitSources: (r.fitSources as unknown as string[] | null) ?? null,
      placePostedAt: (r.placePostedAt as Date | null) ?? null,
      placeFirstSeenAt: (r.placeFirstSeenAt as Date | null) ?? null,
    }));
  }
}

/** A version that was not recorded (null) is never newer, and nothing is newer than it. */
function isNewer(stored: unknown, version: number | null): boolean {
  return typeof stored === 'number' && version !== null && stored > version;
}

function toTier(v: unknown): LocationTier | null {
  return v === 1 || v === 2 || v === 3 || v === 4 ? v : null;
}

function toRank(v: unknown): LocationRank | null {
  return v === 1 || v === 2 ? v : null;
}
