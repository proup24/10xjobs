import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { admin } from './support/admin.js';
import {
  actAs,
  blockOn,
  seedEmailable,
  seedSend,
  SEND_FIT_CHECKS,
  withSendingOn,
  type Emailable,
} from './support/email-fixtures.js';
import {
  cleanupDetailedJobs,
  publishProfile,
  seedKeyedListing,
  seedMatchOn,
  seedProfile,
  seedPost,
  seedPostRole,
  seedWebhook,
} from './support/fixtures.js';
import { withCatalog } from './support/pg.js';
import { cleanupTestUsers } from './support/test-users.js';

// Detailed jobs reference the users' profiles, so they go before the users.
afterAll(async () => {
  await cleanupDetailedJobs();
  await cleanupTestUsers();
});

const sql = (text: string, params: unknown[] = []) =>
  withCatalog((c) => c.query(text, params));

type Send = {
  id: string;
  userId: string;
  profileId: string | null;
  jobId: string;
  postJobId: string;
  matchId: string | null;
  source: string;
  status: string;
  toAddress: string;
  toNormalized: string;
  roleTitle: string | null;
  titleKey: string | null;
  dueAt: Date;
  attempts: number;
  claimedAt: Date | null;
  reason: string | null;
  lastError: string | null;
  maybeSent: boolean;
  subject: string | null;
  body: string | null;
  attachmentFilename: string | null;
  gmailMessageId: string | null;
  gmailThreadId: string | null;
  sentAt: Date | null;
  matchReasons: unknown;
};

type Delivery = {
  id: string;
  kind: string;
  profileId: string;
  jobId: string;
  matchId: string | null;
  trigger: string;
  status: string;
  emailSendId: string | null;
};

const enqueue = async (c: pg.Client, matchId: string) =>
  (
    await c.query<{ id: string | null }>(
      `SELECT public.email_enqueue_match($1) AS id`,
      [matchId],
    )
  ).rows[0].id;

/** email_enqueue_match, expecting a new row; returns its id. */
const enqueued = async (c: pg.Client, matchId: string) => {
  const id = await enqueue(c, matchId);
  if (!id) throw new Error(`No email row for match ${matchId}`);
  return id;
};

/**
 * email_claim of a drafted row: the engine drafts an automatic row before it claims it
 * (email_claim refuses an undrafted one; email-held.db.spec.ts covers that).
 */
const claim = async (c: pg.Client, id: string, sendingOn = true) => {
  await c.query(
    `UPDATE public.email_sends SET "draftedAt" = now()
      WHERE id = $1 AND source = 'auto' AND "draftedAt" IS NULL`,
    [id],
  );
  return (
    await c.query<{ result: string; reason: string | null }>(
      `SELECT * FROM public.email_claim($1, $2)`,
      [id, sendingOn],
    )
  ).rows[0];
};

const rowOf = async (c: pg.Client, id: string) =>
  (await c.query<Send>(`SELECT * FROM public.email_sends WHERE id = $1`, [id]))
    .rows[0];

/** SEND_FIT_CHECKS with the location check failing. */
const LOCATION_FAILS = [
  { ...SEND_FIT_CHECKS[0], outcome: 'fail' },
  SEND_FIT_CHECKS[1],
];

const setChecks = (c: pg.Client, matchId: string, checks: unknown) =>
  c.query(`UPDATE public.job_matches SET checks = $2::jsonb WHERE id = $1`, [
    matchId,
    JSON.stringify(checks),
  ]);

const deliveriesOf = async (c: pg.Client, jobId: string) =>
  (
    await c.query<Delivery>(
      `SELECT * FROM public.webhook_deliveries WHERE "jobId" = $1 ORDER BY "createdAt"`,
      [jobId],
    )
  ).rows;

/** Makes a row due now (holds push dueAt a minute ahead). */
const due = (c: pg.Client, id: string) =>
  c.query(
    `UPDATE public.email_sends SET "dueAt" = now() - interval '1 second' WHERE id = $1`,
    [id],
  );

const settings = (c: pg.Client, userId: string, set: string) =>
  c
    .query(
      `INSERT INTO public.email_settings ("userId") VALUES ($1) ON CONFLICT ("userId") DO NOTHING;`,
      [userId],
    )
    .then(() =>
      c.query(`UPDATE public.email_settings SET ${set} WHERE "userId" = $1`, [
        userId,
      ]),
    );

/** An emailable role whose user has a webhook on since a day ago. */
const seedHooked = async (opts: Parameters<typeof seedEmailable>[0] = {}) => {
  const e = await seedEmailable(opts);
  const webhookId = await seedWebhook(e.user.id);
  await sql(
    `UPDATE public.webhooks SET "enabledSince" = now() - interval '1 day' WHERE id = $1`,
    [webhookId],
  );
  return e;
};

/**
 * `n` counted sends (failed and maybe sent: outside the one-live-row-per-post index) of e's
 * user, each to its own address, about a role of another post, timed `ago` before now.
 */
const seedCounted = async (e: Emailable, n: number, ago: string) => {
  const post = await seedPost({
    verdict: 'hiring',
    roles: [{ roleKey: 'other', email: 'x@other.test' }],
  });
  const role = await seedPostRole(post, 'other');
  await sql(
    `INSERT INTO public.email_sends
       ("userId", "profileId", "jobId", "postJobId", source, status, "toAddress", "toNormalized",
        "maybeSent", "claimedAt", "dueAt")
     SELECT $1, $2, $3, $4, 'auto', 'failed', 'c' || g || '-' || $6 || '@counted.test',
            'c' || g || '-' || $6 || '@counted.test', true, now() - $5::interval, now() - $5::interval
       FROM generate_series(1, $7::int) g`,
    [
      e.user.id,
      e.profileId,
      role.jobId,
      post.jobId,
      ago,
      ago.replace(/\W/g, ''),
      n,
    ],
  );
};

