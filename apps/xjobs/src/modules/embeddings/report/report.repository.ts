import type { DatabaseService } from 'src/database';
import type { ModelName } from '../models/models';
import {
  EMBEDDABLE,
  fixedSql,
  fromVector,
  HISTORY_VERDICTS,
  PrismaEmbeddingsRepository,
} from '../repositories/embeddings.repository';
import type {
  HistoryJob,
  Outcome,
  ReportInput,
  ReportJob,
  StoredVectors,
} from './report';

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const INT = 'pg/int4@1';
const BOOL = 'pg/bool@1';
const TIMESTAMP = 'pg/timestamptz-date@1';

/** Jobs whose vectors are read in one query. */
const VECTOR_BATCH = 500;

/** The reads of the backfill and the shadow report; nothing here writes. */
export class GateReportRepository {
  private readonly embeddings: PrismaEmbeddingsRepository;

  constructor(private readonly database: DatabaseService) {
    this.embeddings = new PrismaEmbeddingsRepository(database);
  }

  private get db() {
    return this.database.db;
  }

  /**
   * Embeddable listings and posts (see `EMBEDDABLE`) first seen since `since` with no
   * job vector for `model`, oldest first. Closed ones too: the report needs them.
   */
  async listBackfill(model: ModelName, since: Date): Promise<string[]> {
    const { raw } = this.db;
    const rows = await this.db.query(
      raw.sql`SELECT j.id FROM normalized_jobs j
        WHERE ${this.toBackfill(model, since)}
        ORDER BY j."firstSeenAt", j.id`
        .returnsRow({ id: UUID })
        .build(),
    );
    return rows.map((r) => r.id as string);
  }

