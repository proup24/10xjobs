import type { DatabaseTransaction } from '@xjobs/database';
import type { DatabaseService } from 'src/database';
import type { MatcherRepository } from '../repositories/matcher.repository';
import {
  INACTIVE,
  matchable,
  notExpired,
  OUT_OF_DATE,
  STALE_FACTS,
  STALE_FACTS_TESTS,
  STALE_ROW,
} from '../repositories/staleness.sql';
import type { StoredJob } from './compare';

export type StaleTest =
  | keyof typeof STALE_FACTS_TESTS
  | 'decision'
  | 'leftover_matches';

/** A job that is out of date, and nothing says it will be matched again. */
export interface StaleMiss {
  jobId: string;
  test: StaleTest;
}

/** A line of `match_requests` that is not tried again. */
export interface FailedLine {
  kind: string;
  target: string;
  lastError: string | null;
}

/** Every read the match check makes. */
export abstract class MatchCheckRepository {
  /**
   * Jobs in the matched set that are out of date, and merged or archived jobs with matches
   * left, that no open line explains and that did not change in the last `GRACE_MINUTES`.
   */
  abstract listStale(): Promise<StaleMiss[]>;
  /** Published profiles whose searches are behind, with no open line. */
  abstract listSearchesBehind(): Promise<string[]>;
  abstract listFailed(): Promise<FailedLine[]>;
  /** At most `n` random jobs that `loadCurrent` would return. */
  abstract sample(n: number): Promise<string[]>;
  /**
   * What is stored for the job. Null when it is out of the matched set or out of date, or is a
   * role its post asked to decide again within the last `GRACE_MINUTES`.
   */
  abstract loadCurrent(jobId: string): Promise<StoredJob | null>;
}

/** How long a change may take to reach the decision before it counts as missed. */
const GRACE_MINUTES = 5;

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const BOOL = 'pg/bool@1';
const JSONB = 'pg/jsonb@1';

type Raw = DatabaseTransaction['raw'];

/**
 * The moment before which a change is no longer recent. `now()` is when the check's transaction
 * started, so every change made while it runs is recent.
 */
const graceStart = (raw: Raw) =>
  raw.sql`(now() - make_interval(mins => ${GRACE_MINUTES}::int))`.returns(
    'pg/timestamptz-date@1',
  );

/** The job `j` did not change lately, and no open line explains it. */
const UNEXPLAINED = (raw: Raw) =>
  raw.sql`(j."updatedAt" < ${graceStart(raw)} AND NOT EXISTS (
    SELECT 1 FROM match_requests r WHERE r."failedAt" IS NULL
      AND (r."jobId" = j.id OR r.kind = 'all')))`.returns(BOOL);

/**
 * The job `j`, joined with its extraction `e` and facts `f`, can be computed again and compared.
 * A post's new verdict or author does not make its roles stale; it asks for them with "force".
 * A job that expired since the transaction started is left out by the real clock: the engine
 * may have stored it as closed by now.
 *
 * A CASE, not NOT: from a NOT over these ORs Postgres expects one row, and then reads every
 * extraction for each job (50 times slower on 11,000 jobs). It does not look into a CASE.
 */
const COMPARABLE = (raw: Raw) =>
  raw.sql`(${matchable(raw)} AND ${notExpired(raw)} AND CASE WHEN ${OUT_OF_DATE(raw)} THEN false ELSE true END
    AND (j."expiresAt" IS NULL OR j."expiresAt" > clock_timestamp())
    AND NOT EXISTS (
      SELECT 1 FROM match_requests r WHERE r."jobId" = j.id AND r.force
        AND r."failedAt" IS NULL AND r."updatedAt" >= ${graceStart(raw)}))`.returns(
    BOOL,
  );

export class PrismaMatchCheckRepository extends MatchCheckRepository {
  constructor(
    private readonly database: DatabaseService,
    private readonly matches: Pick<MatcherRepository, 'matchesForJob'>,
  ) {
    super();
  }

  private get db() {
    return this.database.db;
  }