describe('email_enqueue_match', () => {
  it('email_enqueue_match: no row for a sibling of a post with a live row (covered)', async () => {
    const e = await seedHooked({ siblings: ['sibling'] });
    const siblingMatch = await seedMatchOn(
      e.user.id,
      e.profileId,
      e.siblings[0],
      { outcome: 'qualified' },
    );
    const r = await withSendingOn(async (c) => {
      const first = await enqueue(c, e.matchId);
      const second = await enqueue(c, siblingMatch);
      const block = await blockOn(c, e.user.id, e.siblings[0].jobId);
      const { rows } = await c.query(
        `SELECT id FROM public.email_sends WHERE "userId" = $1 AND "postJobId" = $2`,
        [e.user.id, e.post.jobId],
      );
      return { first, second, block: block.block, rows };
    });
    expect(r.first).not.toBeNull();
    expect(r.second).toBeNull();
    expect(r.block).toBe('covered');
    expect(r.rows).toEqual([{ id: r.first }]);
  });

  it('a switched-on user gets a pending row with the role facts and no webhook delivery', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      const hook = await c.query<{ id: string | null }>(
        `SELECT public.webhook_enqueue_match($1, 'decision') AS id`,
        [e.matchId],
      );
      return {
        row: await rowOf(c, id),
        hook: hook.rows[0].id,
        deliveries: await deliveriesOf(c, e.role.jobId),
        again: await enqueue(c, e.matchId),
      };
    });
    expect(r.row).toMatchObject({
      userId: e.user.id,
      profileId: e.profileId,
      jobId: e.role.jobId,
      postJobId: e.post.jobId,
      matchId: e.matchId,
      source: 'auto',
      status: 'pending',
      toAddress: e.address,
      toNormalized: e.address,
      roleTitle: 'Senior Backend Engineer',
      titleKey: 'seniorbackendengineer',
      attempts: 0,
    });
    expect(r.hook).toBeNull();
    expect(r.deliveries).toEqual([]);
    expect(r.again).toBeNull();
  });

  it('a user not switched on gets a webhook delivery and no row', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(
      async (c) => {
        const id = await enqueue(c, e.matchId);
        const hook = await c.query<{ id: string | null }>(
          `SELECT public.webhook_enqueue_match($1, 'decision') AS id`,
          [e.matchId],
        );
        const { rows } = await c.query(
          `SELECT id FROM public.email_sends WHERE "userId" = $1`,
          [e.user.id],
        );
        return { id, hook: hook.rows[0].id, rows };
      },
      { sendingOn: false, firstOnAt: null },
    );
    expect(r.id).toBeNull();
    expect(r.hook).not.toBeNull();
    expect(r.rows).toEqual([]);
  });

  it('a held role is due a minute later', async () => {
    const e = await seedHooked();
    await seedSend(e, { to: e.address, ago: '1 hour' });
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      const { rows } = await c.query<{ ahead: boolean }>(
        `SELECT "dueAt" > now() + interval '50 seconds' AS ahead FROM public.email_sends WHERE id = $1`,
        [id],
      );
      return rows[0].ahead;
    });
    expect(r).toBe(true);
  });

  it('an approved review of an emailable role creates a row and no delivery', async () => {
    const e = await seedHooked();
    await sql(
      `UPDATE public.job_matches
          SET outcome = 'review', "reviewRule" = 'seniority', "reviewField" = 'seniority'
        WHERE id = $1`,
      [e.matchId],
    );
    const r = await withSendingOn(async (c) => {
      await actAs(c, e.user.id);
      await c.query(
        `INSERT INTO public.match_reviews ("userId", "profileId", "matchId", "jobId", choice, rule, field)
         VALUES ($1, $2, $3, $4, 'qualified', 'seniority', 'seniority')`,
        [e.user.id, e.profileId, e.matchId, e.role.jobId],
      );
      await c.query('RESET ROLE');
      const { rows } = await c.query(
        `SELECT status, source FROM public.email_sends WHERE "jobId" = $1`,
        [e.role.jobId],
      );
      return { rows, deliveries: await deliveriesOf(c, e.role.jobId) };
    });
    expect(r.rows).toEqual([{ status: 'pending', source: 'auto' }]);
    expect(r.deliveries).toEqual([]);
  });
});

describe('copies on two posts', () => {
  /**
   * e's role and a copy of it on another post of e's user (same address and title, qualified,
   * fresh), each with a pending automatic row, the copy's created 1 s after e's.
   */
  const seedCopies = async () => {
    const e = await seedHooked();
    const post = await seedPost({
      verdict: 'hiring',
      roles: [
        { roleKey: 'copy', email: e.address, title: 'Senior Backend Engineer' },
      ],
    });
    const copy = await seedPostRole(post, 'copy');
    await sql(
      `UPDATE public.normalized_jobs SET "postedAt" = now() - interval '1 hour' WHERE id = $1`,
      [copy.jobId],
    );
    const copyMatch = await seedMatchOn(e.user.id, e.profileId, copy, {
      outcome: 'qualified',
      checks: SEND_FIT_CHECKS,
    });
    const first = await seedSend(e, {
      to: e.address,
      ago: '2 seconds',
      status: 'pending',
      title: 'Senior Backend Engineer',
      job: { jobId: e.role.jobId, postJobId: e.post.jobId },
    });
    const second = await seedSend(e, {
      to: e.address,
      ago: '1 second',
      status: 'pending',
      title: 'Senior Backend Engineer',
      job: { jobId: copy.jobId, postJobId: post.jobId },
    });
    await sql(`UPDATE public.email_sends SET "matchId" = $2 WHERE id = $1`, [
      second,
      copyMatch,
    ]);
    await sql(`UPDATE public.email_sends SET "matchId" = $2 WHERE id = $1`, [
      first,
      e.matchId,
    ]);
    return { e, copy, copyMatch, first, second };
  };

  const statuses = (c: pg.Client, ids: string[]) =>
    c
      .query<{
        id: string;
        status: string;
        reason: string | null;
      }>(
        `SELECT id, status, reason FROM public.email_sends WHERE id = ANY ($1::uuid[])`,
        [ids],
      )
      .then((r) => Object.fromEntries(r.rows.map((x) => [x.id, x])));

  it('two pending copies on two posts: one sends, the other is skipped covered', async () => {
    const later = await seedCopies();
    const r1 = await withSendingOn(async (c) => ({
      second: await claim(c, later.second),
      first: await claim(c, later.first),
      rows: await statuses(c, [later.first, later.second]),
    }));
    expect(r1.second).toEqual({ result: 'skipped', reason: 'covered' });
    expect(r1.first).toEqual({ result: 'sending', reason: null });
    expect(r1.rows[later.first].status).toBe('sending');
    expect(r1.rows[later.second]).toMatchObject({
      status: 'skipped',
      reason: 'covered',
    });

    // The opposite order: the earlier one is claimed first; still exactly one sending.
    const earlier = await seedCopies();
    const r2 = await withSendingOn(async (c) => {
      const first = await claim(c, earlier.first);
      const busy = await claim(c, earlier.second);
      if (busy.result !== 'busy') throw new Error(`not busy: ${busy.result}`);
      const sending = await statuses(c, [earlier.first, earlier.second]);
      await c.query(
        `SELECT public.email_record_sent($1, 's', 'b', 'f.pdf', 'm', 't', NULL)`,
        [earlier.first],
      );
      const second = await claim(c, earlier.second);
      return { first, second, rows: sending };
    });
    expect(r2.first).toEqual({ result: 'sending', reason: null });
    expect(
      Object.values(r2.rows).filter((x) => x.status === 'sending'),
    ).toHaveLength(1);
    expect(r2.second).toEqual({ result: 'skipped', reason: 'covered' });
  });

  it('an automatic row skipped covered settles one not_emailed delivery', async () => {
    const s = await seedCopies();
    const r = await withSendingOn(async (c) => ({
      claim: await claim(c, s.second),
      deliveries: await deliveriesOf(c, s.copy.jobId),
    }));
    expect(r.claim).toEqual({ result: 'skipped', reason: 'covered' });
    expect(r.deliveries).toMatchObject([
      {
        kind: 'match',
        trigger: 'not_emailed',
        emailSendId: s.second,
        matchId: s.copyMatch,
        profileId: s.e.profileId,
      },
    ]);
  });
});

