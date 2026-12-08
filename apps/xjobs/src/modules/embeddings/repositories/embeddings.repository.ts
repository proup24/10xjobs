import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { DatabaseTransaction } from '@xjobs/database';
import { DatabaseService } from 'src/database';
import { processorScopeSql } from 'src/modules/processor/repositories/processor.repository';
import { EMBED_CONFIG } from '../config/embeddings.config';
import type { ModelName } from '../models/models';
import type { ProfileVector, Relevance } from '../scoring/score';
import type { JobTextInput } from '../text/job-text';
import type { ProfileTextInput } from '../text/profile-text';

/** A job's text as the embed service reads it. */
export type EmbeddableJob = JobTextInput & {
  kind: 'job' | 'post';
  updatedAt: Date;
};

/** Rows the retention sweep deleted, per kind. */
export interface RetentionSweep {
  /** Chunk vectors (`chunkIndex >= 0`). */
  chunks: number;
  /** Job vectors (`chunkIndex = -1`). */
  jobs: number;
  /** Profile vectors. */
  profiles: number;
}

/** Every read and write of the embeddings tables. */
export abstract class EmbeddingsRepository {
  /**
   * Embeddable jobs (see `EMBEDDABLE`) that are open and first seen within the
   * window, with no job vector for `model` or one built before the job's last
   * update. Never-embedded jobs first, then oldest `firstSeenAt` first.
   */
  abstract listStale(model: ModelName, limit: number): Promise<string[]>;
  /** The job's text; null when it is not embeddable. */
  abstract loadJob(jobId: string): Promise<EmbeddableJob | null>;
  /** The text hash of the job's stored job vector for `model`, else null. */
  abstract storedHash(jobId: string, model: ModelName): Promise<string | null>;
  /** Replaces every row of (job, model) with the chunk vectors and the job vector, in one transaction. */
  abstract saveJob(
    jobId: string,
    model: ModelName,
    jobUpdatedAt: Date,
    textHash: string,
    chunks: number[][],
    vector: number[],
  ): Promise<void>;
  /**
   * The stored chunk vectors (by chunk index; none once retention swept them) and job
   * vector of (job, model); null with no job vector.
   */
  abstract loadJobVectors(
    jobId: string,
    model: ModelName,
  ): Promise<{ chunks: number[][]; vector: number[] } | null>;
  /** True when (job, model) has a relevance row. */
  abstract hasRelevance(jobId: string, model: ModelName): Promise<boolean>;
  /** Marks the rows of (job, model) as current for `jobUpdatedAt` (same text). */
  abstract touchJob(
    jobId: string,
    model: ModelName,
    jobUpdatedAt: Date,
  ): Promise<void>;
  /** Published profiles with no vector for `model`, or one built at another `matchVersion`. */
  abstract listProfilesToEmbed(model: ModelName): Promise<ProfileTextInput[]>;
  abstract saveProfile(
    profileId: string,
    model: ModelName,
    matchVersion: number,
    textHash: string,
    vector: number[],
  ): Promise<void>;
  /** The stored vectors of published profiles. */
  abstract loadProfileVectors(model: ModelName): Promise<ProfileVector[]>;
  /**
   * Per published profile with history (B), the highest cosine between `vector` and
   * the job vectors of its B, `excludeJobId` left out. An exact query.
   */
  abstract historyBest(
    model: ModelName,
    vector: number[],
    excludeJobId: string,
  ): Promise<Map<string, number>>;
  abstract saveRelevance(
    jobId: string,
    model: ModelName,
    r: Relevance,
    at: Date,
  ): Promise<void>;
  /**
   * Retention as of `now`. A job first seen within `windowDays` keeps every row. Past
   * that its chunk vectors go, and its job vector (with its relevance row) goes unless
   * the job is open or in a published profile's B. Unpublished profiles' vectors go.
   */
  abstract sweepRetention(now: Date): Promise<RetentionSweep>;
}

