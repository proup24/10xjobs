import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import {
  cleanupDetailedJobs,
  enablePostSearch,
  postDetail,
  publishProfile,
  seedKeyedListing,
  seedMatchOn,
  seedPost,
  seedPostQuery,
  seedPostRawItem,
  seedPostRole,
  seedProfile,
  type SeededJob,
} from './support/fixtures.js';
import {
  SEND_FIT_CHECKS,
  seedEmailable,
  seedSend,
} from './support/email-fixtures.js';
import {
  cleanupTestUsers,
  createTestUser,
  type TestUser,
} from './support/test-users.js';

afterAll(async () => {
  await cleanupDetailedJobs();
  await cleanupTestUsers();
});

describe('post_details', () => {
  let a: TestUser;
  let stranger: TestUser;
  let post: SeededJob;
  let role: SeededJob;
  let listing: SeededJob;
  let unmatchedListing: SeededJob;
  let junk: SeededJob;
  const sources = [
    postDetail({
      authorKey: 'profile:sharer',
      authorName: 'Sam Sharer',
      original: { authorKey: 'profile:orig', authorName: 'Olga Original' },
    }),
  ];

  beforeAll(async () => {
    a = await createTestUser();
    stranger = await createTestUser();
    const profileA = await seedProfile(a.id);
    await publishProfile(profileA);
    await enablePostSearch(profileA);
    const key = `ats:greenhouse:acme:${randomUUID()}`;
    const otherKey = `ats:greenhouse:acme:${randomUUID()}`;
    listing = await seedKeyedListing({ jobKey: key });
    unmatchedListing = await seedKeyedListing({ jobKey: otherKey });
    post = await seedPost({
      verdict: 'hiring',
      roles: [{ roleKey: 'role', email: 'jobs@acme.test' }],
      sources,
    });
    role = await seedPostRole(post, 'role', [key, otherKey]);
    // It fits: the reason below is the first one left, not_switched_on.
    await seedMatchOn(a.id, profileA, role, {
      outcome: 'qualified',
      checks: SEND_FIT_CHECKS,
    });
    await seedMatchOn(a.id, profileA, listing, { outcome: 'qualified' });

    junk = await seedPost({ verdict: 'junk', reason: 'funnel' });
    await seedPostRawItem(junk.jobId, [await seedPostQuery(profileA)]);
  });

  it("returns a role's how to apply, its post's sources and its matched linked listing", async () => {
    const { data, error } = await a.client.rpc('post_details', {
      p_job_id: role.jobId,
    });
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    const [row] = data ?? [];
    expect(row).toMatchObject({
      jobId: role.jobId,
      kind: 'post_role',
      postJobId: post.jobId,
      authorRelation: 'employer',
      // Not switched on: no Gmail connection.
      emailPending: false,
      emailReason: 'not_switched_on',
      rescue: null,
      verdict: { value: 'hiring', confidence: 'sure', reason: 'hiring' },
      howToApply: { kinds: ['email'], email: 'jobs@acme.test' },
    });
    expect(row.sources).toEqual(sources);
    expect(row.linked).toEqual([
      {
        jobId: listing.jobId,
        kind: 'job',
        title: 'Senior Backend Engineer',
        authorName: null,
      },
    ]);
    expect(JSON.stringify(row.linked)).not.toContain(unmatchedListing.jobId);
  });

  it('a stranger gets no row', async () => {
    for (const job of [role, post, junk]) {
      const { data, error } = await stranger.client.rpc('post_details', {
        p_job_id: job.jobId,
      });
      expect(error).toBeNull();
      expect(data).toEqual([]);
    }
  });

  it("returns a Junk post found by the caller's search, with no role fields", async () => {
    const { data, error } = await a.client.rpc('post_details', {
      p_job_id: junk.jobId,
    });
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(data?.[0]).toMatchObject({
      jobId: junk.jobId,
      kind: 'post',
      postJobId: junk.jobId,
      howToApply: null,
      authorRelation: null,
      emailPending: false,
      emailReason: null,
      verdict: { value: 'junk', reason: 'funnel' },
    });
  });

  it('group_decision_job names the linked job that holds the decision', async () => {
    const none = await a.client.rpc('group_decision_job', {
      p_job_id: role.jobId,
    });
    expect(none.error).toBeNull();
    expect(none.data).toBeNull();
    const { error } = await admin()
      .from('job_decisions')
      .insert({ userId: a.id, jobId: listing.jobId, status: 'applied' });
    expect(error).toBeNull();
    const found = await a.client.rpc('group_decision_job', {
      p_job_id: role.jobId,
    });
    expect(found.data).toBe(listing.jobId);
    const other = await stranger.client.rpc('group_decision_job', {
      p_job_id: role.jobId,
    });
    expect(other.data).toBeNull();
  });

  it('a junk rescue carries the verdict it was rescued from, past a re-extraction', async () => {
    const rescued = await a.client.rpc('post_rescue', { p_job_id: junk.jobId });
    expect(rescued.error).toBeNull();
    const { error } = await admin()
      .from('job_extractions')
      .update({ verdict: 'hiring', verdictReason: 'hiring' })
      .eq('id', junk.extractionId);
    expect(error).toBeNull();
    const { data } = await a.client.rpc('post_details', {
      p_job_id: junk.jobId,
    });
    expect(data?.[0]).toMatchObject({
      verdict: { value: 'hiring', reason: 'hiring' },
      rescue: {
        origin: 'junk',
        verdict: { value: 'junk', reason: 'funnel', confidence: 'sure' },
      },
    });
  });
});