describe('email_claim', () => {
  it('sending: attempts + 1 and claimedAt now; a second claim is none', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      const first = await claim(c, id);
      const row = await rowOf(c, id);
      const { rows } = await c.query<{ now: Date }>(`SELECT now() AS now`);
      return { first, row, now: rows[0].now, second: await claim(c, id) };
    });
    expect(r.first).toEqual({ result: 'sending', reason: null });
    expect(r.row).toMatchObject({ status: 'sending', attempts: 1 });
    // claimedAt is now(), rounded to the column's milliseconds.
    expect(
      Math.abs((r.row.claimedAt?.getTime() ?? 0) - r.now.getTime()),
    ).toBeLessThanOrEqual(1);
    expect(r.second).toEqual({ result: 'none', reason: null });
  });

  it('none: a row not yet due, or unknown', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(
        `UPDATE public.email_sends SET "dueAt" = now() + interval '1 minute' WHERE id = $1`,
        [id],
      );
      return {
        notDue: await claim(c, id),
        unknown: await claim(c, '00000000-0000-0000-0000-000000000000'),
        row: await rowOf(c, id),
      };
    });
    expect(r.notDue).toEqual({ result: 'none', reason: null });
    expect(r.unknown).toEqual({ result: 'none', reason: null });
    expect(r.row).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('busy: another row of the user is sending', async () => {
    const e = await seedHooked();
    await seedSend(e, {
      to: 'busy@elsewhere.test',
      ago: '10 seconds',
      status: 'sending',
    });
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      return { claim: await claim(c, id), row: await rowOf(c, id) };
    });
    expect(r.claim).toEqual({ result: 'busy', reason: null });
    expect(r.row).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('held: sending off at the engine pushes dueAt a minute ahead', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      const result = await claim(c, id, false);
      const { rows } = await c.query<{ ahead: boolean }>(
        `SELECT "dueAt" > now() + interval '50 seconds' AS ahead FROM public.email_sends WHERE id = $1`,
        [id],
      );
      return { result, ahead: rows[0].ahead, row: await rowOf(c, id) };
    });
    expect(r.result).toEqual({ result: 'held', reason: 'sending_off' });
    expect(r.ahead).toBe(true);
    expect(r.row).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('held: the daily cap reached after enqueue', async () => {
    const e = await seedHooked();
    await seedSend(e, { to: 'other@elsewhere.test', ago: '1 hour' });
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await settings(c, e.user.id, `"dailyCap" = 1`);
      const result = await claim(c, id);
      const { rows } = await c.query<{ ahead: boolean }>(
        `SELECT "dueAt" > now() + interval '50 seconds' AS ahead FROM public.email_sends WHERE id = $1`,
        [id],
      );
      return { result, ahead: rows[0].ahead, row: await rowOf(c, id) };
    });
    expect(r.result).toEqual({ result: 'held', reason: 'daily_cap' });
    expect(r.ahead).toBe(true);
    expect(r.row).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('skipped: a hand row runs the hand rules (its address is not in the post text), no delivery', async () => {
    // Relies on seedEmailable's default post text ('We are hiring'), which has no address.
    const e = await seedHooked();
    // A live rescue of the role, so the claim reaches the hand rules (not not_rescued).
    await sql(
      `INSERT INTO public.post_rescues ("userId", "jobId", origin, snapshot)
       VALUES ($1, $2, 'disqualified', '{}'::jsonb)`,
      [e.user.id, e.role.jobId],
    );
    const id = await seedSend(e, {
      to: e.address,
      ago: '1 second',
      status: 'pending',
      source: 'hand',
      job: { jobId: e.role.jobId, postJobId: e.post.jobId },
    });
    const r = await withSendingOn(async (c) => ({
      claim: await claim(c, id),
      row: await rowOf(c, id),
      deliveries: await deliveriesOf(c, e.role.jobId),
    }));
    expect(r.claim).toEqual({ result: 'skipped', reason: 'not_in_post' });
    expect(r.row).toMatchObject({
      status: 'skipped',
      reason: 'not_in_post',
      attempts: 0,
    });
    expect(r.deliveries).toEqual([]);
  });

  it('skipped: an address blocked after enqueue, with a not_emailed delivery', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(
        `INSERT INTO public.blocked_addresses ("userId", address) VALUES ($1, $2)`,
        [e.user.id, e.address],
      );
      return {
        id,
        claim: await claim(c, id),
        row: await rowOf(c, id),
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.claim).toEqual({ result: 'skipped', reason: 'blocked_address' });
    expect(r.row).toMatchObject({
      status: 'skipped',
      reason: 'blocked_address',
      attempts: 0,
    });
    expect(r.deliveries).toMatchObject([
      {
        kind: 'match',
        trigger: 'not_emailed',
        emailSendId: r.id,
        matchId: e.matchId,
        profileId: e.profileId,
        status: 'pending',
      },
    ]);
  });

  it('skipped too_old: the post turned 3 days old after enqueue', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(
        `UPDATE public.normalized_jobs SET "postedAt" = now() - interval '3 days 1 second' WHERE id = $1`,
        [e.role.jobId],
      );
      return {
        claim: await claim(c, id),
        row: await rowOf(c, id),
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.claim).toEqual({ result: 'skipped', reason: 'too_old' });
    expect(r.row).toMatchObject({ status: 'skipped', reason: 'too_old' });
    expect(r.deliveries).toMatchObject([{ trigger: 'not_emailed' }]);
  });

  it('skipped rescued: a rescue after enqueue sends nothing and no delivery', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(
        `INSERT INTO public.post_rescues ("userId", "jobId", origin, snapshot)
         VALUES ($1, $2, 'disqualified', '{}')`,
        [e.user.id, e.role.jobId],
      );
      return {
        claim: await claim(c, id),
        row: await rowOf(c, id),
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.claim).toEqual({ result: 'skipped', reason: 'rescued' });
    expect(r.row).toMatchObject({ status: 'skipped', reason: 'rescued' });
    expect(r.deliveries).toEqual([]);
  });

  it('skipped group_decided: a decision by hand after enqueue, and no delivery', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(
        `INSERT INTO public.job_decisions ("userId", "jobId", status) VALUES ($1, $2, 'applied')`,
        [e.user.id, e.role.jobId],
      );
      return {
        claim: await claim(c, id),
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.claim).toEqual({ result: 'skipped', reason: 'group_decided' });
    expect(r.deliveries).toEqual([]);
  });

  it("skipped group_decided: an application on the survivor of the listing whose folded copy's apply URL the role links", async () => {
    const e = await seedHooked();
    const survivor = await seedKeyedListing({
      jobKey: `url:https://careers.acme.example/${randomUUID()}`,
    });
    const copyKey = `url:https://careers.acme.example/${randomUUID()}`;
    const copy = await seedKeyedListing({ jobKey: copyKey });
    await sql(
      `UPDATE public.normalized_jobs SET status = 'merged', "mergedIntoId" = $2, "mergeReason" = 'fold'
        WHERE id = $1`,
      [copy.jobId, survivor.jobId],
    );
    await sql(
      `UPDATE public.normalized_jobs SET "linkKeys" = ARRAY[$2] WHERE id = $1`,
      [e.role.jobId, copyKey],
    );
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      // The user applied to the copy; the fold moved the decision to the survivor.
      await c.query(
        `INSERT INTO public.job_decisions ("userId", "jobId", status) VALUES ($1, $2, 'applied')`,
        [e.user.id, survivor.jobId],
      );
      const status = (
        await c.query<{ status: string | null }>(
          `SELECT public.group_decision_status($1, $2) AS status`,
          [e.user.id, e.role.jobId],
        )
      ).rows[0].status;
      return { status, claim: await claim(c, id) };
    });
    expect(r.status).toBe('applied');
    expect(r.claim).toEqual({ result: 'skipped', reason: 'group_decided' });
  });

  describe('no burst guard', () => {
    it('the 11th and 12th sends in 24 hours against a zero average go out', async () => {
      const e = await seedHooked();
      await seedCounted(e, 10, '1 hour');
      const other = await seedPost({
        verdict: 'hiring',
        roles: [
          {
            roleKey: 'next',
            email: 'hr@next.test',
            title: 'Data Platform Engineer',
          },
        ],
      });
      const nextRole = await seedPostRole(other, 'next');
      await sql(
        `UPDATE public.normalized_jobs SET "postedAt" = now() - interval '1 hour' WHERE id = $1`,
        [nextRole.jobId],
      );
      const nextMatch = await seedMatchOn(e.user.id, e.profileId, nextRole, {
        outcome: 'qualified',
        checks: SEND_FIT_CHECKS,
      });
      const r = await withSendingOn(async (c) => {
        const id = await enqueued(c, e.matchId);
        const eleventh = await claim(c, id);
        await c.query(
          `SELECT public.email_record_sent($1, 'Application to X', 'Hello', 'sam.pdf', 'msg-1', 'thr-1', '{}'::jsonb)`,
          [id],
        );
        const twelfth = await claim(c, await enqueued(c, nextMatch));
        const { rows } = await c.query<{ paused: boolean }>(
          `SELECT paused FROM public.email_settings WHERE "userId" = $1`,
          [e.user.id],
        );
        return { eleventh, twelfth, paused: rows[0].paused };
      });
      expect(r.eleventh).toEqual({ result: 'sending', reason: null });
      expect(r.twelfth).toEqual({ result: 'sending', reason: null });
      expect(r.paused).toBe(false);
    });

    it('at the daily cap the row is held daily_cap', async () => {
      const e = await seedHooked();
      await seedCounted(e, 12, '1 hour');
      const r = await withSendingOn(async (c) => {
        const id = await enqueued(c, e.matchId);
        await settings(c, e.user.id, `"dailyCap" = 12`);
        return claim(c, id);
      });
      expect(r).toEqual({ result: 'held', reason: 'daily_cap' });
    });
  });
});