type Raw = DatabaseTransaction['raw'];

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const BOOL = 'pg/bool@1';
const INT = 'pg/int4@1';
const FLOAT = 'pg/float8@1';
const JSONB = 'pg/jsonb@1';
const TIMESTAMP = 'pg/timestamptz-date@1';

/** pgvector's text form, `[x,y,…]`. */
const toVector = (v: number[]): string => `[${v.join(',')}]`;
/** pgvector's text form is JSON. */
export const fromVector = (text: unknown): number[] =>
  JSON.parse(text as string) as number[];
/** A nullable number travels as text, `''` for null. */
const nullableNumber = (n: number | null): string =>
  n === null ? '' : String(n);

/**
 * The job `j` may be embedded: an active listing or post the processor reads
 * (`processorScopeSql`). Never a `post_role`.
 */
export const EMBEDDABLE = (raw: Raw) =>
  raw.sql`j.kind IN ('job', 'post') AND j.status = 'active'
    AND ${processorScopeSql(raw, 'j')}`.returns(BOOL);

/** The job `j` is open as of `now`: active, not closed, not expired. */
const OPEN_AT = (raw: Raw, now: Date) =>
  raw.sql`(j.status = 'active' AND NOT j.closed
    AND (j."expiresAt" IS NULL OR j."expiresAt" > ${now.toISOString()}::timestamptz))`.returns(
    BOOL,
  );

/**
 * A current verdict: match `m` of published profile `p`, `qualified` or `review`, at
 * the profile's current `matchVersion` (older verdicts describe an old profile).
 */
export const CURRENT_VERDICT = `p.state = 'published' AND m.outcome IN ('qualified', 'review')
  AND m."profileVersion" = p."matchVersion"`;

/**
 * Every history verdict, as rows (id, "profileId", "jobId", outcome, "decidedAt"):
 * current verdicts on listings only (`kind = 'job'`). B is the latest of them.
 */
export const HISTORY_VERDICTS = `SELECT m.id, m."profileId", m."jobId", m.outcome, m."decidedAt"
    FROM job_matches m
    JOIN profiles p ON p.id = m."profileId"
    JOIN normalized_jobs hj ON hj.id = m."jobId"
    WHERE ${CURRENT_VERDICT} AND hj.kind = 'job'`;

/**
 * Each published profile's history (B), as rows ("profileId", "jobId"): its
 * `HISTORY_VERDICTS`, the latest `historyPerProfile` by `decidedAt`.
 */
const HISTORY = `SELECT ranked."profileId", ranked."jobId" FROM (
    SELECT v."profileId", v."jobId", row_number() OVER (
        PARTITION BY v."profileId" ORDER BY v."decidedAt" DESC, v.id DESC) AS rank
      FROM (${HISTORY_VERDICTS}) v) ranked
  WHERE ranked.rank <= ${EMBED_CONFIG.historyPerProfile}`;

/** SQL text with no values; the raw tag splices only values, so fixed text goes in as its strings. */
export function fixedSql(raw: Raw, text: string) {
  const strings = Object.assign([text], { raw: [text] });
  return (raw.sql as (s: TemplateStringsArray) => ReturnType<Raw['sql']>)(
    strings,
  ).returns(BOOL);
}

/** The job vector row `e` belongs to a job in some published profile's B. */
const IN_HISTORY = (raw: Raw) =>
  fixedSql(
    raw,
    `EXISTS (SELECT 1 FROM (${HISTORY}) b WHERE b."jobId" = e."jobId")`,
  );

