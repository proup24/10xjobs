import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import {
  cleanupDetailedJobs,
  publishProfile,
  seedPost,
  seedPostRole,
  seedProfile,
  type SeededJob,
} from './support/fixtures.js';
import { withCatalog } from './support/pg.js';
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

const PRIVILEGE = '42501';
const UNIQUE = '23505';

const scalar = async <T>(sql: string, params: unknown[]): Promise<T> =>
  withCatalog(async (c) => (await c.query(sql, params)).rows[0].v as T);

describe('email_sends', () => {
  let a: TestUser;
  let b: TestUser;
  let profileId: string;
  let post: SeededJob;
  let role: SeededJob;

  const row = (over: Record<string, unknown> = {}) => ({
    userId: a.id,
    profileId,
    jobId: role.jobId,
    postJobId: post.jobId,
    source: 'auto',
    status: 'pending',
    toAddress: 'Jobs@Acme.test',
    toNormalized: 'jobs@acme.test',
    ...over,
  });

  beforeAll(async () => {
    a = await createTestUser();
    b = await createTestUser();
    profileId = await seedProfile(a.id);
    await publishProfile(profileId);
    post = await seedPost({
      verdict: 'hiring',
      roles: [{ roleKey: 'role', email: 'jobs@acme.test', title: 'Sr. Dev' }],
    });
    role = await seedPostRole(post, 'role');
  });

  it('the owner reads their rows, another user none, and clients cannot write', async () => {
    const { data, error } = await admin()
      .from('email_sends')
      .insert(row({ status: 'sent' }))
      .select('id, mainStack, attempts, maybeSent')
      .single();
    expect(error).toBeNull();
    expect(data).toMatchObject({
      mainStack: [],
      attempts: 0,
      maybeSent: false,
    });
    const id = data?.id as string;

    expect((await a.client.from('email_sends').select('id')).data).toEqual([
      { id },
    ]);
    expect((await b.client.from('email_sends').select('id')).data).toEqual([]);

    const insert = await a.client.from('email_sends').insert(row());
    expect(insert.error?.code).toBe(PRIVILEGE);
    // No update or delete policy: RLS hides the row from those, so they touch nothing.
    await a.client
      .from('email_sends')
      .update({ status: 'cancelled' })
      .eq('id', id);
    await a.client.from('email_sends').delete().eq('id', id);
    const kept = await admin()
      .from('email_sends')
      .select('status')
      .eq('id', id);
    expect(kept.data).toEqual([{ status: 'sent' }]);
    await admin().from('email_sends').delete().eq('id', id);
  });

  it('refuses a second live send for a post, and allows one after a skip', async () => {
    await admin().from('email_sends').delete().eq('userId', a.id);
    const first = await admin()
      .from('email_sends')
      .insert(row())
      .select('id')
      .single();
    expect(first.error).toBeNull();
    const second = await admin().from('email_sends').insert(row());
    expect(second.error?.code).toBe(UNIQUE);
    const skip = await admin()
      .from('email_sends')
      .update({ status: 'skipped', reason: 'blocked' })
      .eq('id', first.data?.id as string);
    expect(skip.error).toBeNull();
    const third = await admin().from('email_sends').insert(row());
    expect(third.error).toBeNull();
    await admin().from('email_sends').delete().eq('userId', a.id);
  });

  it('checks source, status and the length of lastError', async () => {
    for (const bad of [
      { source: 'bot' },
      { status: 'queued' },
      { lastError: 'x'.repeat(201) },
    ]) {
      const { error } = await admin().from('email_sends').insert(row(bad));
      expect(error?.code).toBe('23514');
    }
  });

  it('job_decisions accepts source email', async () => {
    const { error } = await admin().from('job_decisions').insert({
      userId: a.id,
      jobId: role.jobId,
      status: 'applied',
      source: 'email',
    });
    expect(error).toBeNull();
    await admin().from('job_decisions').delete().eq('userId', a.id);
  });

  it('email_role_facts reads the title, kind, seniority and main stack', async () => {
    const got = await withCatalog(async (c) => {
      const { rows } = await c.query(
        'select * from public.email_role_facts($1)',
        [role.jobId],
      );
      return rows;
    });
    expect(got).toEqual([
      {
        title: 'Sr. Dev',
        roleKind: 'backend_engineer',
        seniority: 'senior',
        mainStack: ['typescript'],
      },
    ]);
  });

  it('email_role_facts returns nothing for a job that is not a post role', async () => {
    const got = await withCatalog(async (c) => {
      const { rows } = await c.query(
        'select * from public.email_role_facts($1)',
        [post.jobId],
      );
      return rows;
    });
    expect(got).toEqual([]);
  });
});

describe('email_title_key', () => {
  const key = (t: string) =>
    scalar<string>('select public.email_title_key($1) as v', [t]);

  it('folds the usual spellings to one key', async () => {
    const want = 'seniorfullstackengineer';
    expect(await key('Sr. Full-Stack Engineer')).toBe(want);
    expect(await key('senior full stack engineer')).toBe(want);
    expect(await key('Senior FullStack Eng')).toBe(want);
    expect(await key('Jr Front End Dev')).toBe('juniorfrontenddeveloper');
    expect(await key('SWE, Back-end')).toBe('softwareengineerbackend');
  });

  it('keeps different roles apart', async () => {
    expect(await key('Backend Developer')).not.toBe(
      await key('Frontend Developer'),
    );
  });

  it('replaces whole words only', async () => {
    expect(await key('devops engineer')).toBe('devopsengineer');
    expect(await key('Engineering Manager')).toBe('engineeringmanager');
    expect(await key('Srinivas')).toBe('srinivas');
  });
});

describe('email_same_role', () => {
  const same = (
    ta: string,
    ka: string | null,
    sa: string | null,
    xa: string[],
    tb: string,
    kb: string | null,
    sb: string | null,
    xb: string[],
  ) =>
    scalar<boolean>(
      'select public.email_same_role($1,$2,$3,$4,$5,$6,$7,$8) as v',
      [ta, ka, sa, xa, tb, kb, sb, xb],
    );

  it('is true for the same title key', async () => {
    expect(
      await same('x', 'a', 'senior', ['go'], 'x', 'b', 'junior', ['js']),
    ).toBe(true);
  });

  it('is true for the same kind and seniority with overlapping stacks', async () => {
    expect(
      await same('x', 'be', 'senior', ['node', 'go'], 'y', 'be', 'senior', [
        'go',
      ]),
    ).toBe(true);
  });

  it('is false for disjoint stacks', async () => {
    expect(
      await same('x', 'be', 'senior', ['node'], 'y', 'be', 'senior', ['go']),
    ).toBe(false);
  });

  it('is false for different kinds, or different seniorities', async () => {
    expect(
      await same('x', 'be', 'senior', ['go'], 'y', 'fe', 'senior', ['go']),
    ).toBe(false);
    expect(
      await same('x', 'be', 'senior', ['go'], 'y', 'be', 'junior', ['go']),
    ).toBe(false);
  });

  it('treats a null kind or seniority on either side as equal', async () => {
    expect(
      await same('x', null, 'senior', ['go'], 'y', 'be', 'senior', ['go']),
    ).toBe(true);
    expect(
      await same('x', 'be', 'senior', ['go'], 'y', 'be', null, ['go']),
    ).toBe(true);
  });

  it('is true when either stack is empty', async () => {
    expect(
      await same('x', 'be', 'senior', [], 'y', 'be', 'senior', ['go']),
    ).toBe(true);
    expect(
      await same('x', 'be', 'senior', ['go'], 'y', 'be', 'senior', []),
    ).toBe(true);
  });
});