describe('outcomes', () => {
  it('email_record_sent stores the content, decides applied/email and creates one emailed delivery', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await claim(c, id);
      await c.query(
        `SELECT public.email_record_sent($1, 'Application to X', 'Hello', 'sam.pdf', 'msg-1', 'thr-1', '{"a":1}'::jsonb)`,
        [id],
      );
      const again = (
        await c.query<{ id: string | null }>(
          `SELECT public.email_settle_webhook($1) AS id`,
          [id],
        )
      ).rows[0].id;
      const decision = (
        await c.query(
          `SELECT status, source FROM public.job_decisions WHERE "userId" = $1 AND "jobId" = $2`,
          [e.user.id, e.role.jobId],
        )
      ).rows;
      const row = await rowOf(c, id);
      const deliveries = await deliveriesOf(c, e.role.jobId);
      await actAs(c, e.user.id);
      const extras = (
        await c.query(
          `SELECT "emailPending" FROM public.post_list_extras($1::uuid[])`,
          [[e.role.jobId]],
        )
      ).rows;
      return { id, again, decision, row, deliveries, extras };
    });
    expect(r.row).toMatchObject({
      status: 'sent',
      subject: 'Application to X',
      body: 'Hello',
      attachmentFilename: 'sam.pdf',
      gmailMessageId: 'msg-1',
      gmailThreadId: 'thr-1',
      matchReasons: { a: 1 },
    });
    expect(r.row.sentAt).not.toBeNull();
    expect(r.decision).toEqual([{ status: 'applied', source: 'email' }]);
    expect(r.deliveries).toMatchObject([
      {
        trigger: 'emailed',
        emailSendId: r.id,
        matchId: e.matchId,
        profileId: e.profileId,
      },
    ]);
    expect(r.again).toBeNull();
    expect(r.extras).toEqual([{ emailPending: false }]);
  });

  it('email_record_sent keeps an earlier decision', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await claim(c, id);
      await c.query(
        `INSERT INTO public.job_decisions ("userId", "jobId", status, source) VALUES ($1, $2, 'applied', 'app')`,
        [e.user.id, e.role.jobId],
      );
      await c.query(
        `SELECT public.email_record_sent($1, 's', 'b', 'f.pdf', 'm', 't', NULL)`,
        [id],
      );
      return (
        await c.query(
          `SELECT source FROM public.job_decisions WHERE "userId" = $1 AND "jobId" = $2`,
          [e.user.id, e.role.jobId],
        )
      ).rows;
    });
    expect(r).toEqual([{ source: 'app' }]);
  });

  it('a hand row sent creates an emailed delivery', async () => {
    const e = await seedHooked();
    const id = await seedSend(e, {
      to: e.address,
      ago: '1 second',
      status: 'sending',
      source: 'hand',
      job: { jobId: e.role.jobId, postJobId: e.post.jobId },
    });
    const r = await withSendingOn(async (c) => {
      await c.query(
        `SELECT public.email_record_sent($1, 's', 'b', 'f.pdf', 'm', 't', NULL)`,
        [id],
      );
      return deliveriesOf(c, e.role.jobId);
    });
    expect(r).toMatchObject([{ trigger: 'emailed', emailSendId: id }]);
  });

  it('email_record_failure with a retry time goes back to pending, due then', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await claim(c, id);
      await c.query(
        `SELECT public.email_record_failure($1, 'gmail 503', now() + interval '5 minutes')`,
        [id],
      );
      const { rows } = await c.query<{ ok: boolean }>(
        `SELECT abs(extract(epoch FROM "dueAt" - (now() + interval '5 minutes'))) < 0.001 AS ok
           FROM public.email_sends WHERE id = $1`,
        [id],
      );
      return {
        row: await rowOf(c, id),
        dueOk: rows[0].ok,
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.row).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastError: 'gmail 503',
    });
    expect(r.dueOk).toBe(true);
    expect(r.deliveries).toEqual([]);
  });

  it('email_record_failure without a retry fails the row with a not_emailed delivery', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await claim(c, id);
      await c.query(`SELECT public.email_record_failure($1, $2, NULL)`, [
        id,
        'x'.repeat(300),
      ]);
      return {
        id,
        row: await rowOf(c, id),
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.row).toMatchObject({ status: 'failed', maybeSent: false });
    expect(r.row.lastError).toHaveLength(200);
    expect(r.deliveries).toMatchObject([
      { trigger: 'not_emailed', emailSendId: r.id },
    ]);
  });

  it('email_hold_no_gmail puts the row back, attempt not counted', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await claim(c, id);
      await c.query(`SELECT public.email_hold_no_gmail($1)`, [id]);
      const { rows } = await c.query<{ ahead: boolean }>(
        `SELECT "dueAt" > now() + interval '50 seconds' AS ahead FROM public.email_sends WHERE id = $1`,
        [id],
      );
      return { row: await rowOf(c, id), ahead: rows[0].ahead };
    });
    expect(r.row).toMatchObject({ status: 'pending', attempts: 0 });
    expect(r.ahead).toBe(true);
  });

  it('email_record_engine_retry gives the attempt back: pending in a minute, error kept, claimedAt cleared', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await claim(c, id);
      await c.query(`SELECT public.email_record_engine_retry($1, $2)`, [
        id,
        'x'.repeat(300),
      ]);
      const { rows } = await c.query<{ due: boolean }>(
        `SELECT abs(extract(epoch FROM "dueAt" - (now() + interval '1 minute'))) < 0.001 AS due
           FROM public.email_sends WHERE id = $1`,
        [id],
      );
      // A row that is not sending is left alone.
      await c.query(`SELECT public.email_record_engine_retry($1, 'again')`, [
        id,
      ]);
      return {
        row: await rowOf(c, id),
        due: rows[0].due,
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.row).toMatchObject({
      status: 'pending',
      attempts: 0,
      claimedAt: null,
      maybeSent: false,
    });
    expect(r.row.lastError).toBe('x'.repeat(200));
    expect(r.due).toBe(true);
    expect(r.deliveries).toEqual([]);
  });

  it('a settled row gets no delivery while the webhook is off', async () => {
    const e = await seedHooked();
    await sql(
      `UPDATE public.webhooks SET enabled = false WHERE "userId" = $1`,
      [e.user.id],
    );
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await claim(c, id);
      await c.query(`SELECT public.email_record_failure($1, 'x', NULL)`, [id]);
      return deliveriesOf(c, e.role.jobId);
    });
    expect(r).toEqual([]);
  });
});