describe('post_details and the channel switches', () => {
  let u: TestUser;
  let profile: string;
  let role: SeededJob;
  let listing: SeededJob;

  const write = async (row: Record<string, unknown>) => {
    const { error } = await admin()
      .from('profiles')
      .update(row)
      .eq('id', profile);
    if (error) throw new Error(error.message);
  };

  const details = async () => {
    const { data, error } = await u.client.rpc('post_details', {
      p_job_id: role.jobId,
    });
    expect(error).toBeNull();
    return data ?? [];
  };

  beforeAll(async () => {
    u = await createTestUser();
    // Post search off; the linked listing is found by the LinkedIn job board.
    profile = await seedProfile(u.id);
    await publishProfile(profile);
    const key = `ats:greenhouse:acme:${randomUUID()}`;
    listing = await seedKeyedListing({ jobKey: key });
    const post = await seedPost({
      verdict: 'hiring',
      roles: [{ roleKey: 'role', email: 'jobs@acme.test' }],
    });
    role = await seedPostRole(post, 'role', [key]);
    await seedMatchOn(u.id, profile, role, { outcome: 'qualified' });
    await seedMatchOn(u.id, profile, listing, { outcome: 'qualified' });
  });

  it('returns nothing for a role while post search is off', async () => {
    expect(await details()).toEqual([]);
  });

  it('returns the role once post search is on', async () => {
    await write({ postSearch: true });
    const rows = await details();
    expect(rows).toHaveLength(1);
    expect(rows[0].linked).toMatchObject([{ jobId: listing.jobId }]);
  });

  it('drops a linked job no profile sees', async () => {
    await write({ postSearch: true, boardSearch: false });
    const rows = await details();
    expect(rows).toHaveLength(1);
    expect(rows[0].linked).toEqual([]);
    await write({ boardSearch: true });
  });
});

describe('post_details and a covering email', () => {
  it('post_details: the covering email of a covered sibling', async () => {
    const e = await seedEmailable({ siblings: ['two'] });
    const id = await seedSend(e, {
      to: e.address,
      ago: '1 minute',
      status: 'pending',
      title: 'Backend Engineer',
      job: { jobId: e.siblings[0].jobId, postJobId: e.post.jobId },
    });
    const { data, error } = await e.user.client.rpc('post_details', {
      p_job_id: e.role.jobId,
    });
    expect(error).toBeNull();
    expect(data).toMatchObject([
      {
        jobId: e.role.jobId,
        emailPending: false,
        emailReason: 'covered',
        covering: {
          id,
          kind: 'sibling',
          status: 'queued',
          jobId: e.siblings[0].jobId,
          postJobId: e.post.jobId,
          title: 'Backend Engineer',
          address: e.address,
        },
      },
    ]);
  });

  it('post_details: no covering for a role that is not covered', async () => {
    const e = await seedEmailable();
    const { data, error } = await e.user.client.rpc('post_details', {
      p_job_id: e.role.jobId,
    });
    expect(error).toBeNull();
    expect(data).toMatchObject([{ jobId: e.role.jobId, covering: null }]);
  });
});