@Injectable()
export class PrismaEmbeddingsRepository extends EmbeddingsRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  private get db() {
    return this.database.db;
  }

  async listStale(model: ModelName, limit: number): Promise<string[]> {
    const { raw } = this.db;
    const now = new Date();
    const rows = await this.db.query(
      raw.sql`SELECT j.id FROM normalized_jobs j
        WHERE ${EMBEDDABLE(raw)} AND ${OPEN_AT(raw, now)}
          AND j."firstSeenAt" >= now() - make_interval(days => ${EMBED_CONFIG.windowDays}::int)
          AND NOT EXISTS (
            SELECT 1 FROM job_embeddings e
            WHERE e."jobId" = j.id AND e.model = ${model}::text AND e."chunkIndex" = -1
              AND e."jobUpdatedAt" >= j."updatedAt")
        ORDER BY NOT EXISTS (
            SELECT 1 FROM job_embeddings e
            WHERE e."jobId" = j.id AND e.model = ${model}::text AND e."chunkIndex" = -1) DESC,
          j."firstSeenAt", j.id
        LIMIT ${String(limit)}::int`
        .returnsRow({ id: UUID })
        .build(),
    );
    return rows.map((r) => r.id as string);
  }

  async loadJob(jobId: string): Promise<EmbeddableJob | null> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT j.kind, j.title, j."companyName", j.location, j."descriptionText", j."updatedAt"
        FROM normalized_jobs j
        WHERE j.id = ${jobId}::uuid AND ${EMBEDDABLE(raw)}`
        .returnsRow({
          kind: TEXT,
          title: TEXT,
          companyName: TEXT,
          location: TEXT,
          descriptionText: TEXT,
          updatedAt: TIMESTAMP,
        })
        .build(),
    );
    if (!row) return null;
    return {
      kind: row.kind as EmbeddableJob['kind'],
      title: (row.title as string | null) ?? null,
      companyName: (row.companyName as string | null) ?? null,
      location: (row.location as string | null) ?? null,
      descriptionText: (row.descriptionText as string | null) ?? null,
      updatedAt: row.updatedAt as Date,
    };
  }

  async storedHash(jobId: string, model: ModelName): Promise<string | null> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT "textHash" FROM job_embeddings
        WHERE "jobId" = ${jobId}::uuid AND model = ${model}::text AND "chunkIndex" = -1`
        .returnsRow({ textHash: TEXT })
        .build(),
    );
    return (row?.textHash as string | undefined) ?? null;
  }

  async saveJob(
    jobId: string,
    model: ModelName,
    jobUpdatedAt: Date,
    textHash: string,
    chunks: number[][],
    vector: number[],
  ): Promise<void> {
    const rows: [number, number[]][] = [
      [-1, vector],
      ...chunks.map((c, i): [number, number[]] => [i, c]),
    ];
    await this.db.transaction(async (tx) => {
      await tx.execute(
        tx.raw
          .sql`DELETE FROM job_embeddings WHERE "jobId" = ${jobId}::uuid AND model = ${model}::text`
          .affectedCount()
          .build(),
      );
      for (const [chunkIndex, v] of rows) {
        await tx.execute(
          tx.raw.sql`INSERT INTO job_embeddings
              (id, "jobId", model, "chunkIndex", "jobUpdatedAt", "textHash", vector, "createdAt")
            VALUES (${randomUUID()}::uuid, ${jobId}::uuid, ${model}::text, ${String(chunkIndex)}::int,
              ${jobUpdatedAt.toISOString()}::timestamptz, ${textHash}::text, ${toVector(v)}::vector, now())`
            .affectedCount()
            .build(),
        );
      }
    });
  }

  async loadJobVectors(
    jobId: string,
    model: ModelName,
  ): Promise<{ chunks: number[][]; vector: number[] } | null> {
    const { raw } = this.db;
    const rows = await this.db.query(
      raw.sql`SELECT "chunkIndex", vector::text AS vector FROM job_embeddings
        WHERE "jobId" = ${jobId}::uuid AND model = ${model}::text
        ORDER BY "chunkIndex"`
        .returnsRow({ chunkIndex: INT, vector: TEXT })
        .build(),
    );
    const [first, ...chunks] = rows;
    if (!first || first.chunkIndex !== -1) return null;
    return {
      chunks: chunks.map((r) => fromVector(r.vector)),
      vector: fromVector(first.vector),
    };
  }

  async hasRelevance(jobId: string, model: ModelName): Promise<boolean> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT EXISTS (SELECT 1 FROM job_relevance
          WHERE "jobId" = ${jobId}::uuid AND model = ${model}::text) AS found`
        .returnsRow({ found: BOOL })
        .build(),
    );
    return row?.found === true;
  }

  async touchJob(
    jobId: string,
    model: ModelName,
    jobUpdatedAt: Date,
  ): Promise<void> {
    const { raw } = this.db;
    await this.db.execute(
      raw.sql`UPDATE job_embeddings SET "jobUpdatedAt" = ${jobUpdatedAt.toISOString()}::timestamptz
        WHERE "jobId" = ${jobId}::uuid AND model = ${model}::text`
        .affectedCount()
        .build(),
    );
  }

  async listProfilesToEmbed(model: ModelName): Promise<ProfileTextInput[]> {
    const { raw } = this.db;
    const rows = await this.db.query(
      raw.sql`SELECT p.id, p."matchVersion", p.position, to_jsonb(p.seniorities) AS seniorities,
          COALESCE((SELECT jsonb_agg(jsonb_build_object(
              'technology', s.technology, 'importance', s.importance, 'mastery', s.mastery)
              ORDER BY s.technology, s.domain)
            FROM profile_skills s WHERE s."profileId" = p.id), '[]'::jsonb) AS skills
        FROM profiles p
        LEFT JOIN profile_embeddings pe ON pe."profileId" = p.id AND pe.model = ${model}::text
        WHERE p.state = 'published'
          AND (pe."profileId" IS NULL OR pe."matchVersion" <> p."matchVersion")
        ORDER BY p.id`
        .returnsRow({
          id: UUID,
          matchVersion: INT,
          position: TEXT,
          seniorities: JSONB,
          skills: JSONB,
        })
        .build(),
    );
    return rows.map((r) => ({
      profileId: r.id as string,
      matchVersion: r.matchVersion as number,
      position: r.position as string,
      seniorities: r.seniorities as string[],
      skills: r.skills as ProfileTextInput['skills'],
    }));
  }

  async saveProfile(
    profileId: string,
    model: ModelName,
    matchVersion: number,
    textHash: string,
    vector: number[],
  ): Promise<void> {
    const { raw } = this.db;
    await this.db.execute(
      raw.sql`INSERT INTO profile_embeddings ("profileId", model, "matchVersion", "textHash", vector, "createdAt")
        VALUES (${profileId}::uuid, ${model}::text, ${String(matchVersion)}::int, ${textHash}::text,
          ${toVector(vector)}::vector, now())
        ON CONFLICT ("profileId", model) DO UPDATE SET
          "matchVersion" = EXCLUDED."matchVersion", "textHash" = EXCLUDED."textHash",
          vector = EXCLUDED.vector, "createdAt" = now()`
        .affectedCount()
        .build(),
    );
  }

  async loadProfileVectors(model: ModelName): Promise<ProfileVector[]> {
    const { raw } = this.db;
    const rows = await this.db.query(
      raw.sql`SELECT pe."profileId", pe.vector::text AS vector
        FROM profile_embeddings pe JOIN profiles p ON p.id = pe."profileId"
        WHERE pe.model = ${model}::text AND p.state = 'published'
        ORDER BY pe."profileId"`
        .returnsRow({ profileId: UUID, vector: TEXT })
        .build(),
    );
    return rows.map((r) => ({
      profileId: r.profileId as string,
      vector: fromVector(r.vector),
    }));
  }

  async historyBest(
    model: ModelName,
    vector: number[],
    excludeJobId: string,
  ): Promise<Map<string, number>> {
    const { raw } = this.db;
    // Exact: an aggregate over the filtered rows, so the HNSW index is never used.
    const rows = await this.db.query(
      raw.sql`SELECT b."profileId", max(1 - (e.vector <=> ${toVector(vector)}::vector)) AS best
        FROM (${fixedSql(raw, HISTORY)}) b
        JOIN job_embeddings e ON e."jobId" = b."jobId" AND e.model = ${model}::text AND e."chunkIndex" = -1
        WHERE b."jobId" <> ${excludeJobId}::uuid
        GROUP BY b."profileId"`
        .returnsRow({ profileId: UUID, best: FLOAT })
        .build(),
    );
    return new Map(rows.map((r) => [r.profileId as string, Number(r.best)]));
  }

  async saveRelevance(
    jobId: string,
    model: ModelName,
    r: Relevance,
    at: Date,
  ): Promise<void> {
    const { raw } = this.db;
    await this.db.execute(
      raw.sql`INSERT INTO job_relevance
          ("jobId", model, "bestScore", "bestProfileId", "textScore", "historyScore", "scoredAt")
        VALUES (${jobId}::uuid, ${model}::text,
          NULLIF(${nullableNumber(r.bestScore)}::text, '')::float8,
          NULLIF(${r.bestProfileId ?? ''}::text, '')::uuid,
          NULLIF(${nullableNumber(r.textScore)}::text, '')::float8,
          NULLIF(${nullableNumber(r.historyScore)}::text, '')::float8,
          ${at.toISOString()}::timestamptz)
        ON CONFLICT ("jobId", model) DO UPDATE SET
          "bestScore" = EXCLUDED."bestScore", "bestProfileId" = EXCLUDED."bestProfileId",
          "textScore" = EXCLUDED."textScore", "historyScore" = EXCLUDED."historyScore",
          "scoredAt" = EXCLUDED."scoredAt"`
        .affectedCount()
        .build(),
    );
  }

  async sweepRetention(now: Date): Promise<RetentionSweep> {
    const cutoff = new Date(
      now.getTime() - EMBED_CONFIG.windowDays * 86_400_000,
    ).toISOString();
    return this.db.transaction(async (tx) => {
      const { raw } = tx;
      // Nothing of a job first seen within the window goes: the report and the backfill read it.
      // Chunk vectors: 30 days after first seen, whatever the job's status.
      const { affectedRows: chunks } = await tx.execute(
        raw.sql`DELETE FROM job_embeddings e USING normalized_jobs j
          WHERE j.id = e."jobId" AND e."chunkIndex" >= 0
            AND j."firstSeenAt" < ${cutoff}::timestamptz`
          .affectedCount()
          .build(),
      );
      // Job vectors past the window: kept while the job is open or a B uses it.
      const { affectedRows: jobs } = await tx.execute(
        raw.sql`DELETE FROM job_embeddings e USING normalized_jobs j
          WHERE j.id = e."jobId" AND e."chunkIndex" = -1
            AND j."firstSeenAt" < ${cutoff}::timestamptz AND NOT ${OPEN_AT(raw, now)} AND NOT ${IN_HISTORY(raw)}`
          .affectedCount()
          .build(),
      );
      // Relevance rows follow their job vector.
      await tx.execute(
        raw.sql`DELETE FROM job_relevance r WHERE NOT EXISTS (
            SELECT 1 FROM job_embeddings e
            WHERE e."jobId" = r."jobId" AND e.model = r.model AND e."chunkIndex" = -1)`
          .affectedCount()
          .build(),
      );
      // Deleted profiles cascade; unpublished ones go here.
      const { affectedRows: profiles } = await tx.execute(
        raw.sql`DELETE FROM profile_embeddings pe USING profiles p
          WHERE p.id = pe."profileId" AND p.state <> 'published'`
          .affectedCount()
          .build(),
      );
      return { chunks, jobs, profiles };
    });
  }
}
