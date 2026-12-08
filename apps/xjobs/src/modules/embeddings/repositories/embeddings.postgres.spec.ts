import { randomUUID } from 'node:crypto';
import { createDatabaseClient, type DatabaseClient } from '@xjobs/database';

/**
 * Needs PROCESSOR_TEST_DATABASE_URL: a disposable `processor_test` database on
 * 127.0.0.1, migrated to the current contract. Truncates its tables. Every
 * test on that database lives in the matcher and processor specs and this one,
 * so they never run in parallel.
 */
const url = process.env.PROCESSOR_TEST_DATABASE_URL;
const t0 = new Date('2026-12-01T08:00:00Z');
const DIM = 384;
const TEXT = 'pg/text@1';
const BOOL = 'pg/bool@1';

/** A unit vector of 384 dimensions with weight on the first two axes. */
function axes(x: number, y: number): number[] {
  const norm = Math.hypot(x, y);
  const v = new Array<number>(DIM).fill(0);
  v[0] = x / norm;
  v[1] = y / norm;
  return v;
}

const literal = (v: number[]) => `[${v.join(',')}]`;

describe.skipIf(!url)('job embeddings in PostgreSQL', () => {
  let db: DatabaseClient;

  async function sql(statement: TemplateStringsArray): Promise<void> {
    await db.execute(db.raw.sql(statement).affectedCount().build());
  }

  async function job(): Promise<string> {
    const row = await db.orm.public.NormalizedJob.create({
      jobKey: randomUUID(),
      kind: 'job',
      status: 'active',
      mergedIntoId: null,
      title: 'Backend Engineer',
      companyName: 'Acme',
      location: 'Berlin, Germany',
      contractType: null,
      experienceLevel: null,
      salaryText: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      descriptionText: 'We build things.',
      postingUrl: `https://example.com/${randomUUID()}`,
      closed: false,
      fieldSources: {},
      firstSeenAt: t0,
      lastSeenAt: t0,
      processingStatus: 'processed',
      processingReason: null,
      processingRequestedAt: t0,
      normalizerVersion: 1,
    } as never);
    return row.id;
  }

  async function embed(jobId: string, vector: number[]): Promise<void> {
    await db.execute(
      db.raw
        .sql`INSERT INTO job_embeddings ("id", "jobId", model, "chunkIndex", "jobUpdatedAt", "textHash", vector, "createdAt")
          VALUES (${randomUUID()}::uuid, ${jobId}::uuid, 'test-model', -1, ${t0.toISOString()}::timestamptz, 'h', ${literal(vector)}::vector, now())`
        .affectedCount()
        .build(),
    );
  }

  beforeAll(() => {
    const target = new URL(url!);
    if (
      target.hostname !== '127.0.0.1' ||
      target.pathname !== '/processor_test'
    )
      throw new Error('Use a disposable localhost processor_test database');
    db = createDatabaseClient({
      url: url!,
      connectionTimeoutMs: 3000,
      idleTimeoutMs: 1000,
      slowQueryMs: 60000,
      logQueries: false,
    });
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await sql`TRUNCATE job_embeddings, profile_embeddings, job_relevance, normalized_jobs CASCADE`;
  });

  it('returns the nearest job vector by cosine distance', async () => {
    const near = await job();
    const far = await job();
    await embed(near, axes(1, 0));
    await embed(far, axes(0, 1));
    const query = literal(axes(0.9, 0.1));
    const [row] = await db.query(
      db.raw
        .sql`SELECT "jobId"::text AS "jobId" FROM job_embeddings ORDER BY vector <=> ${query}::vector LIMIT 1`
        .returnsRow({ jobId: TEXT })
        .build(),
    );
    expect(row?.jobId).toBe(near);
  });

  it('has the HNSW index on whole-job vectors and RLS on the three tables', async () => {
    const [index] = await db.query(
      db.raw
        .sql`SELECT indexdef FROM pg_indexes WHERE tablename = 'job_embeddings' AND indexname = 'job_embeddings_vector_hnsw'`
        .returnsRow({ indexdef: TEXT })
        .build(),
    );
    expect(index?.indexdef).toMatch(/USING hnsw/);
    expect(index?.indexdef).toMatch(/vector_cosine_ops/);
    expect(index?.indexdef).toMatch(/"chunkIndex" = '?-1'?/);
    for (const table of [
      'job_embeddings',
      'profile_embeddings',
      'job_relevance',
    ]) {
      const [rls] = await db.query(
        db.raw
          .sql`SELECT relrowsecurity AS on FROM pg_class WHERE oid = ${`public.${table}`}::regclass`
          .returnsRow({ on: BOOL })
          .build(),
      );
      expect(rls?.on, table).toBe(true);
    }
  });
});
