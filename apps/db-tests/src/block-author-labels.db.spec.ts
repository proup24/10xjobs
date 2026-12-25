import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import {
  cleanupDetailedJobs,
  linkedinJobId,
  postDetail,
  publishProfile,
  seedKeyedListing,
  seedMatchOn,
  seedPost,
  seedPostRole,
  seedProfile,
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

describe('blocking an author labels their undecided matches', () => {
  let a: TestUser;
  let b: TestUser;
  let p1: string;
  let p2: string;
  let jane: string;
  let acme: string;
  let r1: string;
  let r2: string;
  let r3: string;
  let r4: string;

  const role = async (sources: Record<string, unknown>[], roleKey: string) => {
    const post = await seedPost({
      verdict: 'hiring',
      roles: [{ roleKey }],
      sources,
    });
    return seedPostRole(post, roleKey);
  };

  beforeEach(async () => {
    a = await createTestUser();
    b = await createTestUser();
    p1 = await seedProfile(a.id);
    await publishProfile(p1);
    p2 = await seedProfile(a.id);
    await publishProfile(p2);
    const pb = await seedProfile(b.id);
    await publishProfile(pb);
    jane = `profile:jane-${randomUUID()}`;
    acme = `company:acme-${randomUUID()}`;
    const other = `profile:other-${randomUUID()}`;

    const j1 = await role([postDetail({ authorKey: jane })], 'r1');
    await seedMatchOn(a.id, p1, j1, { outcome: 'qualified' });
    await seedMatchOn(a.id, p2, j1, {
      outcome: 'review',
      review: { rule: 'stack', field: 'techTags' },
    });
    await seedMatchOn(b.id, pb, j1, { outcome: 'qualified' });
    r1 = j1.jobId;

    const j2 = await role(
      [
        postDetail({
          authorKey: jane,
          original: { authorKey: acme, authorName: 'Acme' },
        }),
      ],
      'r2',
    );
    await seedMatchOn(a.id, p1, j2, { outcome: 'rejected' });
    r2 = j2.jobId;

    const j3 = await role([postDetail({ authorKey: other })], 'r3');
    await seedMatchOn(a.id, p1, j3, { outcome: 'qualified' });
    r3 = j3.jobId;

    const j4 = await role([postDetail({ authorKey: jane })], 'r4');
    await seedMatchOn(a.id, p1, j4, { outcome: 'qualified' });
    r4 = j4.jobId;
    const { error } = await admin()
      .from('job_decisions')
      .insert({ userId: a.id, jobId: r4, status: 'applied', source: 'app' });
    expect(error).toBeNull();
  });

  const block = async (user: TestUser, authorKey: string) => {
    const { error } = await user.client
      .from('blocked_authors')
      .insert({ id: randomUUID(), userId: user.id, authorKey });
    expect(error).toBeNull();
  };
  const unblock = async (user: TestUser, authorKey: string) => {
    const { error } = await user.client
      .from('blocked_authors')
      .delete()
      .eq('userId', user.id)
      .eq('authorKey', authorKey);
    expect(error).toBeNull();
  };
  const decisions = async (userId: string) => {
    const { data, error } = await admin()
      .from('job_decisions')
      .select('*')
      .eq('userId', userId);
    expect(error).toBeNull();
    return data ?? [];
  };

  it('blocking Jane as A dismisses R1 and R2 with reason blocked_author and source block', async () => {
    await block(a, jane);
    const rows = await decisions(a.id);
    const blocked = rows.filter((d) => d.source === 'block');
    expect(blocked.map((d) => d.jobId).sort()).toEqual([r1, r2].sort());
    for (const d of blocked)
      expect(d).toMatchObject({
        status: 'dismissed',
        reason: 'blocked_author',
        source: 'block',
      });
    const snap = blocked.find((d) => d.jobId === r1)!.matchSnapshot as {
      profileId: string;
      outcome: string;
      matcherVersion: number;
      checks: unknown;
    }[];
    expect(snap).toHaveLength(2);
    expect(snap.map((s) => s.profileId).sort()).toEqual([p1, p2].sort());
    expect(
      Object.fromEntries(snap.map((s) => [s.profileId, s.outcome])),
    ).toEqual({ [p1]: 'qualified', [p2]: 'review' });
    for (const s of snap) {
      expect(s).toHaveProperty('outcome');
      expect(s).toHaveProperty('matcherVersion');
      expect(s).toHaveProperty('checks');
    }
  });

  it("leaves R3, R4's applied decision, and B's decisions untouched", async () => {
    await block(a, jane);
    const rows = await decisions(a.id);
    expect(rows.find((d) => d.jobId === r3)).toBeUndefined();
    expect(rows.find((d) => d.jobId === r4)).toMatchObject({
      status: 'applied',
      source: 'app',
    });
    expect(await decisions(b.id)).toEqual([]);
  });

  it('matches the key case-insensitively', async () => {
    const id = randomUUID();
    const mixed = await role(
      [postDetail({ authorKey: `profile:Mixed-${id}` })],
      'mixed',
    );
    await seedMatchOn(a.id, p1, mixed);
    await block(a, `profile:mixed-${id}`);
    const rows = await decisions(a.id);
    expect(rows.find((d) => d.jobId === mixed.jobId)).toMatchObject({
      status: 'dismissed',
      reason: 'blocked_author',
      source: 'block',
    });
  });

  it('unblocking Jane removes only the block rows', async () => {
    await block(a, jane);
    await block(b, jane);
    const edit = await a.client
      .from('job_decisions')
      .update({ reason: 'company', source: 'app' })
      .eq('jobId', r1)
      .select();
    expect(edit.error).toBeNull();
    expect(edit.data).toHaveLength(1);
    await unblock(a, jane);
    const rows = await decisions(a.id);
    expect(rows.find((d) => d.jobId === r1)).toMatchObject({
      reason: 'company',
      source: 'app',
    });
    expect(rows.find((d) => d.jobId === r2)).toBeUndefined();
    expect(rows.find((d) => d.jobId === r4)).toMatchObject({
      status: 'applied',
    });
    // B's own block of Jane and its dismissal of R1 are untouched by A's unblock.
    expect((await decisions(b.id)).find((d) => d.jobId === r1)).toMatchObject({
      status: 'dismissed',
      reason: 'blocked_author',
      source: 'block',
    });
  });

  it('a role with two blocked authors stays dismissed until both are unblocked', async () => {
    await block(a, acme);
    await block(a, jane);
    await block(b, jane);
    await unblock(a, jane);
    expect((await decisions(a.id)).find((d) => d.jobId === r2)).toMatchObject({
      status: 'dismissed',
      source: 'block',
    });
    await unblock(a, acme);
    expect((await decisions(a.id)).find((d) => d.jobId === r2)).toBeUndefined();
    expect((await decisions(b.id)).find((d) => d.jobId === r1)).toMatchObject({
      source: 'block',
    });
  });

  it('an author who is only the original of a share is labelled', async () => {
    await block(a, acme);
    const rows = await decisions(a.id);
    expect(rows.find((d) => d.jobId === r2)).toMatchObject({
      reason: 'blocked_author',
      source: 'block',
    });
    expect(rows.find((d) => d.jobId === r1)).toBeUndefined();
  });

  it('a labelling failure undoes the block', async () => {
    await withCatalog(async (c) => {
      await c.query('BEGIN');
      try {
        await c.query(
          `ALTER TABLE public.job_decisions ADD CONSTRAINT test_no_block CHECK (source <> 'block') NOT VALID`,
        );
        await c.query('SAVEPOINT s');
        await expect(
          c.query(
            `INSERT INTO public.blocked_authors (id, "userId", "authorKey") VALUES (gen_random_uuid(), $1, $2)`,
            [a.id, jane],
          ),
        ).rejects.toMatchObject({ code: '23514' });
        await c.query('ROLLBACK TO SAVEPOINT s');
        const { rows } = await c.query(
          `SELECT 1 FROM public.blocked_authors WHERE "userId" = $1 AND "authorKey" = $2`,
          [a.id, jane],
        );
        expect(rows).toEqual([]);
      } finally {
        await c.query('ROLLBACK');
      }
    });
  });

  describe('linked jobs', () => {
    const linkKey = () => `ats:greenhouse:acme:${randomUUID()}`;
    const linkedRole = async (
      authorKey: string,
      roleKey: string,
      key: string,
    ) => {
      const post = await seedPost({
        verdict: 'hiring',
        roles: [{ roleKey }],
        sources: [postDetail({ authorKey })],
      });
      const r = await seedPostRole(post, roleKey, [key]);
      await seedMatchOn(a.id, p1, r, { outcome: 'qualified' });
      return r.jobId;
    };

    it('a role linked to a listing is not labelled, nor is the listing', async () => {
      const key = linkKey();
      const listing = await seedKeyedListing({ jobKey: key });
      await seedMatchOn(a.id, p1, listing, { outcome: 'qualified' });
      const role = await linkedRole(jane, 'linked-listing', key);
      await block(a, jane);
      const ids = (await decisions(a.id)).map((d) => d.jobId);
      expect(ids).not.toContain(role);
      expect(ids).not.toContain(listing.jobId);
    });

    it('a role linked to a role of an unblocked author is not labelled', async () => {
      const key = linkKey();
      const other = await linkedRole(`profile:other-${randomUUID()}`, 'o', key);
      const role = await linkedRole(jane, 'j', key);
      await block(a, jane);
      const ids = (await decisions(a.id)).map((d) => d.jobId);
      expect(ids).not.toContain(role);
      expect(ids).not.toContain(other);
    });

    it('roles linked across two blocked authors are labelled once both are blocked, and lose it when one is unblocked', async () => {
      const key = linkKey();
      const forJane = await linkedRole(jane, 'j', key);
      const forAcme = await linkedRole(acme, 'a', key);
      await block(a, jane);
      expect((await decisions(a.id)).map((d) => d.jobId)).not.toContain(
        forJane,
      );
      await block(a, acme);
      const rows = (await decisions(a.id)).filter((d) =>
        [forJane, forAcme].includes(d.jobId),
      );
      expect(rows.map((d) => d.jobId).sort()).toEqual(
        [forJane, forAcme].sort(),
      );
      for (const d of rows)
        expect(d).toMatchObject({ reason: 'blocked_author', source: 'block' });
      await unblock(a, acme);
      expect(
        (await decisions(a.id)).filter((d) =>
          [forJane, forAcme].includes(d.jobId),
        ),
      ).toEqual([]);
    });

    it("a listing that joined later: unblocking one author frees the other's role", async () => {
      const key = linkKey();
      const id = linkedinJobId();
      const forJane = await linkedRole(jane, 'j', key);
      const forAcme = await linkedRole(acme, 'a', `linkedin-job:${id}`);
      await block(a, jane);
      await block(a, acme);
      const before = (await decisions(a.id)).filter((d) =>
        [forJane, forAcme].includes(d.jobId),
      );
      expect(before.map((d) => d.jobId).sort()).toEqual(
        [forJane, forAcme].sort(),
      );
      for (const d of before) expect(d).toMatchObject({ source: 'block' });
      await seedKeyedListing({ jobKey: key, linkedinId: id });
      await unblock(a, acme);
      expect(
        (await decisions(a.id)).filter((d) =>
          [forJane, forAcme].includes(d.jobId),
        ),
      ).toEqual([]);
    });
  });
});
