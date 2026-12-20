import { randomUUID } from 'node:crypto';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { withCatalog } from './support/pg.js';
import { admin } from './support/admin.js';
import {
  actAs,
  connectGmail,
  postedAt,
  SEND_FIT_CHECKS,
  withSendingOn,
} from './support/email-fixtures.js';
import {
  addExtraction,
  cleanupDetailedJobs,
  detailedDocument,
  jobSourceIds,
  postDetail,
  publishProfile,
  seedDetailedJob,
  seedJobSource,
  seedKeyedListing,
  seedMatchOn,
  seedPost,
  seedPostRole,
  seedProfile,
  setPlaceTimes,
  setRawFirstSeen,
  type SeededJob,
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

// Postgres' insufficient_privilege.
const DENIED = '42501';

type Delivery = {
  id: string;
  userId: string;
  webhookId: string;
  kind: string;
  profileId: string;
  jobId: string;
  matchId: string;
  trigger: string;
  status: string;
  attempts: number;
  payload: unknown;
};

/**
 * The send rules (spec "What gets sent"): `webhook_enqueue_match` creates one delivery per
 * (profile, job) for a new job while the user's webhook is on, and the review trigger runs
 * the same rules when the user approves a review.
 */
describe('webhooks, webhook_deliveries and webhook_enqueue_match', () => {
  let a: TestUser;
  let b: TestUser;
  let profileA: string;
  let webhookA: string;

  beforeAll(async () => {
    a = await createTestUser();
    b = await createTestUser();
    // Post search on, for the post roles' cases.
    profileA = await seedProfile(a.id, { postSearch: true });
    await publishProfile(profileA);
    webhookA = randomUUID();
    await withCatalog((c) =>
      c.query(
        `INSERT INTO public.webhooks (id, "userId", url) VALUES ($1, $2, 'https://hook.example.com/a')`,
        [webhookA, a.id],
      ),
    );
  });

  // Every case starts from: profile published 3 days ago, with post search on since then,
  // webhook on since 2 days ago.
  beforeEach(async () => {
    await withCatalog(async (c) => {
      await c.query(
        `UPDATE public.profiles
            SET "publishedAt" = now() - interval '3 days', "postSearchOnAt" = now() - interval '3 days'
          WHERE id = $1`,
        [profileA],
      );
      await c.query(
        `UPDATE public.webhooks
            SET enabled = true, "disabledReason" = NULL, "enabledSince" = now() - interval '2 days'
          WHERE id = $1`,
        [webhookA],
      );
    });
  });

  /** Moves a job's first (and last) sighting to `ago` before now. */
  const seenAgo = (jobId: string, ago: string) =>
    withCatalog((c) =>
      c.query(
        `UPDATE public.normalized_jobs
            SET "firstSeenAt" = now() - $2::interval, "lastSeenAt" = now()
          WHERE id = $1`,
        [jobId, ago],
      ),
    );

  /** A job first seen `ago` before now and A's match on it. */
  const matchOn = async (
    ago = '1 hour',
    outcome: 'qualified' | 'review' = 'qualified',
  ): Promise<{ job: SeededJob; matchId: string }> => {
    const job = await seedDetailedJob({ noFacts: true });
    await seenAgo(job.jobId, ago);
    const matchId = await seedMatchOn(a.id, profileA, job, {
      outcome,
      review:
        outcome === 'review'
          ? { rule: 'seniority', field: 'seniority' }
          : undefined,
    });
    return { job, matchId };
  };

  const enqueue = (matchId: string, trigger = 'decision') =>
    withCatalog(async (c) => {
      const { rows } = await c.query<{ id: string | null }>(
        `SELECT public.webhook_enqueue_match($1, $2) AS id`,
        [matchId, trigger],
      );
      return rows[0]?.id ?? null;
    });

  /** enqueue, expecting a new delivery; returns its id. */
  const enqueued = async (matchId: string) => {
    const id = await enqueue(matchId);
    if (!id) throw new Error(`No delivery for match ${matchId}`);
    return id;
  };

  const deliveriesOf = (jobId: string) =>
    withCatalog(async (c) => {
      const { rows } = await c.query<Delivery>(
        `SELECT * FROM public.webhook_deliveries WHERE "jobId" = $1 ORDER BY "createdAt"`,
        [jobId],
      );
      return rows;
    });

  it('creates one pending delivery for a new qualified job', async () => {
    const m = await matchOn();
    const id = await enqueued(m.matchId);
    const rows = await deliveriesOf(m.job.jobId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id,
      userId: a.id,
      webhookId: webhookA,
      kind: 'match',
      profileId: profileA,
      matchId: m.matchId,
      trigger: 'decision',
      status: 'pending',
      attempts: 0,
      payload: null,
    });
  });

  const review = (
    m: { job: SeededJob; matchId: string },
    choice: 'qualified' | 'rejected',
  ) =>
    a.client.from('match_reviews').insert({
      userId: a.id,
      profileId: profileA,
      matchId: m.matchId,
      jobId: m.job.jobId,
      choice,
      rule: 'seniority',
      field: 'seniority',
    });

  /**
   * A qualified role of a sure hiring post, first seen an hour ago, and A's match on it, which
   * fits (SEND_FIT_CHECKS). With
   * `email` the role states a contact email, so it is Email pending; with `linkKeys` its apply
   * links resolve to those job keys.
   */
  const postRoleMatch = async (
    opts: {
      email?: string | null;
      outcome?: 'qualified' | 'review';
      linkKeys?: string[];
    } = {},
  ): Promise<{ job: SeededJob; matchId: string }> => {
    const post = await seedPost({
      verdict: 'hiring',
      roles: [{ roleKey: 'role', email: opts.email ?? null }],
      sources: [postDetail({ authorKey: 'profile:olga', authorName: 'Olga' })],
    });
    const job = await seedPostRole(post, 'role', opts.linkKeys ?? []);
    // After the cutoff (the migration's moment, which may be under an hour ago).
    await seenAgo(job.jobId, '1 second');
    const outcome = opts.outcome ?? 'qualified';
    const matchId = await seedMatchOn(a.id, profileA, job, {
      outcome,
      review:
        outcome === 'review'
          ? { rule: 'seniority', field: 'seniority' }
          : undefined,
      // It fits, so an emailable role is Email pending.
      checks: SEND_FIT_CHECKS,
    });
    return { job, matchId };
  };

  describe('post roles', () => {
    it('sends a qualified role with no contact email, decided after the cutoff', async () => {
      const m = await postRoleMatch();
      const id = await enqueued(m.matchId);
      expect(await deliveriesOf(m.job.jobId)).toMatchObject([
        { id, kind: 'match', matchId: m.matchId, trigger: 'decision' },
      ]);
    });

    it('holds a role while it is Email pending', async () => {
      const m = await postRoleMatch({ email: 'jobs@acme.test' });
      await connectGmail(a.id);
      await postedAt(m.job.jobId);
      const id = await withSendingOn(async (c) => {
        const { rows } = await c.query<{ id: string | null }>(
          `SELECT public.webhook_enqueue_match($1, 'decision') AS id`,
          [m.matchId],
        );
        return rows[0].id;
      });
      expect(id).toBeNull();
      expect(await deliveriesOf(m.job.jobId)).toEqual([]);
    });

    it('sends a role with a contact email before switch-on: it is not Email pending', async () => {
      const m = await postRoleMatch({ email: 'jobs@acme.test' });
      await postedAt(m.job.jobId);
      const id = await enqueued(m.matchId);
      expect(await deliveriesOf(m.job.jobId)).toMatchObject([
        { id, kind: 'match', matchId: m.matchId, trigger: 'decision' },
      ]);
    });

    it('sends no role whose match was created before the cutoff', async () => {
      const m = await postRoleMatch();
      await withCatalog((c) =>
        c.query(
          `UPDATE public.job_matches
              SET "createdAt" = public.post_webhooks_since() - interval '1 minute'
            WHERE id = $1`,
          [m.matchId],
        ),
      );
      expect(await enqueue(m.matchId)).toBeNull();
      expect(await deliveriesOf(m.job.jobId)).toEqual([]);
    });

    it('an approved review of an Email pending role creates no delivery', async () => {
      const m = await postRoleMatch({
        email: 'jobs@acme.test',
        outcome: 'review',
      });
      await connectGmail(a.id);
      await postedAt(m.job.jobId);
      const deliveries = await withSendingOn(async (c) => {
        await actAs(c, a.id);
        await c.query(
          `INSERT INTO public.match_reviews ("userId", "profileId", "matchId", "jobId", choice, rule, field)
           VALUES ($1, $2, $3, $4, 'qualified', 'seniority', 'seniority')`,
          [a.id, profileA, m.matchId, m.job.jobId],
        );
        await c.query('RESET ROLE');
        const { rows } = await c.query(
          `SELECT id FROM public.webhook_deliveries WHERE "jobId" = $1`,
          [m.job.jobId],
        );
        return rows;
      });
      expect(deliveries).toEqual([]);
    });

    it('an approved review of a role with no email creates a review delivery', async () => {
      const m = await postRoleMatch({ outcome: 'review' });
      expect((await review(m, 'qualified')).error).toBeNull();
      expect(await deliveriesOf(m.job.jobId)).toMatchObject([
        { kind: 'match', matchId: m.matchId, trigger: 'review' },
      ]);
    });

    it('sends no role the user rescued', async () => {
      const m = await postRoleMatch();
      const { error } = await admin().from('post_rescues').insert({
        userId: a.id,
        jobId: m.job.jobId,
        origin: 'disqualified',
        snapshot: {},
      });
      expect(error).toBeNull();
      expect(await enqueue(m.matchId)).toBeNull();
      expect(await deliveriesOf(m.job.jobId)).toEqual([]);
    });

    it('sends no role whose post the user rescued from Junk', async () => {
      const m = await postRoleMatch();
      const { data, error: readError } = await admin()
        .from('normalized_jobs')
        .select('parentJobId')
        .eq('id', m.job.jobId)
        .single();
      expect(readError).toBeNull();
      const { error } = await admin()
        .from('post_rescues')
        .insert({
          userId: a.id,
          jobId: data?.parentJobId as string,
          origin: 'junk',
          snapshot: {},
        });
      expect(error).toBeNull();
      expect(await enqueue(m.matchId)).toBeNull();
      expect(await deliveriesOf(m.job.jobId)).toEqual([]);
    });

    it('sends no role first seen before the cutoff, though its match is after', async () => {
      const m = await postRoleMatch();
      await withCatalog((c) =>
        c.query(
          `UPDATE public.normalized_jobs
              SET "firstSeenAt" = public.post_webhooks_since() - interval '1 minute'
            WHERE id = $1`,
          [m.job.jobId],
        ),
      );
      expect(await enqueue(m.matchId)).toBeNull();
      expect(await deliveriesOf(m.job.jobId)).toEqual([]);
    });

    it('sends no role whose linked listing the user applied to', async () => {
      const key = `ats:greenhouse:acme:${randomUUID()}`;
      const listing = await seedKeyedListing({ jobKey: key });
      const m = await postRoleMatch({ linkKeys: [key] });
      const { error } = await admin()
        .from('job_decisions')
        .insert({ userId: a.id, jobId: listing.jobId, status: 'applied' });
      expect(error).toBeNull();
      expect(await enqueue(m.matchId)).toBeNull();
      expect(await deliveriesOf(m.job.jobId)).toEqual([]);
    });

    it('post_webhooks_since is a fixed moment, granted to nobody', async () => {
      const [first, second] = await withCatalog(async (c) => {
        const q = () =>
          c.query<{ at: Date; now: Date }>(
            'SELECT public.post_webhooks_since() AS at, now() AS now',
          );
        return [(await q()).rows[0], (await q()).rows[0]];
      });
      expect(first.at).toEqual(second.at);
      expect(first.at.getTime()).toBeLessThan(first.now.getTime());
      for (const role of ['authenticated', 'anon']) {
        const code = await withCatalog(async (c) => {
          await c.query('BEGIN');
          try {
            await c.query(`SET LOCAL ROLE ${role}`);
            await c.query('SELECT public.post_webhooks_since()');
            return null;
          } catch (error) {
            return (error as { code?: string }).code;
          } finally {
            await c.query('ROLLBACK');
          }
        });
        expect(code, role).toBe(DENIED);
      }
      const { rows } = await withCatalog((c) =>
        c.query<{ prosecdef: boolean; proconfig: string[] | null }>(
          `SELECT prosecdef, proconfig FROM pg_proc
            WHERE oid = 'public.post_webhooks_since()'::regprocedure`,
        ),
      );
      expect(rows).toEqual([
        { prosecdef: true, proconfig: ['search_path=""'] },
      ]);
    });
  });

  describe('channel switches', () => {
    /** Moves the first sighting of the job's raw items to `ago` before now. */
    const rawSeenAgo = (jobId: string, ago: string) =>
      withCatalog((c) =>
        c.query(
          `UPDATE public.raw_items r
              SET "firstSeenAt" = now() - $2::interval
             FROM public.normalized_job_sources s
            WHERE s."rawItemId" = r.id AND s."jobId" = $1`,
          [jobId, ago],
        ),
      );

    /** Profile A's board switch, then (a second write: turning it on stamps now) its on-time. */
    const board = (on: boolean, onAgo?: string) =>
      withCatalog(async (c) => {
        await c.query(
          `UPDATE public.profiles SET "boardSearch" = $2 WHERE id = $1`,
          [profileA, on],
        );
        if (onAgo)
          await c.query(
            `UPDATE public.profiles SET "boardSearchOnAt" = now() - $2::interval WHERE id = $1`,
            [profileA, onAgo],
          );
      });

    afterEach(() => board(true, '3 days'));

    it('no delivery for a match on a channel that is off', async () => {
      const m = await matchOn();
      await board(false);
      expect(await enqueue(m.matchId)).toBeNull();
      expect(await deliveriesOf(m.job.jobId)).toEqual([]);
    });

    it('no delivery for a job first seen before the switch was turned on', async () => {
      const m = await matchOn();
      await rawSeenAgo(m.job.jobId, '2 hours');
      await board(true, '1 hour');
      expect(await enqueue(m.matchId)).toBeNull();
      expect(await deliveriesOf(m.job.jobId)).toEqual([]);
    });

    it('a delivery for a job first seen after', async () => {
      const m = await matchOn();
      await rawSeenAgo(m.job.jobId, '30 minutes');
      await board(true, '1 hour');
      expect(await enqueue(m.matchId)).not.toBeNull();
    });

    it('an approved review creates no delivery while the channel is off', async () => {
      const m = await matchOn('1 hour', 'review');
      await board(false);
      expect((await review(m, 'qualified')).error).toBeNull();
      expect(await deliveriesOf(m.job.jobId)).toEqual([]);
    });
  });

  it('a second call creates nothing', async () => {
    const m = await matchOn();
    expect(await enqueue(m.matchId)).not.toBeNull();
    expect(await enqueue(m.matchId)).toBeNull();
    expect(await enqueue(m.matchId, 'review')).toBeNull();
    expect(await deliveriesOf(m.job.jobId)).toHaveLength(1);
  });

  it('skips a job first seen before the profile was published', async () => {
    await withCatalog((c) =>
      c.query(
        `UPDATE public.profiles SET "publishedAt" = now() - interval '1 hour' WHERE id = $1`,
        [profileA],
      ),
    );
    const m = await matchOn('2 hours');
    expect(await enqueue(m.matchId)).toBeNull();
    expect(await deliveriesOf(m.job.jobId)).toEqual([]);
  });

  it('skips a job first seen before enabledSince', async () => {
    const m = await matchOn('3 days');
    expect(await enqueue(m.matchId)).toBeNull();
    expect(await deliveriesOf(m.job.jobId)).toEqual([]);
  });

  it('re-enabling skips jobs seen while off', async () => {
    const m = await matchOn('1 hour');
    // Turned off, then on again after the job was first seen.
    await withCatalog((c) =>
      c.query(
        `UPDATE public.webhooks SET enabled = true, "enabledSince" = now() WHERE id = $1`,
        [webhookA],
      ),
    );
    expect(await enqueue(m.matchId)).toBeNull();
    expect(await deliveriesOf(m.job.jobId)).toEqual([]);
  });

  it('skips when the webhook is off or missing', async () => {
    const off = await matchOn();
    await withCatalog((c) =>
      c.query(
        `UPDATE public.webhooks SET enabled = false, "disabledReason" = 'user' WHERE id = $1`,
        [webhookA],
      ),
    );
    expect(await enqueue(off.matchId)).toBeNull();
    expect(await deliveriesOf(off.job.jobId)).toEqual([]);

    // B has a published profile and no webhook.
    const profileB = await seedProfile(b.id);
    await publishProfile(profileB);
    await withCatalog((c) =>
      c.query(
        `UPDATE public.profiles SET "publishedAt" = now() - interval '3 days' WHERE id = $1`,
        [profileB],
      ),
    );
    const job = await seedDetailedJob({ noFacts: true });
    await seenAgo(job.jobId, '1 hour');
    const matchB = await seedMatchOn(b.id, profileB, job);
    expect(await enqueue(matchB)).toBeNull();
    expect(await deliveriesOf(job.jobId)).toEqual([]);
  });

  /** A merged into B: A's job and its target B, each with a qualified match of A's profile. */
  const mergedPair = async () => {
    const merged = await seedDetailedJob({ status: 'merged', noFacts: true });
    const target = await withCatalog(async (c) => {
      const { rows } = await c.query<{ mergedIntoId: string }>(
        `SELECT "mergedIntoId" FROM public.normalized_jobs WHERE id = $1`,
        [merged.jobId],
      );
      const target = rows[0]?.mergedIntoId;
      if (!target) throw new Error('The merged job has no target');
      return target;
    });
    const targetJob = await addExtraction(target, detailedDocument(), 'senior');
    // The target's own sources, so the switch gate lets its match act.
    await seedJobSource(target);
    await seenAgo(merged.jobId, '1 hour');
    await seenAgo(target, '1 hour');
    return {
      a: await seedMatchOn(a.id, profileA, merged),
      b: await seedMatchOn(a.id, profileA, targetJob),
      aJob: merged.jobId,
      bJob: target,
    };
  };

  it('skips B when A was sent and A merged into B', async () => {
    const p = await mergedPair();
    expect(await enqueue(p.a)).not.toBeNull();
    expect(await enqueue(p.b)).toBeNull();
    expect(await deliveriesOf(p.bJob)).toEqual([]);
  });

  it('skips A when B was sent and A merged into B', async () => {
    const p = await mergedPair();
    expect(await enqueue(p.b)).not.toBeNull();
    expect(await enqueue(p.a)).toBeNull();
    expect(await deliveriesOf(p.aJob)).toEqual([]);
  });

  it('skips C when A was sent and A and C both merged into B', async () => {
    const p = await mergedPair();
    const sibling = await seedDetailedJob({ status: 'merged', noFacts: true });
    await withCatalog((c) =>
      c.query(
        `UPDATE public.normalized_jobs SET "mergedIntoId" = $2 WHERE id = $1`,
        [sibling.jobId, p.bJob],
      ),
    );
    await seenAgo(sibling.jobId, '1 hour');
    const matchC = await seedMatchOn(a.id, profileA, sibling);
    expect(await enqueue(p.a)).not.toBeNull();
    expect(await enqueue(matchC)).toBeNull();
    expect(await deliveriesOf(sibling.jobId)).toEqual([]);
  });

  it('skips D when A was sent, then A merged into B and B into D', async () => {
    // D first: cleanup deletes in reverse order, and B will point at D.
    const d = await seedDetailedJob({ noFacts: true });
    await seenAgo(d.jobId, '1 hour');
    const p = await mergedPair();
    expect(await enqueue(p.a)).not.toBeNull();
    await withCatalog((c) =>
      c.query(
        `UPDATE public.normalized_jobs SET status = 'merged', "mergedIntoId" = $2 WHERE id = $1`,
        [p.bJob, d.jobId],
      ),
    );
    const matchD = await seedMatchOn(a.id, profileA, d);
    expect(await enqueue(matchD)).toBeNull();
    expect(await deliveriesOf(d.jobId)).toEqual([]);
  });

  // The matcher's sweep (MatcherRepository.deleteInactive) deletes the matches of jobs that are
  // no longer active; the delivery must stay as the "already sent" record.
  it('keeps the delivery when the sweep deletes a merged job’s match', async () => {
    const p = await mergedPair();
    const sent = await enqueued(p.a);
    // The sweep's statement, kept to this profile so it touches no other suite's rows.
    await withCatalog((c) =>
      c.query(
        `DELETE FROM public.job_matches m USING public.normalized_jobs j
          WHERE j.id = m."jobId" AND j.status <> 'active' AND m."profileId" = $1`,
        [profileA],
      ),
    );
    expect(await deliveriesOf(p.aJob)).toMatchObject([
      { id: sent, matchId: null, kind: 'match', profileId: profileA },
    ]);
    expect(await enqueue(p.b)).toBeNull();
    expect(await deliveriesOf(p.bJob)).toEqual([]);
  });

  it('an approved review creates a delivery with trigger review', async () => {
    const m = await matchOn('1 hour', 'review');
    expect((await review(m, 'qualified')).error).toBeNull();
    const rows = await deliveriesOf(m.job.jobId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'match',
      matchId: m.matchId,
      trigger: 'review',
      status: 'pending',
      payload: null,
    });
  });

  it('a failing enqueue never blocks the review: it is saved and a warning logged', async () => {
    const m = await matchOn('1 hour', 'review');
    // Inside one rolled-back transaction, make webhook_enqueue_match raise, then insert the
    // approved review the way the trigger sees it.
    const result = await withCatalog(async (c) => {
      const warnings: string[] = [];
      c.on('notice', (n) => warnings.push(String(n.message)));
      await c.query('BEGIN');
      try {
        await c.query(`CREATE OR REPLACE FUNCTION public.webhook_enqueue_match(p_match_id uuid, p_trigger text)
          RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
          BEGIN RAISE EXCEPTION 'enqueue broke'; END $$`);
        await c.query(
          `INSERT INTO public.match_reviews ("userId", "profileId", "matchId", "jobId", choice, rule, field, "createdAt", "updatedAt")
           VALUES ($1, $2, $3, $4, 'qualified', 'seniority', 'seniority', now(), now())`,
          [a.id, profileA, m.matchId, m.job.jobId],
        );
        const { rows } = await c.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM public.match_reviews WHERE "matchId" = $1`,
          [m.matchId],
        );
        return { reviews: rows[0].n, warnings };
      } finally {
        await c.query('ROLLBACK');
      }
    });
    expect(result.reviews).toBe(1);
    expect(result.warnings).toEqual([
      expect.stringMatching(
        /^match_reviews_webhook: no webhook delivery for match .*enqueue broke/,
      ),
    ]);
    expect(await deliveriesOf(m.job.jobId)).toEqual([]);
    // The rollback restored the real function.
    const { rows } = await withCatalog((c) =>
      c.query<{ src: string }>(
        `SELECT prosrc AS src FROM pg_proc WHERE oid = 'public.webhook_enqueue_match(uuid, text)'::regprocedure`,
      ),
    );
    expect(rows[0].src).not.toContain('enqueue broke');
  });

  it('a rejected review creates nothing', async () => {
    const m = await matchOn('1 hour', 'review');
    expect((await review(m, 'rejected')).error).toBeNull();
    expect(await deliveriesOf(m.job.jobId)).toEqual([]);
  });

  it('an authenticated user cannot call webhook_enqueue_match', async () => {
    const m = await matchOn();
    for (const role of ['authenticated', 'anon']) {
      const code = await withCatalog(async (c) => {
        await c.query('BEGIN');
        try {
          await c.query(`SET LOCAL ROLE ${role}`);
          await c.query(`SELECT public.webhook_enqueue_match($1, 'decision')`, [
            m.matchId,
          ]);
          return null;
        } catch (error) {
          return (error as { code?: string }).code;
        } finally {
          await c.query('ROLLBACK');
        }
      });
      expect(code, role).toBe(DENIED);
    }
    const { error } = await a.client.rpc('webhook_enqueue_match', {
      p_match_id: m.matchId,
      p_trigger: 'decision',
    });
    expect(error).not.toBeNull();
    expect(await deliveriesOf(m.job.jobId)).toEqual([]);
  });

  it('runs as its owner with a pinned search_path', async () => {
    const rows = await withCatalog(async (c) => {
      const { rows } = await c.query<{
        proname: string;
        prosecdef: boolean;
        proconfig: string[] | null;
      }>(
        `SELECT proname, prosecdef, proconfig FROM pg_proc
          WHERE pronamespace = 'public'::regnamespace
            AND proname IN ('webhook_enqueue_match', 'match_reviews_webhook')
          ORDER BY proname`,
      );
      return rows;
    });
    expect(rows).toEqual([
      {
        proname: 'match_reviews_webhook',
        prosecdef: true,
        proconfig: ['search_path=public'],
      },
      {
        proname: 'webhook_enqueue_match',
        prosecdef: true,
        proconfig: ['search_path=public'],
      },
    ]);
  });

  it('owners read their webhook and deliveries; others read neither', async () => {
    const m = await matchOn();
    const id = await enqueued(m.matchId);

    const own = await a.client.from('webhooks').select('id, secret');
    expect(own.error).toBeNull();
    expect(own.data).toHaveLength(1);
    // 32 random bytes, base64url without padding.
    expect(own.data?.[0]?.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const ownDelivery = await a.client
      .from('webhook_deliveries')
      .select('id')
      .eq('id', id);
    expect(ownDelivery.data).toHaveLength(1);

    const other = await b.client
      .from('webhooks')
      .select('id')
      .eq('id', webhookA);
    expect(other.data ?? []).toEqual([]);
    const otherDelivery = await b.client
      .from('webhook_deliveries')
      .select('id')
      .eq('id', id);
    expect(otherDelivery.data ?? []).toEqual([]);
  });

  it('owners cannot write their webhook or deliveries directly', async () => {
    const m = await matchOn();
    const id = await enqueued(m.matchId);

    await a.client
      .from('webhooks')
      .update({ enabledSince: new Date(0).toISOString() })
      .eq('id', webhookA);
    await a.client
      .from('webhook_deliveries')
      .update({ status: 'delivered' })
      .eq('id', id);
    await a.client.from('webhook_deliveries').delete().eq('id', id);
    const inserted = await a.client.from('webhooks').insert({
      id: randomUUID(),
      userId: a.id,
      url: 'https://hook.example.com/other',
    });
    expect(inserted.error).not.toBeNull();

    const state = await withCatalog(async (c) => {
      const { rows } = await c.query<{ enabledSince: Date; status: string }>(
        `SELECT w."enabledSince", d.status
           FROM public.webhooks w JOIN public.webhook_deliveries d ON d."webhookId" = w.id
          WHERE d.id = $1`,
        [id],
      );
      return rows;
    });
    expect(state).toEqual([
      { enabledSince: expect.any(Date), status: 'pending' },
    ]);
    expect(state[0]?.enabledSince.getTime()).toBeGreaterThan(0);
  });

  it('refuses a bad url, disabledReason, kind, trigger or status', async () => {
    const refused = (sql: string, params: unknown[]) =>
      withCatalog(async (c) => {
        try {
          await c.query(sql, params);
          return null;
        } catch (error) {
          return (error as { code?: string }).code;
        }
      });
    const CHECK = '23514';
    expect(
      await refused(
        `UPDATE public.webhooks SET url = 'https://h.example/' || repeat('x', 2048) WHERE id = $1`,
        [webhookA],
      ),
    ).toBe(CHECK);
    expect(
      await refused(
        `UPDATE public.webhooks SET "disabledReason" = 'other' WHERE id = $1`,
        [webhookA],
      ),
    ).toBe(CHECK);
    const insert = (kind: string, trigger: string | null, status: string) =>
      refused(
        `INSERT INTO public.webhook_deliveries ("userId", "webhookId", kind, trigger, status)
         VALUES ($1, $2, $3, $4, $5)`,
        [a.id, webhookA, kind, trigger, status],
      );
    expect(await insert('other', null, 'pending')).toBe(CHECK);
    expect(await insert('test', 'other', 'pending')).toBe(CHECK);
    expect(await insert('test', null, 'other')).toBe(CHECK);
    // A match row needs its profile, job and trigger (matchId goes null when the match is deleted).
    expect(await insert('match', 'decision', 'pending')).toBe(CHECK);
    expect(await insert('test', null, 'pending')).toBeNull();
    // A delivery stays on its owner's webhook: (webhookId, userId) references webhooks.
    expect(
      await refused(
        `INSERT INTO public.webhook_deliveries ("userId", "webhookId", kind) VALUES ($1, $2, 'test')`,
        [b.id, webhookA],
      ),
    ).toBe('23503');
  });
});

/**
 * Same role, other places (spec 2026-12-16-same-role-other-places-design, "Time and recency"):
 * a folded job's webhook gates read, per profile, the first sighting of its earliest place that
 * fits that profile (the match's placeFirstSeenAt and fitSources).
 */
describe('webhook_enqueue_match on a job with places', () => {
  const ago = (hours: number) =>
    new Date(Date.now() - hours * 3600_000).toISOString();

  it('a place first seen after the webhook and board switch went on delivers to the profile it fits only', async () => {
    const user = await createTestUser();
    const canadaOnly = await seedProfile(user.id);
    const usOnly = await seedProfile(user.id);
    await publishProfile(canadaOnly);
    await publishProfile(usOnly);
    const webhook = randomUUID();
    await withCatalog(async (c) => {
      // Published 4 days ago; the board switch and the webhook on since 2 days ago.
      await c.query(
        `UPDATE public.profiles
            SET "publishedAt" = now() - interval '4 days', "boardSearchOnAt" = now() - interval '2 days'
          WHERE id = ANY ($1)`,
        [[canadaOnly, usOnly]],
      );
      await c.query(
        `INSERT INTO public.webhooks (id, "userId", url, enabled, "enabledSince")
         VALUES ($1, $2, 'https://hook.example.com/places', true, now() - interval '2 days')`,
        [webhook, user.id],
      );
    });
    // The US place first seen 3 days ago (before both), the Canada place an hour ago.
    const job = await seedDetailedJob({ noFacts: true });
    await seedJobSource(job.jobId);
    const [us, canada] = await jobSourceIds(job.jobId);
    await setRawFirstSeen(us, ago(72));
    await setRawFirstSeen(canada, ago(1));
    await withCatalog((c) =>
      c.query(
        `UPDATE public.normalized_jobs SET "firstSeenAt" = $2, "lastSeenAt" = now() WHERE id = $1`,
        [job.jobId, ago(72)],
      ),
    );

    const canadaMatch = await seedMatchOn(user.id, canadaOnly, job);
    await setPlaceTimes(canadaMatch, {
      fitSources: [canada],
      placePostedAt: ago(1),
      placeFirstSeenAt: ago(1),
    });
    const usMatch = await seedMatchOn(user.id, usOnly, job);
    await setPlaceTimes(usMatch, {
      fitSources: [us],
      placePostedAt: ago(72),
      placeFirstSeenAt: ago(72),
    });

    const enqueue = (matchId: string) =>
      withCatalog(async (c) => {
        const { rows } = await c.query<{ id: string | null }>(
          `SELECT public.webhook_enqueue_match($1, 'decision') AS id`,
          [matchId],
        );
        return rows[0]?.id ?? null;
      });
    expect(await enqueue(canadaMatch)).not.toBeNull();
    expect(await enqueue(usMatch)).toBeNull();

    // The switch gate alone: the Canada place's sighting counts only through fitSources.
    const mayAct = (profileId: string, sources: string[] | null) =>
      withCatalog(async (c) => {
        const { rows } = await c.query<{ v: boolean }>(
          `SELECT public.profile_job_may_act($1, $2, $3::uuid[]) AS v`,
          [profileId, job.jobId, sources],
        );
        return rows[0].v;
      });
    expect(await mayAct(canadaOnly, [canada])).toBe(true);
    expect(await mayAct(canadaOnly, null)).toBe(false);
    expect(await mayAct(canadaOnly, [us])).toBe(false);
  });
});