  async listStale(): Promise<StaleMiss[]> {
    const { raw } = this.db;
    const outOfDate = await this.db.query(
      raw.sql`SELECT j.id AS "jobId", CASE
            WHEN ${STALE_FACTS_TESTS.facts_missing(raw)} THEN 'facts_missing'
            WHEN ${STALE_FACTS_TESTS.facts_extraction(raw)} THEN 'facts_extraction'
            WHEN ${STALE_FACTS_TESTS.facts_version(raw)} THEN 'facts_version'
            WHEN ${STALE_FACTS_TESTS.facts_inputs(raw)} THEN 'facts_inputs'
            ELSE 'decision' END AS test
        FROM normalized_jobs j
        JOIN job_extractions e ON e.id = j."currentExtractionId"
        LEFT JOIN job_facts f ON f."jobId" = j.id
        WHERE ${matchable(raw)} AND ${notExpired(raw)} AND ${UNEXPLAINED(raw)}
          -- OUT_OF_DATE, counting only the profiles whose own change is neither recent nor
          -- explained by a line. Stale facts are never explained by a profile.
          AND (${STALE_FACTS(raw)}
            OR (NOT f.closed AND EXISTS (
              SELECT 1 FROM profiles p JOIN users owner ON owner.id = p."userId"
              WHERE p.state = 'published'
                AND p."updatedAt" < ${graceStart(raw)} AND owner."updatedAt" < ${graceStart(raw)}
                AND NOT EXISTS (SELECT 1 FROM match_requests r
                  WHERE r."profileId" = p.id AND r.kind = 'profile' AND r."failedAt" IS NULL)
                AND ${STALE_ROW(raw)})))
        ORDER BY j.id ASC`
        .returnsRow({ jobId: UUID, test: TEXT })
        .build(),
    );
    const leftover = await this.db.query(
      raw.sql`SELECT j.id AS "jobId" FROM normalized_jobs j
        WHERE ${INACTIVE(raw)} AND ${UNEXPLAINED(raw)}
          AND EXISTS (SELECT 1 FROM job_matches m WHERE m."jobId" = j.id)
        ORDER BY j.id ASC`
        .returnsRow({ jobId: UUID })
        .build(),
    );
    return [
      ...outOfDate.map((r) => ({
        jobId: r.jobId as string,
        test: r.test as StaleTest,
      })),
      ...leftover.map((r) => ({
        jobId: r.jobId as string,
        test: 'leftover_matches' as const,
      })),
    ];
  }

  async listSearchesBehind(): Promise<string[]> {
    const { raw } = this.db;
    const rows = await this.db.query(
      raw.sql`SELECT p.id FROM profiles p
        WHERE p.state = 'published'
          AND (p."searchesVersion" IS NULL OR p."searchesVersion" < p."matchVersion")
          AND NOT EXISTS (SELECT 1 FROM match_requests r WHERE r."failedAt" IS NULL
            AND ((r."profileId" = p.id AND r.kind = 'searches') OR r.kind = 'all'))
        ORDER BY p.id ASC`
        .returnsRow({ id: UUID })
        .build(),
    );
    return rows.map((r) => r.id as string);
  }

  async listFailed(): Promise<FailedLine[]> {
    const { raw } = this.db;
    const rows = await this.db.query(
      raw.sql`SELECT kind, target, "lastError" FROM match_requests
        WHERE "failedAt" IS NOT NULL ORDER BY "failedAt" ASC, id ASC`
        .returnsRow({ kind: TEXT, target: TEXT, lastError: TEXT })
        .build(),
    );
    return rows.map((r) => ({
      kind: r.kind as string,
      target: r.target as string,
      lastError: r.lastError as string | null,
    }));
  }

  async sample(n: number): Promise<string[]> {
    const { raw } = this.db;
    const rows = await this.db.query(
      raw.sql`SELECT j.id FROM normalized_jobs j
        JOIN job_extractions e ON e.id = j."currentExtractionId"
        LEFT JOIN job_facts f ON f."jobId" = j.id
        WHERE ${COMPARABLE(raw)}
        ORDER BY random() LIMIT ${n}::int`
        .returnsRow({ id: UUID })
        .build(),
    );
    return rows.map((r) => r.id as string);
  }

  async loadCurrent(jobId: string): Promise<StoredJob | null> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT f."factsHash", f.closed,
          (SELECT COALESCE(jsonb_agg(p.id ORDER BY p.id), '[]'::jsonb)
            FROM profiles p WHERE p.state = 'published') AS published
        FROM normalized_jobs j
        JOIN job_extractions e ON e.id = j."currentExtractionId"
        LEFT JOIN job_facts f ON f."jobId" = j.id
        WHERE j.id = ${jobId}::uuid AND ${COMPARABLE(raw)}`
        .returnsRow({ factsHash: TEXT, closed: BOOL, published: JSONB })
        .build(),
    );
    if (!row) return null;
    return {
      factsHash: row.factsHash as string,
      closed: row.closed as boolean,
      published: row.published as unknown as string[],
      rows: await this.matches.matchesForJob(jobId),
    };
  }
}