describe('settled webhooks with two qualified profiles', () => {
  /** e plus a second published profile qualified for the same role. */
  const seedTwoProfiles = async () => {
    const e = await seedHooked();
    const second = await seedProfile(e.user.id, { postSearch: true });
    await publishProfile(second);
    // Published, with post search on, before the role was first seen (webhook_enqueue_match's
    // publishedAt gate and the switch gate).
    await sql(
      `UPDATE public.profiles
          SET "publishedAt" = now() - interval '1 day', "postSearchOnAt" = now() - interval '1 day'
        WHERE id = $1`,
      [second],
    );
    const secondMatch = await seedMatchOn(e.user.id, second, e.role, {
      outcome: 'qualified',
    });
    return { e, second, secondMatch };
  };

  it('a skipped row creates one not_emailed delivery per qualified profile, once', async () => {
    const { e, second, secondMatch } = await seedTwoProfiles();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(
        `INSERT INTO public.blocked_addresses ("userId", address) VALUES ($1, $2)`,
        [e.user.id, e.address],
      );
      await claim(c, id);
      const again = (
        await c.query<{ id: string | null }>(
          `SELECT public.email_settle_webhook($1) AS id`,
          [id],
        )
      ).rows[0].id;
      return { id, again, deliveries: await deliveriesOf(c, e.role.jobId) };
    });
    expect(r.again).toBeNull();
    expect(r.deliveries).toHaveLength(2);
    expect(r.deliveries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          trigger: 'not_emailed',
          emailSendId: r.id,
          profileId: e.profileId,
          matchId: e.matchId,
        }),
        expect.objectContaining({
          trigger: 'not_emailed',
          emailSendId: r.id,
          profileId: second,
          matchId: secondMatch,
        }),
      ]),
    );
  });

  it('the claim stamps the profile that fits, and its match', async () => {
    const { e, second, secondMatch } = await seedTwoProfiles();
    await sql(
      `UPDATE public.profiles SET "resumeKey" = $2, "resumeFilename" = 'sam.pdf' WHERE id = $1`,
      [second, `${e.user.id}/${second}/resume.pdf`],
    );
    const r = await withSendingOn(async (c) => {
      await setChecks(c, secondMatch, SEND_FIT_CHECKS);
      const id = await enqueued(c, e.matchId);
      const before = await rowOf(c, id);
      // The first-ranked profile stops fitting after enqueue.
      await setChecks(c, e.matchId, LOCATION_FAILS);
      const claimed = await claim(c, id);
      return { before, claimed, row: await rowOf(c, id) };
    });
    expect(r.before).toMatchObject({
      profileId: e.profileId,
      matchId: e.matchId,
    });
    expect(r.claimed).toEqual({ result: 'sending', reason: null });
    expect(r.row).toMatchObject({ profileId: second, matchId: secondMatch });
  });

  it('a sent row creates one emailed delivery, for its own profile', async () => {
    const { e } = await seedTwoProfiles();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await claim(c, id);
      await c.query(
        `SELECT public.email_record_sent($1, 's', 'b', 'f.pdf', 'm', 't', NULL)`,
        [id],
      );
      return { id, deliveries: await deliveriesOf(c, e.role.jobId) };
    });
    expect(r.deliveries).toMatchObject([
      { trigger: 'emailed', emailSendId: r.id, profileId: e.profileId },
    ]);
  });
});

describe('settled webhooks only for roles still qualified', () => {
  it('a held row whose match was rejected is skipped not_qualified by the sweep, with no delivery', async () => {
    const e = await seedHooked();
    await seedSend(e, { to: e.address, ago: '23 hours' });
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      const held = (await blockOn(c, e.user.id, e.role.jobId)).block;
      await c.query(
        `UPDATE public.job_matches SET outcome = 'rejected' WHERE id = $1`,
        [e.matchId],
      );
      await c.query(`SELECT public.email_sweep_settle()`);
      return {
        held,
        row: await rowOf(c, id),
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.held).toBe('address_today');
    expect(r.row).toMatchObject({ status: 'skipped', reason: 'not_qualified' });
    expect(r.deliveries).toEqual([]);
  });

  it.each(['not_sure', 'webhook_sent', 'email_settled'])(
    'a row skipped %s settles no delivery',
    async (reason) => {
      const e = await seedHooked();
      const r = await withSendingOn(async (c) => {
        const id = await enqueued(c, e.matchId);
        await c.query(
          `UPDATE public.email_sends SET status = 'skipped', reason = $2 WHERE id = $1`,
          [id, reason],
        );
        const settled = (
          await c.query<{ id: string | null }>(
            `SELECT public.email_settle_webhook($1) AS id`,
            [id],
          )
        ).rows[0].id;
        return { settled, deliveries: await deliveriesOf(c, e.role.jobId) };
      });
      expect(r.settled).toBeNull();
      expect(r.deliveries).toEqual([]);
    },
  );

  it('a row whose own profile was unpublished settles a delivery for the other qualified profile only', async () => {
    const e = await seedHooked();
    const second = await seedProfile(e.user.id, { postSearch: true });
    await publishProfile(second);
    await sql(
      `UPDATE public.profiles
          SET "publishedAt" = now() - interval '1 day', "postSearchOnAt" = now() - interval '1 day'
        WHERE id = $1`,
      [second],
    );
    const secondMatch = await seedMatchOn(e.user.id, second, e.role, {
      outcome: 'qualified',
    });
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      const before = (await rowOf(c, id)).profileId;
      await c.query(
        `UPDATE public.profiles SET state = 'draft' WHERE id = $1`,
        [e.profileId],
      );
      await c.query(
        `INSERT INTO public.blocked_addresses ("userId", address) VALUES ($1, $2)`,
        [e.user.id, e.address],
      );
      return {
        before,
        claim: await claim(c, id),
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.before).toBe(e.profileId);
    expect(r.claim).toEqual({ result: 'skipped', reason: 'blocked_address' });
    expect(r.deliveries).toMatchObject([
      { trigger: 'not_emailed', profileId: second, matchId: secondMatch },
    ]);
  });

  it('a qualified profile published after the role was first seen gets no delivery', async () => {
    const e = await seedHooked();
    const late = await seedProfile(e.user.id, { postSearch: true });
    await publishProfile(late);
    // Only the publishedAt gate holds it: post search counts as on since a day ago.
    await sql(
      `UPDATE public.profiles SET "postSearchOnAt" = now() - interval '1 day' WHERE id = $1`,
      [late],
    );
    await seedMatchOn(e.user.id, late, e.role, { outcome: 'qualified' });
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(
        `INSERT INTO public.blocked_addresses ("userId", address) VALUES ($1, $2)`,
        [e.user.id, e.address],
      );
      await claim(c, id);
      return deliveriesOf(c, e.role.jobId);
    });
    expect(r).toMatchObject([
      { trigger: 'not_emailed', profileId: e.profileId, matchId: e.matchId },
    ]);
  });
});

