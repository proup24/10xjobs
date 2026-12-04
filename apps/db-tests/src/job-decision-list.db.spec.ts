import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, anon } from './support/admin.js';
import {
  cleanupDetailedJobs,
  publishProfile,
  seedDetailedJob,
  seedMatchOn,
  seedProfile,
} from './support/fixtures.js';
import {
  cleanupTestUsers,
  createTestUser,
  type TestUser,
} from './support/test-users.js';

// Detailed jobs reference the users' profiles, so they go before the users.
afterAll(async () => {
  await cleanupDetailedJobs();
  await cleanupTestUsers();
});

type Row = Record<string, unknown> & { jobId: string };
type PageRow = Row & { status: string; decidedAt: string };

const list = async (user: TestUser): Promise<Row[]> => {
  const { data, error } = await user.client.rpc('job_decision_list');
  if (error) throw new Error(error.message);
  return data as Row[];
};

describe('job_decision_list', () => {
  let a: TestUser;
  let b: TestUser;
  let j1: string;
  let j2: string;

  beforeAll(async () => {
    a = await createTestUser();
    b = await createTestUser();
    const profileA = await seedProfile(a.id);
    await publishProfile(profileA);
    const first = await seedDetailedJob({
      channels: ['ASHBY', 'LINKEDIN_JOB_BOARD'],
    });
    const second = await seedDetailedJob();
    await seedMatchOn(a.id, profileA, first);
    await seedMatchOn(a.id, profileA, second);
    j1 = first.jobId;
    j2 = second.jobId;
    const applied = await a.client
      .from('job_decisions')
      .insert({ userId: a.id, jobId: j1, status: 'applied' });
    expect(applied.error).toBeNull();
    const dismissed = await a.client.from('job_decisions').insert({
      userId: a.id,
      jobId: j2,
      status: 'dismissed',
      reason: 'stack',
    });
    expect(dismissed.error).toBeNull();
  });

  it("lists the caller's decisions newest first", async () => {
    const rows = await list(a);
    expect(rows.map((r) => r.jobId)).toEqual([j2, j1]);
    expect(rows[0]).toMatchObject({ status: 'dismissed', reason: 'stack' });
    expect(rows[1]).toMatchObject({
      status: 'applied',
      reason: null,
      title: 'Senior Backend Engineer',
      closed: false,
      hasMatch: true,
      channels: ['ASHBY', 'LINKEDIN_JOB_BOARD'],
    });
  });

  it('keeps a job whose match is gone', async () => {
    const gone = await admin()
      .from('job_matches')
      .delete()
      .eq('userId', a.id)
      .eq('jobId', j1);
    expect(gone.error).toBeNull();
    const rows = await list(a);
    const row = rows.find((r) => r.jobId === j1);
    expect(row).toMatchObject({ hasMatch: false });
    expect(rows.find((r) => r.jobId === j2)).toMatchObject({ hasMatch: true });
  });

  it('keeps a closed job', async () => {
    const closed = await admin()
      .from('normalized_jobs')
      .update({ closed: true })
      .eq('id', j1);
    expect(closed.error).toBeNull();
    const row = (await list(a)).find((r) => r.jobId === j1);
    expect(row).toMatchObject({ closed: true });
  });

  it('returns nothing for another user or anon', async () => {
    expect(await list(b)).toEqual([]);
    const { data, error } = await anon().rpc('job_decision_list');
    expect(error?.message).toMatch(/permission denied/);
    expect(data).toBeNull();
  });
});

