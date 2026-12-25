import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withCatalog } from './support/pg.js';
import {
  cleanupTestUsers,
  createTestUser,
  type TestUser,
} from './support/test-users.js';
import { cleanupVolume, seedVolume, TIMING_VOLUME } from './support/volume.js';

/**
 * Blocking or unblocking an author must walk only that author's roles (and, on unblock, the roles
 * that have link keys), not every post role match of the user. These tests count the work (function
 * calls and sequential scans), not the time, so CI does not flake.
 *
 * The measured statements run over withCatalog, not a user client: the counters in
 * pg_stat_xact_user_functions and pg_stat_xact_user_tables are readable only inside the
 * transaction that did the work. Each test ends in ROLLBACK, so the tests don't affect each other.
 */

const AUTHOR = 'profile:author7';

/** Calls of each public function so far in this transaction (needs track_functions = 'all'). */
const calls = async (c: pg.Client): Promise<Record<string, number>> => {
  const { rows } = await c.query<{ funcname: string; calls: string }>(
    `SELECT funcname, calls FROM pg_stat_xact_user_functions WHERE schemaname = 'public'`,
  );
  return Object.fromEntries(rows.map((r) => [r.funcname, Number(r.calls)]));
};
const seqScans = async (c: pg.Client): Promise<number> => {
  const { rows } = await c.query<{ seq_scan: string }>(
    `SELECT seq_scan FROM pg_stat_xact_user_tables WHERE schemaname = 'public' AND relname = 'normalized_jobs'`,
  );
  return Number(rows[0]?.seq_scan ?? 0);
};
const delta = (
  before: Record<string, number>,
  after: Record<string, number>,
  name: string,
): number => (after[name] ?? 0) - (before[name] ?? 0);

describe('blocking an author at volume', () => {
  let user: TestUser;

  beforeAll(async () => {
    user = await createTestUser();
    await seedVolume(user.id, {
      ...TIMING_VOLUME,
      boardQualified: 0,
      boardReview: 0,
      boardRejected: 0,
      junkPosts: 0,
      rescues: 0,
      applied: 0,
      dismissed: 0,
    });
  }, 120_000);

  afterAll(async () => {
    await cleanupVolume();
    await cleanupTestUsers();
  }, 120_000);

  /** The user's volume roles whose parent post has AUTHOR. */
  const authorRoles = async (c: pg.Client): Promise<string[]> => {
    const { rows } = await c.query<{ id: string }>(
      `SELECT r.id FROM public.normalized_jobs r
         JOIN public.normalized_jobs p ON p.id = r."parentJobId"
         JOIN public.job_matches m ON m."jobId" = r.id AND m."userId" = $1
        WHERE r.kind = 'post_role' AND p.kind = 'post'
          AND $2 = ANY (public.post_author_keys(p."postSources"))`,
      [user.id, AUTHOR],
    );
    return rows.map((r) => r.id);
  };
  const blockDecisions = async (c: pg.Client): Promise<string[]> => {
    const { rows } = await c.query<{ jobId: string }>(
      `SELECT "jobId" FROM public.job_decisions WHERE "userId" = $1 AND source = 'block'`,
      [user.id],
    );
    return rows.map((r) => r.jobId);
  };

  it("a block walks only the author's roles", async () => {
    await withCatalog(async (c) => {
      await c.query('BEGIN');
      try {
        await c.query(`SET LOCAL track_functions = 'all'`);
        const mine = await authorRoles(c);
        expect(mine.length).toBeGreaterThanOrEqual(1);
        expect(mine.length).toBeLessThanOrEqual(100);

        const callsBefore = await calls(c);
        const scansBefore = await seqScans(c);
        await c.query(
          `INSERT INTO public.blocked_authors (id, "userId", "authorKey") VALUES (gen_random_uuid(), $1, $2)`,
          [user.id, AUTHOR],
        );
        const callsAfter = await calls(c);
        const scansAfter = await seqScans(c);

        expect((await blockDecisions(c)).sort()).toEqual([...mine].sort());
        expect(
          delta(callsBefore, callsAfter, 'job_link_group'),
        ).toBeLessThanOrEqual(2 * mine.length);
        expect(scansAfter - scansBefore).toBe(0);
      } finally {
        await c.query('ROLLBACK');
      }
    });
  });

  it("an unblock walks only the author's roles and the linked ones", async () => {
    await withCatalog(async (c) => {
      await c.query('BEGIN');
      try {
        await c.query(`SET LOCAL track_functions = 'all'`);
        const mine = await authorRoles(c);
        expect(mine.length).toBeGreaterThanOrEqual(1);
        expect(mine.length).toBeLessThanOrEqual(100);

        // Three roles of other authors have link keys.
        const linked = await c.query(
          `UPDATE public.normalized_jobs SET "linkKeys" = ARRAY['ats:greenhouse:acme:volume-' || id]
            WHERE id IN (SELECT m."jobId" FROM public.job_matches m
                           JOIN public.normalized_jobs r ON r.id = m."jobId" AND r.kind = 'post_role'
                          WHERE m."userId" = $1 AND NOT (m."jobId" = ANY ($2::uuid[]))
                          LIMIT 3)`,
          [user.id, mine],
        );
        expect(linked.rowCount).toBe(3);

        await c.query(
          `INSERT INTO public.blocked_authors (id, "userId", "authorKey") VALUES (gen_random_uuid(), $1, $2)`,
          [user.id, AUTHOR],
        );
        // A block decision on every other volume role, as if their authors were blocked too.
        await c.query(
          `INSERT INTO public.job_decisions ("userId", "jobId", status, reason, source)
           SELECT $1, m."jobId", 'dismissed', 'blocked_author', 'block'
             FROM public.job_matches m
             JOIN public.normalized_jobs r ON r.id = m."jobId" AND r.kind = 'post_role'
            WHERE m."userId" = $1
           ON CONFLICT DO NOTHING`,
          [user.id],
        );
        await c.query('ANALYZE public.normalized_jobs');
        await c.query('ANALYZE public.job_decisions');
        const others = (await blockDecisions(c)).filter(
          (id) => !mine.includes(id),
        );

        const callsBefore = await calls(c);
        await c.query(
          `DELETE FROM public.blocked_authors WHERE "userId" = $1 AND "authorKey" = $2`,
          [user.id, AUTHOR],
        );
        const callsAfter = await calls(c);

        expect((await blockDecisions(c)).sort()).toEqual(others.sort());
        expect(
          delta(callsBefore, callsAfter, 'link_group_has_author'),
        ).toBeLessThanOrEqual(3);
        expect(
          delta(callsBefore, callsAfter, 'job_link_group'),
        ).toBeLessThanOrEqual(2 * mine.length + 6);
      } finally {
        await c.query('ROLLBACK');
      }
    });
  });
});