describe('channel switches', () => {
  /** A second published profile of e's user qualified for e's role, published a day ago. */
  const seedSecond = async (e: Emailable, postSearch: boolean) => {
    const second = await seedProfile(e.user.id, { postSearch });
    await publishProfile(second);
    // A second write: publishing stamps the on-time with now.
    await sql(
      `UPDATE public.profiles
          SET "publishedAt" = now() - interval '1 day',
              "postSearchOnAt" = CASE WHEN "postSearch" THEN now() - interval '1 day' END
        WHERE id = $1`,
      [second],
    );
    const match = await seedMatchOn(e.user.id, second, e.role, {
      outcome: 'qualified',
      checks: SEND_FIT_CHECKS,
    });
    return { second, match };
  };

  const postSearch = (c: pg.Client, profileId: string, on: boolean) =>
    c.query(`UPDATE public.profiles SET "postSearch" = $2 WHERE id = $1`, [
      profileId,
      on,
    ]);

  it('no email for a post role while post search is off', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      await postSearch(c, e.profileId, false);
      const id = await enqueue(c, e.matchId);
      const { rows } = await c.query(
        `SELECT id FROM public.email_sends WHERE "userId" = $1`,
        [e.user.id],
      );
      return { id, rows };
    });
    expect(r.id).toBeNull();
    expect(r.rows).toEqual([]);
  });

  it('the email uses the first profile in profileOrder with post search on', async () => {
    const e = await seedHooked();
    const { second } = await seedSecond(e, true);
    const r = await withSendingOn(async (c) => {
      await settings(
        c,
        e.user.id,
        `"profileOrder" = ARRAY['${e.profileId}', '${second}']::uuid[]`,
      );
      await postSearch(c, e.profileId, false);
      return rowOf(c, await enqueued(c, e.matchId));
    });
    expect(r.profileId).toBe(second);
  });

  it('a pending email is skipped when the switch was turned off and on again', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await postSearch(c, e.profileId, false);
      await postSearch(c, e.profileId, true);
      return {
        claim: await claim(c, id),
        row: await rowOf(c, id),
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.claim).toEqual({ result: 'skipped', reason: 'not_qualified' });
    expect(r.row).toMatchObject({ status: 'skipped', reason: 'not_qualified' });
    expect(r.deliveries).toEqual([]);
  });

  it('not_emailed settle creates no delivery for a profile with post search off', async () => {
    const e = await seedHooked();
    await seedSecond(e, false);
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(
        `INSERT INTO public.blocked_addresses ("userId", address) VALUES ($1, $2)`,
        [e.user.id, e.address],
      );
      return {
        claim: await claim(c, id),
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.claim).toEqual({ result: 'skipped', reason: 'blocked_address' });
    expect(r.deliveries).toMatchObject([
      { trigger: 'not_emailed', profileId: e.profileId, matchId: e.matchId },
    ]);
  });
});

describe('a deleted profile', () => {
  it('an automatic row whose profile was deleted keeps the row; the claim re-picks the other qualified profile', async () => {
    const e = await seedHooked();
    const second = await seedProfile(e.user.id, { postSearch: true });
    await publishProfile(second);
    await sql(
      `UPDATE public.profiles
          SET "resumeKey" = 'second.pdf', "postSearchOnAt" = now() - interval '1 day'
        WHERE id = $1`,
      [second],
    );
    const secondMatch = await seedMatchOn(e.user.id, second, e.role, {
      outcome: 'qualified',
      checks: SEND_FIT_CHECKS,
    });
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(`DELETE FROM public.profiles WHERE id = $1`, [e.profileId]);
      const orphan = await rowOf(c, id);
      return { orphan, claim: await claim(c, id), row: await rowOf(c, id) };
    });
    expect(r.orphan).toMatchObject({
      profileId: null,
      matchId: null,
      status: 'pending',
    });
    expect(r.claim).toEqual({ result: 'sending', reason: null });
    expect(r.row).toMatchObject({ profileId: second, matchId: secondMatch });
  });

  it('a settled row with no profile settles no delivery for it, and does not fail', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await claim(c, id);
      await c.query(
        `UPDATE public.email_sends SET "profileId" = NULL WHERE id = $1`,
        [id],
      );
      await c.query(
        `SELECT public.email_record_sent($1, 's', 'b', 'f.pdf', 'm', 't', NULL)`,
        [id],
      );
      return {
        row: await rowOf(c, id),
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.row.status).toBe('sent');
    expect(r.deliveries).toEqual([]);
  });
});

describe('linked roles of two posts', () => {
  /** e's role, and another post's role linked to it by an apply-link key, both qualified for e's profile. */
  const seedLinked = async () => {
    const e = await seedHooked();
    const key = `ats:greenhouse:acme:${randomUUID()}`;
    const other = await seedPost({
      verdict: 'hiring',
      roles: [{ roleKey: 'other', email: 'hr@other.test' }],
    });
    const otherRole = await seedPostRole(other, 'other', [key]);
    await sql(
      `UPDATE public.normalized_jobs SET "linkKeys" = $2, "postedAt" = now() - interval '1 hour'
        WHERE id = ANY($1::uuid[])`,
      [[e.role.jobId, otherRole.jobId], [key]],
    );
    const otherMatch = await seedMatchOn(e.user.id, e.profileId, otherRole, {
      outcome: 'qualified',
      checks: SEND_FIT_CHECKS,
    });
    return { e, otherRole, otherMatch };
  };

  /**
   * Both roles enqueued in one transaction (equal createdAt: the id breaks the tie), then the
   * row the order puts first and the other, with their jobs and matches.
   */
  const enqueueBoth = async (
    c: pg.Client,
    l: Awaited<ReturnType<typeof seedLinked>>,
  ) => {
    const a = {
      id: await enqueued(c, l.e.matchId),
      jobId: l.e.role.jobId,
      matchId: l.e.matchId,
    };
    const b = {
      id: await enqueued(c, l.otherMatch),
      jobId: l.otherRole.jobId,
      matchId: l.otherMatch,
    };
    const { rows } = await c.query<{ id: string }>(
      `SELECT id FROM public.email_sends WHERE id = ANY($1::uuid[]) ORDER BY "createdAt", id LIMIT 1`,
      [[a.id, b.id]],
    );
    return rows[0].id === a.id ? [a, b] : [b, a];
  };

  it('two roles enqueued: exactly one is sendable, the other group_pending, Email pending with no webhook delivery', async () => {
    const l = await seedLinked();
    const r = await withSendingOn(async (c) => {
      const [first, second] = await enqueueBoth(c, l);
      const hook = (
        await c.query<{ id: string | null }>(
          `SELECT public.webhook_enqueue_match($1, 'decision') AS id`,
          [second.matchId],
        )
      ).rows[0].id;
      return {
        rows: [
          (await rowOf(c, first.id)).status,
          (await rowOf(c, second.id)).status,
        ],
        first: await blockOn(c, l.e.user.id, first.jobId),
        second: await blockOn(c, l.e.user.id, second.jobId),
        hook,
        deliveries: await deliveriesOf(c, second.jobId),
      };
    });
    expect(r.rows).toEqual(['pending', 'pending']);
    expect(r.first).toEqual({ block: null, pending: true, hold: false });
    expect(r.second).toEqual({
      block: 'group_pending',
      pending: true,
      hold: true,
    });
    expect(r.hook).toBeNull();
    expect(r.deliveries).toEqual([]);
  });

  it('the first skipped, the second becomes sendable and is claimed', async () => {
    const l = await seedLinked();
    const r = await withSendingOn(async (c) => {
      const [first, second] = await enqueueBoth(c, l);
      await due(c, second.id);
      const held = await claim(c, second.id);
      // Blocks only the first's address.
      const { rows } = await c.query<{ toAddress: string }>(
        `SELECT "toAddress" FROM public.email_sends WHERE id = $1`,
        [first.id],
      );
      await c.query(
        `INSERT INTO public.blocked_addresses ("userId", address) VALUES ($1, public.normalize_email_address($2))`,
        [l.e.user.id, rows[0].toAddress],
      );
      await due(c, first.id);
      const skipped = await claim(c, first.id);
      await due(c, second.id);
      return {
        held,
        skipped,
        block: (await blockOn(c, l.e.user.id, second.jobId)).block,
        claim: await claim(c, second.id),
      };
    });
    expect(r.held).toEqual({ result: 'held', reason: 'group_pending' });
    expect(r.skipped).toEqual({ result: 'skipped', reason: 'blocked_address' });
    expect(r.block).toBeNull();
    expect(r.claim).toEqual({ result: 'sending', reason: null });
  });

  it('the first sent, the second is skipped group_decided with no delivery', async () => {
    const l = await seedLinked();
    const r = await withSendingOn(async (c) => {
      const [first, second] = await enqueueBoth(c, l);
      await due(c, first.id);
      await claim(c, first.id);
      await c.query(
        `SELECT public.email_record_sent($1, 's', 'b', 'f.pdf', 'm', 't', NULL)`,
        [first.id],
      );
      await due(c, second.id);
      return {
        claim: await claim(c, second.id),
        deliveries: await deliveriesOf(c, second.jobId),
      };
    });
    expect(r.claim).toEqual({ result: 'skipped', reason: 'group_decided' });
    expect(r.deliveries).toEqual([]);
  });
});