  /** How many jobs `listBackfill` would list: window jobs the report cannot score. */
  async countBackfill(model: ModelName, since: Date): Promise<number> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT count(*)::int AS n FROM normalized_jobs j
        WHERE ${this.toBackfill(model, since)}`
        .returnsRow({ n: INT })
        .build(),
    );
    return row!.n as number;
  }

  /** `listBackfill`'s filter on the job `j`. */
  private toBackfill(model: ModelName, since: Date) {
    const { raw } = this.db;
    return raw.sql`${EMBEDDABLE(raw)} AND j."firstSeenAt" >= ${since.toISOString()}::timestamptz
      AND NOT EXISTS (
        SELECT 1 FROM job_embeddings e
        WHERE e."jobId" = j.id AND e.model = ${model}::text AND e."chunkIndex" = -1)`.returns(
      BOOL,
    );
  }

  /**
   * The report's input for `model`: listings and posts first seen since `since` that
   * have a job vector, oldest first, each with every matcher outcome on it (a post: on
   * its roles) at any profile version; every history verdict (`HISTORY_VERDICTS`), with
   * the vectors of history listings first seen earlier; published profiles' vectors.
   */
  async loadInput(model: ModelName, since: Date): Promise<ReportInput> {
    const { raw } = this.db;
    const sinceSql = since.toISOString();
    const jobRows = await this.db.query(
      raw.sql`SELECT j.id, j.kind, j."firstSeenAt",
          j."processingStatus" IS NOT DISTINCT FROM 'skipped' AS "prefilterSkipped"
        FROM normalized_jobs j
        WHERE j.kind IN ('job', 'post') AND j."firstSeenAt" >= ${sinceSql}::timestamptz
          AND EXISTS (
            SELECT 1 FROM job_embeddings e
            WHERE e."jobId" = j.id AND e.model = ${model}::text AND e."chunkIndex" = -1)
        ORDER BY j."firstSeenAt", j.id`
        .returnsRow({
          id: UUID,
          kind: TEXT,
          firstSeenAt: TIMESTAMP,
          prefilterSkipped: BOOL,
        })
        .build(),
    );
    // Lost counts any verdict, not only B's: the matcher re-decides only open recent jobs,
    // so a closed job keeps the verdicts of the profile version that judged it. Any profile
    // state too. Posts have no verdict of their own: their roles' verdicts.
    const outcomeRows = await this.db.query(
      raw.sql`SELECT DISTINCT j.id AS "jobId", m.outcome
        FROM job_matches m
        JOIN normalized_jobs mj ON mj.id = m."jobId"
        JOIN normalized_jobs j ON j.id =
          CASE WHEN mj.kind = 'post_role' THEN mj."parentJobId" ELSE mj.id END
        WHERE j.kind IN ('job', 'post') AND j."firstSeenAt" >= ${sinceSql}::timestamptz
        ORDER BY j.id, m.outcome`
        .returnsRow({ jobId: UUID, outcome: TEXT })
        .build(),
    );
    const verdictRows = await this.db.query(
      raw.sql`SELECT v."profileId", v."jobId", v.outcome, v."decidedAt"
        FROM (${fixedSql(raw, HISTORY_VERDICTS)}) v
        ORDER BY v."decidedAt", v.id`
        .returnsRow({
          profileId: UUID,
          jobId: UUID,
          outcome: TEXT,
          decidedAt: TIMESTAMP,
        })
        .build(),
    );

    const outcomes = new Map<string, Outcome[]>();
    for (const r of outcomeRows) {
      const id = r.jobId as string;
      outcomes.set(id, [...(outcomes.get(id) ?? []), r.outcome as Outcome]);
    }
    const jobIds = jobRows.map((r) => r.id as string);
    const vectors = await this.loadVectors(model, jobIds);
    const jobs: ReportJob[] = jobRows.map((r) => {
      const id = r.id as string;
      return {
        jobId: id,
        kind: r.kind as ReportJob['kind'],
        firstSeenAt: r.firstSeenAt as Date,
        ...vectors.get(id)!,
        outcomes: outcomes.get(id) ?? [],
        prefilterSkipped: r.prefilterSkipped === true,
      };
    });

    const inWindow = new Set(jobIds);
    const earlier = [
      ...new Set(
        verdictRows
          .map((r) => r.jobId as string)
          .filter((id) => !inWindow.has(id)),
      ),
    ];
    const historyJobs: HistoryJob[] = [
      ...(await this.loadVectors(model, earlier)),
    ].map(([jobId, v]) => ({ jobId, ...v }));

    return {
      jobs,
      historyJobs,
      profiles: await this.embeddings.loadProfileVectors(model),
      verdicts: verdictRows.map((r) => ({
        profileId: r.profileId as string,
        jobId: r.jobId as string,
        outcome: r.outcome as Outcome,
        decidedAt: r.decidedAt as Date,
      })),
    };
  }

  /** The vectors of the jobs that have a job vector for `model`, as Float32Array. */
  private async loadVectors(
    model: ModelName,
    jobIds: string[],
  ): Promise<Map<string, StoredVectors>> {
    const { raw } = this.db;
    const out = new Map<string, StoredVectors>();
    for (let i = 0; i < jobIds.length; i += VECTOR_BATCH) {
      const ids = JSON.stringify(jobIds.slice(i, i + VECTOR_BATCH));
      const rows = await this.db.query(
        raw.sql`SELECT e."jobId", e."chunkIndex", e.vector::text AS vector
          FROM job_embeddings e
          WHERE e.model = ${model}::text
            AND e."jobId" IN (SELECT jsonb_array_elements_text(${ids}::jsonb)::uuid)
          ORDER BY e."jobId", e."chunkIndex"`
          .returnsRow({ jobId: UUID, chunkIndex: INT, vector: TEXT })
          .build(),
      );
      // Rows come job by job, the job vector (index -1) first.
      let current: StoredVectors | null = null;
      for (const r of rows) {
        const vector = Float32Array.from(fromVector(r.vector));
        if (r.chunkIndex === -1) {
          current = { chunks: [], vector };
          out.set(r.jobId as string, current);
        } else if (current && out.get(r.jobId as string) === current) {
          current.chunks.push(vector);
        }
      }
    }
    return out;
  }
}