describe('job_decision_page and job_decision_counts', () => {
  let c: TestUser;
  let d: TestUser;
  // c's applied jobs, newest decision first.
  const applied: string[] = [];
  // c's dismissed jobs, all decided at the same instant.
  const tied: string[] = [];
  let expired: string;
  const base = Date.now() - 60_000;
  const at = (minutesAgo: number) =>
    new Date(base - minutesAgo * 60_000).toISOString();
  const TIE = at(100);

  async function decide(
    user: TestUser,
    jobId: string,
    status: 'applied' | 'dismissed' | 'expired',
    decidedAt: string,
  ): Promise<void> {
    // Straight in: the page reads decisions whatever became of their match.
    const { error } = await admin()
      .from('job_decisions')
      .insert({ userId: user.id, jobId, status, decidedAt });
    if (error) throw new Error(`Could not decide: ${error.message}`);
  }

  async function page(
    user: TestUser,
    status: string,
    after: { at: string; jobId: string } | null,
    limit: number,
  ): Promise<PageRow[]> {
    const { data, error } = await user.client.rpc('job_decision_page', {
      p_status: status,
      p_after_at: after?.at ?? null,
      p_after_job: after?.jobId ?? null,
      p_limit: limit,
    });
    if (error) throw new Error(error.message);
    return data as PageRow[];
  }

  async function all(
    user: TestUser,
    status: string,
    limit: number,
  ): Promise<PageRow[][]> {
    const pages: PageRow[][] = [];
    let after: { at: string; jobId: string } | null = null;
    for (;;) {
      const rows = await page(user, status, after, limit);
      pages.push(rows);
      if (rows.length === 0 || pages.length > 20) return pages;
      const last = rows[rows.length - 1];
      after = { at: last.decidedAt, jobId: last.jobId };
    }
  }

  async function counts(user: TestUser): Promise<Record<string, number>> {
    const { data, error } = await user.client.rpc('job_decision_counts');
    if (error) throw new Error(error.message);
    return Object.fromEntries(
      (data as Array<{ status: string; count: number }>).map((r) => [
        r.status,
        r.count,
      ]),
    );
  }

  beforeAll(async () => {
    c = await createTestUser();
    d = await createTestUser();
    for (let i = 0; i < 12; i++) {
      const { jobId } = await seedDetailedJob();
      await decide(c, jobId, 'applied', at(i));
      applied.push(jobId);
    }
    for (let i = 0; i < 3; i++) {
      const { jobId } = await seedDetailedJob();
      await decide(c, jobId, 'dismissed', TIE);
      tied.push(jobId);
    }
    tied.sort();
    expired = (await seedDetailedJob()).jobId;
    await decide(c, expired, 'expired', at(200));
    // d applied to a job c dismissed, and to one of its own.
    await decide(d, tied[0], 'applied', at(1));
    await decide(d, (await seedDetailedJob()).jobId, 'applied', at(2));
  });

  it('job_decision_page pages one status by decidedAt with no gap or repeat', async () => {
    const pages = await all(c, 'applied', 5);
    expect(pages.map((p) => p.length)).toEqual([5, 5, 2, 0]);
    const rows = pages.flat();
    expect(rows.map((r) => r.jobId)).toEqual(applied);
    expect(new Set(rows.map((r) => r.status))).toEqual(new Set(['applied']));
    // The same columns as job_decision_list.
    const listed = await list(c);
    expect(rows[0]).toEqual(listed.find((r) => r.jobId === applied[0]));
  });

  it('same decidedAt ties break by jobId', async () => {
    const pages = await all(c, 'dismissed', 2);
    expect(pages.map((p) => p.length)).toEqual([2, 1, 0]);
    expect(pages.flat().map((r) => r.jobId)).toEqual(tied);
  });

  it('called with only p_status it returns the first page of 20', async () => {
    const { data, error } = await c.client.rpc('job_decision_page', {
      p_status: 'applied',
    });
    expect(error).toBeNull();
    expect((data as PageRow[]).map((r) => r.jobId)).toEqual(applied);
  });

  it('job_decision_counts counts each status', async () => {
    expect(await counts(c)).toEqual({ applied: 12, dismissed: 3, expired: 1 });
    expect((await page(c, 'expired', null, 20)).map((r) => r.jobId)).toEqual([
      expired,
    ]);
  });

  it('each job_decision_counts count equals job_decision_page paged to the end', async () => {
    const n = await counts(c);
    for (const status of ['applied', 'dismissed', 'expired']) {
      const rows = (await all(c, status, 5)).flat();
      expect(new Set(rows.map((r) => r.jobId)).size).toBe(rows.length);
      expect(rows.length).toBe(n[status]);
    }
  });

  it("another user's decisions never appear", async () => {
    expect(await counts(d)).toEqual({ applied: 2, dismissed: 0, expired: 0 });
    const dApplied = (await page(d, 'applied', null, 20)).map((r) => r.jobId);
    expect(dApplied).toHaveLength(2);
    expect(dApplied).toContain(tied[0]);
    expect(dApplied.filter((id) => applied.includes(id))).toEqual([]);
    expect(await page(d, 'dismissed', null, 20)).toEqual([]);
    expect((await all(c, 'applied', 20)).flat().map((r) => r.jobId)).toEqual(
      applied,
    );
    const p = await anon().rpc('job_decision_page', {
      p_status: 'applied',
      p_after_at: null,
      p_after_job: null,
      p_limit: 20,
    });
    expect(p.error?.message).toMatch(/permission denied/);
    const n = await anon().rpc('job_decision_counts');
    expect(n.error?.message).toMatch(/permission denied/);
  });
});