describe('email_record_sent and a failing settle', () => {
  it('keeps the sent record and the applied decision when the webhook bookkeeping fails', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await claim(c, id);
      // Rolled back with the test's transaction.
      await c.query(`CREATE FUNCTION public.test_refuse_delivery() RETURNS trigger
                       LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`);
      await c.query(`CREATE TRIGGER test_refuse_delivery BEFORE INSERT ON public.webhook_deliveries
                       FOR EACH ROW EXECUTE FUNCTION public.test_refuse_delivery()`);
      await c.query(
        `SELECT public.email_record_sent($1, 's', 'b', 'f.pdf', 'm', 't', NULL)`,
        [id],
      );
      const decision = (
        await c.query(
          `SELECT status, source FROM public.job_decisions WHERE "userId" = $1 AND "jobId" = $2`,
          [e.user.id, e.role.jobId],
        )
      ).rows;
      return {
        row: await rowOf(c, id),
        decision,
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.row.status).toBe('sent');
    expect(r.decision).toEqual([{ status: 'applied', source: 'email' }]);
    expect(r.deliveries).toEqual([]);
  });
});

describe('lock order', () => {
  it('a send recorded while a match batch holds the post and a webhook lock waits instead of deadlocking', async () => {
    const { e, second } = await (async () => {
      const e = await seedHooked();
      const second = await seedProfile(e.user.id);
      await publishProfile(second);
      await seedMatchOn(e.user.id, second, e.role, { outcome: 'qualified' });
      return { e, second };
    })();
    const id = await seedSend(e, {
      to: e.address,
      ago: '10 seconds',
      status: 'sending',
      job: { jobId: e.role.jobId, postJobId: e.post.jobId },
    });
    const outcome = await withCatalog((batch) =>
      withCatalog(async (sender) => {
        const senderPid = (
          await sender.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`)
        ).rows[0].pid;
        // The match batch: the role's first profile match took the post's email lock and its
        // webhook lock (email_enqueue_match, then webhook_enqueue_match).
        await batch.query('BEGIN');
        await batch.query(
          `SELECT pg_advisory_xact_lock(hashtextextended('email:' || $1 || ':' || $2, 0))`,
          [e.user.id, e.post.jobId],
        );
        await batch.query(
          `SELECT pg_advisory_xact_lock(hashtextextended('webhook:' || $1 || ':' || $2, 0))`,
          [e.profileId, e.role.jobId],
        );
        // The engine records the send meanwhile.
        await sender.query('BEGIN');
        const recorded = sender
          .query(
            `SELECT public.email_record_sent($1, 's', 'b', 'f.pdf', 'm', 't', NULL)`,
            [id],
          )
          .then(
            () => null,
            (error: { code?: string }) => error.code ?? 'error',
          );
        // Wait until the sender is blocked on a lock.
        for (let i = 0; i < 100; i += 1) {
          const { rows } = await batch.query<{ waiting: boolean }>(
            `SELECT wait_event_type = 'Lock' AS waiting FROM pg_stat_activity WHERE pid = $1`,
            [senderPid],
          );
          if (rows[0]?.waiting) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        // The batch's second profile match on the same role: its enqueue inserts for the post.
        const inserted = await batch
          .query(
            `INSERT INTO public.email_sends
               ("userId", "profileId", "jobId", "postJobId", source, "toAddress", "toNormalized")
             VALUES ($1, $2, $3, $4, 'auto', $5, $5)
             ON CONFLICT DO NOTHING`,
            [e.user.id, second, e.role.jobId, e.post.jobId, e.address],
          )
          .then(
            () => null,
            (error: { code?: string }) => error.code ?? 'error',
          );
        await batch.query('ROLLBACK');
        const sent = await recorded;
        await sender.query('ROLLBACK');
        return { inserted, sent };
      }),
    );
    // No deadlock (40P01) on either side.
    expect(outcome).toEqual({ inserted: null, sent: null });
  });
});

describe('email_recover_stuck', () => {
  it('a 6-minute-old sending row becomes failed and maybe sent with one not_emailed delivery; a second run does nothing', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await claim(c, id);
      await c.query(
        `UPDATE public.email_sends SET "claimedAt" = now() - interval '6 minutes' WHERE id = $1`,
        [id],
      );
      const first = (
        await c.query<{ n: number }>(`SELECT public.email_recover_stuck() AS n`)
      ).rows[0].n;
      const row = await rowOf(c, id);
      await c.query(`SELECT public.email_recover_stuck()`);
      return {
        id,
        first,
        row,
        after: await rowOf(c, id),
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.first).toBeGreaterThanOrEqual(1);
    expect(r.row).toMatchObject({
      status: 'failed',
      maybeSent: true,
      lastError: 'may have been sent, check Gmail',
    });
    expect(r.after).toEqual(r.row);
    expect(r.deliveries).toMatchObject([
      { trigger: 'not_emailed', emailSendId: r.id },
    ]);
  });

  it('a send recorded after recovery is sent, with the single not_emailed delivery kept', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await claim(c, id);
      await c.query(
        `UPDATE public.email_sends SET "claimedAt" = now() - interval '6 minutes' WHERE id = $1`,
        [id],
      );
      await c.query(`SELECT public.email_recover_stuck()`);
      await c.query(
        `SELECT public.email_record_sent($1, 's', 'b', 'f.pdf', 'm', 't', NULL)`,
        [id],
      );
      const decision = (
        await c.query(
          `SELECT status, source FROM public.job_decisions WHERE "userId" = $1 AND "jobId" = $2`,
          [e.user.id, e.role.jobId],
        )
      ).rows;
      return {
        id,
        row: await rowOf(c, id),
        decision,
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.row).toMatchObject({ status: 'sent', maybeSent: false });
    expect(r.decision).toEqual([{ status: 'applied', source: 'email' }]);
    expect(r.deliveries).toHaveLength(1);
    expect(r.deliveries[0]).toMatchObject({
      trigger: 'not_emailed',
      emailSendId: r.id,
    });
  });

  it('leaves a 4-minute-old sending row', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await claim(c, id);
      await c.query(
        `UPDATE public.email_sends SET "claimedAt" = now() - interval '4 minutes' WHERE id = $1`,
        [id],
      );
      await c.query(`SELECT public.email_recover_stuck()`);
      return rowOf(c, id);
    });
    expect(r.status).toBe('sending');
  });
});

describe('the sweeps', () => {
  it('email_sweep_settle: a held row whose limit clears as its post turns 3 days old is skipped too_old, with exactly one not_emailed delivery', async () => {
    const e = await seedHooked();
    await seedSend(e, { to: e.address, ago: '23 hours' });
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      const held = await blockOn(c, e.user.id, e.role.jobId);
      // The limit clears and the post turns 3 days old before the sweep.
      await c.query(
        `UPDATE public.email_sends SET "sentAt" = now() - interval '25 hours'
          WHERE "userId" = $1 AND status = 'sent'`,
        [e.user.id],
      );
      await c.query(
        `UPDATE public.normalized_jobs SET "postedAt" = now() - interval '3 days 1 second' WHERE id = $1`,
        [e.role.jobId],
      );
      await c.query(`SELECT public.email_sweep_settle()`);
      await c.query(`SELECT public.email_sweep_settle()`);
      return {
        id,
        held: held.block,
        row: await rowOf(c, id),
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.held).toBe('address_today');
    expect(r.row).toMatchObject({ status: 'skipped', reason: 'too_old' });
    expect(r.deliveries).toMatchObject([
      { trigger: 'not_emailed', emailSendId: r.id, matchId: e.matchId },
    ]);
  });

  it('email_sweep_settle: a pending row now blocked for good is skipped with the code', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(
        `INSERT INTO public.blocked_authors ("userId", "authorKey") VALUES ($1, 'profile:poster')`,
        [e.user.id],
      );
      // The block also dismisses the role, and group_decided outranks blocked_author.
      expect((await blockOn(c, e.user.id, e.role.jobId)).block).toBe(
        'group_decided',
      );
      // Drop that decision to reach the blocked_author rule.
      await c.query(`DELETE FROM public.job_decisions WHERE "userId" = $1`, [
        e.user.id,
      ]);
      await c.query(`SELECT public.email_sweep_settle()`);
      return rowOf(c, id);
    });
    expect(r).toMatchObject({ status: 'skipped', reason: 'blocked_author' });
  });

  it('email_sweep_settle: a pending row whose location stops fitting is skipped location_unconfirmed, with one not_emailed delivery', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await setChecks(c, e.matchId, LOCATION_FAILS);
      await c.query(`SELECT public.email_sweep_settle()`);
      await c.query(`SELECT public.email_sweep_settle()`);
      return {
        id,
        row: await rowOf(c, id),
        deliveries: await deliveriesOf(c, e.role.jobId),
      };
    });
    expect(r.row).toMatchObject({
      status: 'skipped',
      reason: 'location_unconfirmed',
    });
    expect(r.deliveries).toMatchObject([
      { trigger: 'not_emailed', emailSendId: r.id, matchId: e.matchId },
    ]);
  });

  it('email_sweep_settle leaves a held row of a fresh post', async () => {
    const e = await seedHooked();
    await seedSend(e, { to: e.address, ago: '1 hour' });
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(`SELECT public.email_sweep_settle()`);
      return rowOf(c, id);
    });
    expect(r.status).toBe('pending');
  });

  it('email_sweep_enqueue creates the row of a qualified fresh role with none', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const n = (
        await c.query<{ n: number }>(
          `SELECT public.email_sweep_enqueue(100000) AS n`,
        )
      ).rows[0].n;
      const { rows } = await c.query(
        `SELECT status FROM public.email_sends WHERE "jobId" = $1`,
        [e.role.jobId],
      );
      return { n, rows };
    });
    expect(r.n).toBeGreaterThanOrEqual(1);
    expect(r.rows).toEqual([{ status: 'pending' }]);
  });

  it('email_list_due returns one row per user, the oldest due; email_next_due the same', async () => {
    const e = await seedHooked();
    const f = await seedHooked();
    const older = await seedSend(e, {
      to: 'a@x.test',
      ago: '10 minutes',
      status: 'pending',
    });
    const newer = await seedSend(e, {
      to: 'b@x.test',
      ago: '5 minutes',
      status: 'pending',
    });
    const other = await seedSend(f, {
      to: 'c@x.test',
      ago: '1 minute',
      status: 'pending',
    });
    const r = await withSendingOn(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `SELECT id FROM public.email_list_due(100000) id`,
      );
      const next = (
        await c.query<{ id: string | null }>(
          `SELECT public.email_next_due($1) AS id`,
          [e.user.id],
        )
      ).rows[0].id;
      return { ids: rows.map((x) => x.id), next };
    });
    expect(r.ids).toContain(older);
    expect(r.ids).toContain(other);
    expect(r.ids).not.toContain(newer);
    expect(r.ids.indexOf(older)).toBeLessThan(r.ids.indexOf(other));
    expect(r.next).toBe(older);
  });
});

describe('grants', () => {
  const FUNCTIONS = [
    'email_enqueue_match(uuid)',
    'email_claim(uuid, boolean)',
    'email_record_sent(uuid, text, text, text, text, text, jsonb)',
    'email_record_failure(uuid, text, timestamptz)',
    'email_hold_no_gmail(uuid)',
    'email_record_engine_retry(uuid, text)',
    'email_settle_webhook(uuid)',
    'email_recover_stuck()',
    'email_sweep_enqueue(integer)',
    'email_sweep_settle()',
    'email_list_due(integer)',
    'email_next_due(uuid)',
    'email_counted_sends(uuid, timestamptz, timestamptz)',
    'email_post_lock_key(uuid, uuid)',
    'email_delay_draft(uuid, text)',
    'email_profile_fit(uuid, uuid)',
    'email_profile_for(uuid, uuid)',
    'email_covering(uuid, uuid)',
  ];

  it('every function is engine-only, runs as its owner, with an empty search_path', async () => {
    const rows = await withCatalog(async (c) => {
      const out: unknown[] = [];
      for (const f of FUNCTIONS) {
        const { rows } = await c.query(
          `SELECT p.prosecdef AS definer, p.proconfig AS config,
                  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authed,
                  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon
             FROM pg_proc p WHERE p.oid = $1::regprocedure`,
          [`public.${f}`],
        );
        out.push({ f, ...rows[0] });
      }
      return out;
    });
    for (const f of FUNCTIONS) {
      expect(rows).toContainEqual({
        f,
        definer: true,
        config: ['search_path=""'],
        authed: false,
        anon: false,
      });
    }
  });

  it('email_same_role(text, text) is engine-only, with an empty search_path', async () => {
    const { rows } = await sql(
      `SELECT p.proconfig AS config,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authed,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon
         FROM pg_proc p WHERE p.oid = 'public.email_same_role(text, text)'::regprocedure`,
    );
    expect(rows).toEqual([
      { config: ['search_path=""'], authed: false, anon: false },
    ]);
  });

  it('the send fit functions are not callable by a signed-in user', async () => {
    const e = await seedHooked();
    for (const [fn, args] of [
      ['email_send_fit', { p_checks: [], p_reviewed_rule: null }],
      ['email_profile_fit', { p_user: e.user.id, p_job: e.role.jobId }],
      ['email_profile_for', { p_user: e.user.id, p_job: e.role.jobId }],
    ] as const) {
      const { error } = await e.user.client.rpc(fn as never, args as never);
      expect(error, fn).not.toBeNull();
    }
    const { rows } = await sql(
      `SELECT p.proconfig AS config,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authed,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon
         FROM pg_proc p WHERE p.oid = 'public.email_send_fit(jsonb, text)'::regprocedure`,
    );
    expect(rows).toEqual([
      { config: ['search_path=""'], authed: false, anon: false },
    ]);
  });

  it('email_burst_trips is gone', async () => {
    const { rows } = await sql(
      `SELECT to_regprocedure('public.email_burst_trips(uuid)') AS fn`,
    );
    expect(rows[0].fn).toBeNull();
  });

  it('a signed-in user cannot claim', async () => {
    const e = await seedHooked();
    const { error } = await e.user.client.rpc('email_claim', {
      p_id: e.matchId,
      p_sending_on: true,
    });
    expect(error).not.toBeNull();
    const { error: adminError } = await admin().rpc('email_next_due', {
      p_user: e.user.id,
    });
    expect(adminError).toBeNull();
  });
});
