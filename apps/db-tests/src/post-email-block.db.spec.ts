import { randomUUID } from 'node:crypto';
import {
  DEFAULT_TEMPLATE,
  requiredPlaceholders,
  usedPlaceholders,
} from '@xjobs/email';
import { afterAll, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import {
  actAs,
  blockOn,
  connectGmail,
  postedAt,
  seedEmailable,
  seedSend,
  SEND_FIT_CHECKS,
  withSendingOn,
  type Emailable,
  type Runtime,
} from './support/email-fixtures.js';
import {
  cleanupDetailedJobs,
  postDetail,
  publishProfile,
  seedMatchOn,
  seedPost,
  seedPostRole,
  seedProfile,
  seedWebhook,
} from './support/fixtures.js';
import { withCatalog } from './support/pg.js';
import { cleanupTestUsers } from './support/test-users.js';

// Detailed jobs reference the users' profiles, so they go before the users.
afterAll(async () => {
  await cleanupDetailedJobs();
  await cleanupTestUsers();
});

const NEVER = [
  'not_sure',
  'not_qualified',
  'no_email',
  'rescued',
  'group_decided',
  'blocked_author',
  'blocked_address',
  'covered',
  'email_settled',
  'webhook_sent',
  'not_switched_on',
  'too_old',
  'old_extraction',
  'same_role',
];
const HOLD = [
  'sending_off',
  'paused',
  'no_gmail',
  'no_resume',
  'missing_name',
  'missing_linkedin',
  'address_today',
  'address_week',
  'daily_cap',
  'group_pending',
];

const sql = (text: string, params: unknown[] = []) =>
  withCatalog((c) => c.query(text, params));

/** post_email_block of e's role with sending switched on, and what pending makes of it. */
const blockOf = (e: Emailable, runtime: Partial<Runtime> = {}) =>
  withSendingOn((c) => blockOn(c, e.user.id, e.role.jobId), runtime);

/** e's role is blocked by `code`, and Email pending exactly when the code is a hold. */
const expectBlock = async (
  e: Emailable,
  code: string | null,
  runtime: Partial<Runtime> = {},
) => {
  const r = await blockOf(e, runtime);
  expect(r.block).toBe(code);
  expect(r.pending).toBe(code === null || HOLD.includes(code));
};

/** email_covering of e's role (read directly, as the engine). */
const coveringOf = (e: Emailable) =>
  sql('SELECT public.email_covering($1, $2) AS c', [
    e.user.id,
    e.role.jobId,
  ]).then((r) => r.rows[0].c as Record<string, unknown> | null);

/**
 * A role of another post of e's user's feed, by `authorName`, stating `email` (e's address by
 * default) and titled `title` (e's role's by default): a copy of e's role's ad.
 */
const seedCopyJob = async (
  e: Emailable,
  opts: { email?: string; title?: string; authorName?: string } = {},
) => {
  const post = await seedPost({
    verdict: 'hiring',
    roles: [
      {
        roleKey: 'copy',
        email: opts.email ?? e.address,
        title: opts.title ?? 'Senior Backend Engineer',
      },
    ],
    sources: [
      postDetail({
        authorKey: 'profile:copier',
        authorName: opts.authorName ?? 'Casey Copier',
      }),
    ],
  });
  const role = await seedPostRole(post, 'copy');
  return { jobId: role.jobId, postJobId: post.jobId };
};

const [FIT_LOCATION, FIT_STACK] = SEND_FIT_CHECKS;

/** SEND_FIT_CHECKS with the location and stack checks' fields overridden. */
const fitChecks = (
  o: {
    location?: Record<string, unknown>;
    stack?: Record<string, unknown>;
  } = {},
) => [
  { ...FIT_LOCATION, ...o.location },
  { ...FIT_STACK, ...o.stack },
];

/** A stack check's detail with main units covered or not, in order. */
const stackMains = (...covered: boolean[]) => ({
  detail: {
    mains: covered.map((c, i) => ({
      unit: `tech${i}`,
      covered: c,
      mainCovered: c,
    })),
    missing: covered.flatMap((c, i) => (c ? [] : [`tech${i}`])),
    missingLanguages: [],
    niceCovered: [],
    niceMissing: [],
    requiredCovered: covered.filter((c) => c).length,
  },
});

/** Rewrites a match's checks. */
const setChecks = (matchId: string, checks: unknown) =>
  sql(`UPDATE public.job_matches SET checks = $2::jsonb WHERE id = $1`, [
    matchId,
    JSON.stringify(checks),
  ]);

/** e's match goes to review on `rule`, and the user settles it as qualified. */
const reviewedQualified = async (e: Emailable, rule: string, field: string) => {
  await sql(
    `UPDATE public.job_matches SET outcome = 'review', "reviewRule" = $2, "reviewField" = $3
      WHERE id = $1`,
    [e.matchId, rule, field],
  );
  const { error } = await e.user.client.from('match_reviews').insert({
    userId: e.user.id,
    profileId: e.profileId,
    matchId: e.matchId,
    jobId: e.role.jobId,
    choice: 'qualified',
    rule,
    field,
  });
  expect(error).toBeNull();
};

/** Upserts userId's email_settings row, then applies `set` (an SQL SET list) to it. */
const settings = async (userId: string, set: string) => {
  await sql(
    `INSERT INTO public.email_settings ("userId", "createdAt", "updatedAt") VALUES ($1, now(), now())
     ON CONFLICT ("userId") DO NOTHING`,
    [userId],
  );
  await sql(`UPDATE public.email_settings SET ${set} WHERE "userId" = $1`, [
    userId,
  ]);
};

describe('post_email_block', () => {
  it('is null for a fresh, sure, qualified role of a switched-on user, and it is Email pending', async () => {
    const e = await seedEmailable();
    expect(await blockOf(e)).toEqual({
      block: null,
      pending: true,
      hold: false,
    });
  });

  it('email_block_is_hold is true for the hold codes only', async () => {
    // burst is no code any more: the burst guard is gone.
    const { rows } = await sql(
      `SELECT c, public.email_block_is_hold(c) AS hold FROM unnest($1::text[]) c`,
      [[...NEVER, ...HOLD, 'unknown', 'burst']],
    );
    expect(Object.fromEntries(rows.map((r) => [r.c, r.hold]))).toEqual({
      ...Object.fromEntries(NEVER.map((c) => [c, false])),
      ...Object.fromEntries(HOLD.map((c) => [c, true])),
      unknown: false,
      burst: false,
    });
  });

  describe('never', () => {
    it('not_sure: an unsure verdict', async () => {
      const e = await seedEmailable();
      await sql(
        `UPDATE public.job_extractions SET "verdictConfidence" = 'unsure' WHERE id = $1`,
        [e.post.extractionId],
      );
      await expectBlock(e, 'not_sure');
    });

    it('not_qualified: a rejected match', async () => {
      const e = await seedEmailable();
      await sql(
        `UPDATE public.job_matches SET outcome = 'rejected' WHERE id = $1`,
        [e.matchId],
      );
      await expectBlock(e, 'not_qualified');
    });

    it('rule 2: not_qualified when the only qualified profile has post search off', async () => {
      const e = await seedEmailable();
      await sql(
        `UPDATE public.profiles SET "postSearch" = false WHERE id = $1`,
        [e.profileId],
      );
      await expectBlock(e, 'not_qualified');
    });

    it('no_email: the role states no address', async () => {
      const e = await seedEmailable();
      await sql(
        `UPDATE public.job_extractions
            SET data = jsonb_set(data, '{roles,0,howToApply,email}', 'null'::jsonb)
          WHERE id = $1`,
        [e.post.extractionId],
      );
      await expectBlock(e, 'no_email');
    });

    it('rescued: a live rescue of the role', async () => {
      const e = await seedEmailable();
      const { error } = await admin().from('post_rescues').insert({
        userId: e.user.id,
        jobId: e.role.jobId,
        origin: 'disqualified',
        snapshot: {},
      });
      expect(error).toBeNull();
      await expectBlock(e, 'rescued');
    });

    it('group_decided: a decision on the role', async () => {
      const e = await seedEmailable();
      const { error } = await admin()
        .from('job_decisions')
        .insert({ userId: e.user.id, jobId: e.role.jobId, status: 'applied' });
      expect(error).toBeNull();
      await expectBlock(e, 'group_decided');
    });

    it('blocked_author: any author key of the post', async () => {
      const e = await seedEmailable();
      const { error } = await admin()
        .from('blocked_authors')
        .insert({ userId: e.user.id, authorKey: 'profile:poster' });
      expect(error).toBeNull();
      // The block also dismisses the role, and group_decided outranks blocked_author.
      await expectBlock(e, 'group_decided');
      // Drop that decision to reach the blocked_author rule.
      await sql(`DELETE FROM public.job_decisions WHERE "userId" = $1`, [
        e.user.id,
      ]);
      await expectBlock(e, 'blocked_author');
    });

    it('blocked_address: compared normalized', async () => {
      const e = await seedEmailable({ email: 'jobs@acme.com' });
      const { error } = await e.user.client
        .from('blocked_addresses')
        .insert({ userId: e.user.id, address: 'Jobs+x@Acme.com' });
      expect(error).toBeNull();
      await expectBlock(e, 'blocked_address');
    });

    it('covered: a sibling role of the post was sent', async () => {
      const e = await seedEmailable({ siblings: ['sibling'] });
      await seedSend(e, {
        to: 'other@elsewhere.test',
        ago: '1 hour',
        job: { jobId: e.siblings[0].jobId, postJobId: e.post.jobId },
      });
      await expectBlock(e, 'covered');
    });

    it('covered: a sibling failed send that may have gone out', async () => {
      const e = await seedEmailable({ siblings: ['sibling'] });
      await seedSend(e, {
        to: 'other@elsewhere.test',
        ago: '1 hour',
        status: 'failed',
        maybeSent: true,
        job: { jobId: e.siblings[0].jobId, postJobId: e.post.jobId },
      });
      await expectBlock(e, 'covered');
    });

    it("not covered: this role's own pending row", async () => {
      const e = await seedEmailable();
      await seedSend(e, {
        to: e.address,
        ago: '1 minute',
        status: 'pending',
        job: { jobId: e.role.jobId, postJobId: e.post.jobId },
      });
      await expectBlock(e, null);
    });

    it.each(['sent', 'failed', 'skipped'] as const)(
      "email_settled: this role's own %s row",
      async (status) => {
        const e = await seedEmailable();
        await seedSend(e, {
          to: e.address,
          ago: '1 hour',
          status,
          job: { jobId: e.role.jobId, postJobId: e.post.jobId },
        });
        await expectBlock(e, 'email_settled');
      },
    );

    describe('the linked group: another job of it has an email', () => {
      /** e's role and a role of another post, linked by one apply-link key. */
      const linked = async () => {
        const key = `ats:greenhouse:acme:${randomUUID()}`;
        const e = await seedEmailable();
        const other = await seedPost({
          verdict: 'hiring',
          roles: [{ roleKey: 'other', email: 'hr@other.test' }],
        });
        const otherRole = await seedPostRole(other, 'other', [key]);
        await sql(
          `UPDATE public.normalized_jobs SET "linkKeys" = $2 WHERE id = $1`,
          [e.role.jobId, [key]],
        );
        return {
          e,
          job: { jobId: otherRole.jobId, postJobId: other.jobId },
        };
      };

      it('group_decided: a sent row there', async () => {
        const { e, job } = await linked();
        await seedSend(e, { to: 'hr@other.test', ago: '1 hour', job });
        await expectBlock(e, 'group_decided');
      });

      it('group_decided: a maybe-sent row there', async () => {
        const { e, job } = await linked();
        await seedSend(e, {
          to: 'hr@other.test',
          ago: '1 hour',
          status: 'failed',
          maybeSent: true,
          job,
        });
        await expectBlock(e, 'group_decided');
      });

      it('group_pending: a pending row there, and this role has none', async () => {
        const { e, job } = await linked();
        await seedSend(e, {
          to: 'hr@other.test',
          ago: '1 minute',
          status: 'pending',
          job,
        });
        await expectBlock(e, 'group_pending');
      });

      it("group_pending: a sending row there, even after this role's own pending row", async () => {
        const { e, job } = await linked();
        await seedSend(e, {
          to: e.address,
          ago: '2 minutes',
          status: 'pending',
          job: { jobId: e.role.jobId, postJobId: e.post.jobId },
        });
        await seedSend(e, {
          to: 'hr@other.test',
          ago: '1 minute',
          status: 'sending',
          job,
        });
        await expectBlock(e, 'group_pending');
      });

      it("group_pending: a pending row there created before this role's own pending row; not one created after", async () => {
        const { e, job } = await linked();
        await seedSend(e, {
          to: e.address,
          ago: '1 minute',
          status: 'pending',
          job: { jobId: e.role.jobId, postJobId: e.post.jobId },
        });
        const other = await seedSend(e, {
          to: 'hr@other.test',
          ago: '2 minutes',
          status: 'pending',
          job,
        });
        await expectBlock(e, 'group_pending');
        await sql(
          `UPDATE public.email_sends SET "createdAt" = now() - interval '30 seconds' WHERE id = $1`,
          [other],
        );
        await expectBlock(e, null);
      });

      it('a never code after the group rule wins over group_pending', async () => {
        const { e, job } = await linked();
        await seedSend(e, {
          to: 'hr@other.test',
          ago: '1 minute',
          status: 'pending',
          job,
        });
        await sql(
          `INSERT INTO public.blocked_addresses ("userId", address) VALUES ($1, $2)`,
          [e.user.id, e.address],
        );
        await expectBlock(e, 'blocked_address');
      });

      it('not a skipped row there', async () => {
        const { e, job } = await linked();
        await seedSend(e, {
          to: 'hr@other.test',
          ago: '1 hour',
          status: 'skipped',
          job,
        });
        await expectBlock(e, null);
      });
    });

    it('webhook_sent: a match delivery went out for the role', async () => {
      const e = await seedEmailable();
      const webhookId = await seedWebhook(e.user.id);
      const { error } = await admin().from('webhook_deliveries').insert({
        userId: e.user.id,
        webhookId,
        kind: 'match',
        profileId: e.profileId,
        jobId: e.role.jobId,
        matchId: e.matchId,
        trigger: 'decision',
        status: 'delivered',
      });
      expect(error).toBeNull();
      await expectBlock(e, 'webhook_sent');
    });

    it('not_switched_on: the role was first seen 1 s before sendingSince', async () => {
      const e = await seedEmailable();
      await sql(
        `UPDATE public.gmail_connections g SET "sendingSince" = j."firstSeenAt" + interval '1 second'
           FROM public.normalized_jobs j WHERE g."userId" = $1 AND j.id = $2`,
        [e.user.id, e.role.jobId],
      );
      await expectBlock(e, 'not_switched_on');
    });

    it('not_switched_on: no sendingSince, no connection, or the kill switch never on', async () => {
      const e = await seedEmailable();
      await expectBlock(e, 'not_switched_on', { firstOnAt: null });
      await connectGmail(e.user.id, { sendingSince: null });
      await expectBlock(e, 'not_switched_on');
      await sql(`DELETE FROM public.gmail_connections WHERE "userId" = $1`, [
        e.user.id,
      ]);
      await expectBlock(e, 'not_switched_on');
    });

    it('too_old: posted 3 days and 1 minute ago, or no postedAt', async () => {
      const e = await seedEmailable();
      await postedAt(e.role.jobId, `now() - interval '3 days 1 minute'`);
      await expectBlock(e, 'too_old');
      await postedAt(e.role.jobId, null);
      await expectBlock(e, 'too_old');
      await postedAt(e.role.jobId, `now() - interval '2 days 23 hours'`);
      await expectBlock(e, null);
    });

    it("old_extraction: the post's extraction is not under the gate key", async () => {
      const e = await seedEmailable();
      await expectBlock(e, 'old_extraction', { gatePromptHash: 'newer' });
      await expectBlock(e, 'old_extraction', { gateSchemaVersion: 2 });
      await expectBlock(e, 'old_extraction', { gateModel: 'other' });
    });

    it('same_role: the same title sent to the same address 6 days ago, not at 8', async () => {
      const e = await seedEmailable({ email: 'jobs@acme.test' });
      // Created 9 days before the role was posted: not a copy (covered), only the same role.
      const id = await seedSend(e, {
        to: 'Jobs+li@acme.test',
        ago: '6 days',
        createdAgo: '9 days',
        title: 'Sr. Backend Eng',
      });
      await expectBlock(e, 'same_role');
      await sql(
        `UPDATE public.email_sends SET "sentAt" = now() - interval '8 days' WHERE id = $1`,
        [id],
      );
      await expectBlock(e, null);
    });

    it('same_role: titles only; kind, seniority and a shared stack unit are not enough', async () => {
      const e = await seedEmailable();
      await seedSend(e, {
        to: e.address,
        ago: '3 days',
        title: 'Platform Person',
        roleKind: 'backend_engineer',
        seniority: 'senior',
        mainStack: ['typescript', 'go'],
      });
      await expectBlock(e, null);
    });

    it('rule order: a never code wins over a hold', async () => {
      const e = await seedEmailable();
      await postedAt(e.role.jobId, null);
      await expectBlock(e, 'too_old', { sendingOn: false });
    });
  });

  describe('an approved unsure hiring role', () => {
    /** e's post is hiring but unsure, and the user approved the role's review (seniority). */
    const approvedUnsure = async (e: Emailable) => {
      await sql(
        `UPDATE public.job_extractions SET "verdictConfidence" = 'unsure' WHERE id = $1`,
        [e.post.extractionId],
      );
      await reviewedQualified(e, 'seniority', 'seniority');
    };

    it('an approved unsure hiring role is not_sure, never null', async () => {
      const e = await seedEmailable();
      await approvedUnsure(e);
      await expectBlock(e, 'not_sure');
      // Sending off, too: not_sure comes before every hold.
      await expectBlock(e, 'not_sure', { sendingOn: false });
    });

    it('a covered approved unsure role is covered, not not_sure', async () => {
      const e = await seedEmailable({ siblings: ['sibling'] });
      await approvedUnsure(e);
      await seedSend(e, {
        to: 'other@elsewhere.test',
        ago: '1 hour',
        job: { jobId: e.siblings[0].jobId, postJobId: e.post.jobId },
      });
      await expectBlock(e, 'covered');
    });

    it('an approved unsure role with a review match webhook is not_sure; a sure one is webhook_sent', async () => {
      // The approval sends the match webhook (never pending), which must not hide the unsure line.
      const delivered = async (e: Emailable) => {
        const webhookId = await seedWebhook(e.user.id);
        const { error } = await admin().from('webhook_deliveries').insert({
          userId: e.user.id,
          webhookId,
          kind: 'match',
          profileId: e.profileId,
          jobId: e.role.jobId,
          matchId: e.matchId,
          trigger: 'review',
          status: 'delivered',
        });
        expect(error).toBeNull();
      };
      const unsure = await seedEmailable();
      await approvedUnsure(unsure);
      await delivered(unsure);
      await expectBlock(unsure, 'not_sure');
      const sure = await seedEmailable();
      await reviewedQualified(sure, 'seniority', 'seniority');
      await delivered(sure);
      await expectBlock(sure, 'webhook_sent');
    });

    it('a too_old approved unsure role is too_old', async () => {
      const e = await seedEmailable();
      await approvedUnsure(e);
      await postedAt(e.role.jobId, `now() - interval '3 days 1 minute'`);
      await expectBlock(e, 'too_old');
    });

    it('a not_hiring role is still not_sure at rule 1', async () => {
      const e = await seedEmailable({ siblings: ['sibling'] });
      await sql(
        `UPDATE public.job_extractions SET verdict = 'not_hiring' WHERE id = $1`,
        [e.post.extractionId],
      );
      // A covering sibling email and a stale post explain nothing: rule 1 comes first.
      await seedSend(e, {
        to: 'other@elsewhere.test',
        ago: '1 hour',
        job: { jobId: e.siblings[0].jobId, postJobId: e.post.jobId },
      });
      await postedAt(e.role.jobId, null);
      await expectBlock(e, 'not_sure');
    });

    it('post_email_pending stays false for an approved unsure role', async () => {
      const e = await seedEmailable();
      await approvedUnsure(e);
      for (const sendingOn of [true, false]) {
        const r = await blockOf(e, { sendingOn });
        expect(r, `sendingOn ${sendingOn}`).toEqual({
          block: 'not_sure',
          pending: false,
          hold: false,
        });
      }
    });
  });

  describe('covered', () => {
    const own = (e: Emailable) => ({
      jobId: e.role.jobId,
      postJobId: e.post.jobId,
    });
    const sibling = (e: Emailable & { siblings: { jobId: string }[] }) => ({
      jobId: e.siblings[0].jobId,
      postJobId: e.post.jobId,
    });
    const setStatus = (id: string, status: string) =>
      sql(`UPDATE public.email_sends SET status = $2 WHERE id = $1`, [
        id,
        status,
      ]);

    it('sibling: a held, pending or sending sibling row covers the role', async () => {
      const e = await seedEmailable({ siblings: ['two'] });
      const id = await seedSend(e, {
        to: 'other@elsewhere.test',
        ago: '1 minute',
        status: 'held',
        title: 'Backend Engineer',
        job: sibling(e),
      });
      for (const [status, shown] of [
        ['held', 'held'],
        ['pending', 'queued'],
        ['sending', 'queued'],
      ] as const) {
        await setStatus(id, status);
        await expectBlock(e, 'covered');
        expect(await coveringOf(e), status).toMatchObject({
          id,
          jobId: e.siblings[0].jobId,
          postJobId: e.post.jobId,
          kind: 'sibling',
          status: shown,
          title: 'Backend Engineer',
          address: 'other@elsewhere.test',
        });
      }
      // A skipped, cancelled or failed (not maybe sent) row covers nothing.
      for (const status of ['skipped', 'cancelled', 'failed']) {
        await setStatus(id, status);
        expect(await coveringOf(e), status).toBeNull();
        await expectBlock(e, null);
      }
    });

    it('copy: a sent email to the same address and title on another post', async () => {
      const e = await seedEmailable();
      const job = await seedCopyJob(e, { authorName: 'Casey Copier' });
      const id = await seedSend(e, {
        to: 'Jobs+li@Acme.test',
        ago: '2 days',
        title: 'Sr. Backend Eng',
        job,
      });
      await expectBlock(e, 'covered');
      expect(await coveringOf(e)).toEqual({
        id,
        jobId: job.jobId,
        postJobId: job.postJobId,
        kind: 'copy',
        status: 'sent',
        at: expect.any(String),
        title: 'Sr. Backend Eng',
        address: 'Jobs+li@Acme.test',
        authorName: 'Casey Copier',
      });
    });

    it('copy window: 6 days apart covered, 8 days apart not, whatever now is', async () => {
      const e = await seedEmailable();
      await postedAt(e.role.jobId, `now() - interval '10 days'`);
      const id = await seedSend(e, {
        to: e.address,
        ago: '4 days',
        job: await seedCopyJob(e),
        title: 'Senior Backend Engineer',
      });
      // Sent 6 days after the role was posted, 10 days ago: still covered, not too_old.
      await expectBlock(e, 'covered');
      const created = (expression: string) =>
        sql(
          `UPDATE public.email_sends SET "createdAt" = ${expression}, "sentAt" = ${expression}
            WHERE id = $1`,
          [id],
        );
      // 8 days before the role was posted.
      await created(`now() - interval '18 days'`);
      expect(await coveringOf(e)).toBeNull();
      await expectBlock(e, 'too_old');
      // 8 days after it.
      await created(`now() - interval '2 days'`);
      expect(await coveringOf(e)).toBeNull();
      await expectBlock(e, 'too_old');
      // 6 days before it.
      await created(`now() - interval '16 days'`);
      await expectBlock(e, 'covered');
    });

    it('another title to the same address is not a copy', async () => {
      const e = await seedEmailable();
      await seedSend(e, {
        to: e.address,
        ago: '2 days',
        job: await seedCopyJob(e, { title: 'Frontend Developer' }),
        title: 'Frontend Developer',
      });
      expect(await coveringOf(e)).toBeNull();
      await expectBlock(e, null);
    });

    it("a row created after the role's own pending row does not cover it", async () => {
      const e = await seedEmailable({ siblings: ['two'] });
      await seedSend(e, {
        to: e.address,
        ago: '2 minutes',
        status: 'pending',
        title: 'Senior Backend Engineer',
        job: own(e),
      });
      const sib = await seedSend(e, {
        to: 'other@elsewhere.test',
        ago: '1 minute',
        job: sibling(e),
      });
      await seedSend(e, {
        to: e.address,
        ago: '1 minute',
        status: 'pending',
        title: 'Senior Backend Engineer',
        job: await seedCopyJob(e),
      });
      expect(await coveringOf(e)).toBeNull();
      await expectBlock(e, null);
      await sql(
        `UPDATE public.email_sends SET "createdAt" = now() - interval '3 minutes' WHERE id = $1`,
        [sib],
      );
      await expectBlock(e, 'covered');
    });

    it("the role's own sent row: email_settled, not covered", async () => {
      const e = await seedEmailable({ siblings: ['two'] });
      await seedSend(e, {
        to: 'other@elsewhere.test',
        ago: '2 hours',
        job: sibling(e),
      });
      await seedSend(e, {
        to: e.address,
        ago: '1 hour',
        title: 'Senior Backend Engineer',
        job: own(e),
      });
      expect(await coveringOf(e)).toBeNull();
      await expectBlock(e, 'email_settled');
    });

    it('shows the newest sent row before a newer queued one', async () => {
      const e = await seedEmailable({ siblings: ['two'] });
      const olderCopy = await seedSend(e, {
        to: e.address,
        ago: '3 hours',
        title: 'Senior Backend Engineer',
        job: await seedCopyJob(e),
      });
      const sentSibling = await seedSend(e, {
        to: 'other@elsewhere.test',
        ago: '2 hours',
        job: sibling(e),
      });
      const queuedCopy = await seedSend(e, {
        to: e.address,
        ago: '1 minute',
        status: 'pending',
        title: 'Senior Backend Engineer',
        job: await seedCopyJob(e),
      });
      expect(await coveringOf(e)).toMatchObject({
        id: sentSibling,
        kind: 'sibling',
        status: 'sent',
      });
      await setStatus(sentSibling, 'skipped');
      expect(await coveringOf(e)).toMatchObject({
        id: olderCopy,
        kind: 'copy',
        status: 'sent',
      });
      await setStatus(olderCopy, 'skipped');
      expect(await coveringOf(e)).toMatchObject({
        id: queuedCopy,
        kind: 'copy',
        status: 'queued',
      });
    });

    it('covered is not a hold, and wins over not_switched_on, too_old and the fit codes', async () => {
      const e = await seedEmailable({ siblings: ['two'] });
      await seedSend(e, {
        to: 'other@elsewhere.test',
        ago: '1 hour',
        job: sibling(e),
      });
      // expectBlock checks Email pending is false: covered is never a hold.
      await expectBlock(e, 'covered');
      expect((await blockOf(e)).hold).toBe(false);
      await expectBlock(e, 'covered', { firstOnAt: null });
      await setChecks(e.matchId, fitChecks({ location: { outcome: 'fail' } }));
      await expectBlock(e, 'covered');
      await postedAt(e.role.jobId, null);
      await expectBlock(e, 'covered');
    });
  });

  describe('send fit', () => {
    it('the seeded role fits: null', async () => {
      const e = await seedEmailable();
      await expectBlock(e, null);
    });

    it('location_unconfirmed: the location check is unknown or fails', async () => {
      const e = await seedEmailable();
      await setChecks(
        e.matchId,
        fitChecks({ location: { outcome: 'unknown' } }),
      );
      await expectBlock(e, 'location_unconfirmed');
      await setChecks(e.matchId, fitChecks({ location: { outcome: 'fail' } }));
      await expectBlock(e, 'location_unconfirmed');
    });

    it('location_unconfirmed: tested before the stack, and with no checks', async () => {
      const e = await seedEmailable();
      await setChecks(
        e.matchId,
        fitChecks({
          location: { outcome: 'fail' },
          stack: { outcome: 'fail' },
        }),
      );
      await expectBlock(e, 'location_unconfirmed');
      await setChecks(e.matchId, {});
      await expectBlock(e, 'location_unconfirmed');
    });

    it('lead_stack_uncovered: the stack check fails, or passes with no mains (decided before mains)', async () => {
      const e = await seedEmailable();
      await setChecks(e.matchId, fitChecks({ stack: { outcome: 'fail' } }));
      await expectBlock(e, 'lead_stack_uncovered');
      // JSON drops the undefined detail: no mains key at all.
      await setChecks(e.matchId, fitChecks({ stack: { detail: undefined } }));
      await expectBlock(e, 'lead_stack_uncovered');
    });

    it('lead_stack_uncovered: every main unit and some required unit must be covered', async () => {
      const e = await seedEmailable();
      await setChecks(
        e.matchId,
        fitChecks({ stack: stackMains(true, false, true) }),
      );
      await expectBlock(e, 'lead_stack_uncovered');
      await setChecks(e.matchId, fitChecks({ stack: stackMains(true, true) }));
      await expectBlock(e, null);
      // No main requirement: the pass is enough once a must unit is covered.
      const noMain = stackMains();
      await setChecks(e.matchId, fitChecks({ stack: noMain }));
      await expectBlock(e, 'lead_stack_uncovered');
      await setChecks(
        e.matchId,
        fitChecks({
          stack: { detail: { ...noMain.detail, requiredCovered: 1 } },
        }),
      );
      await expectBlock(e, null);
    });

    it('a review settled as qualified waives its own rule only', async () => {
      const e = await seedEmailable();
      await reviewedQualified(e, 'location', 'openings');
      await setChecks(e.matchId, fitChecks({ location: { outcome: 'fail' } }));
      await expectBlock(e, null);
      await setChecks(
        e.matchId,
        fitChecks({
          location: { outcome: 'fail' },
          stack: stackMains(false, true),
        }),
      );
      await expectBlock(e, 'lead_stack_uncovered');
    });

    it('a stack review settled as qualified waives the whole stack test', async () => {
      const e = await seedEmailable();
      await reviewedQualified(e, 'stack', 'techStack');
      await setChecks(
        e.matchId,
        fitChecks({ stack: { outcome: 'unknown', detail: {} } }),
      );
      await expectBlock(e, null);
    });

    it('a review on another rule settled as qualified waives neither fit rule', async () => {
      const e = await seedEmailable();
      await reviewedQualified(e, 'seniority', 'seniority');
      await setChecks(e.matchId, fitChecks({ location: { outcome: 'fail' } }));
      await expectBlock(e, 'location_unconfirmed');
    });

    it('order: after the decision and email_settled, before too_old', async () => {
      const decided = await seedEmailable();
      await setChecks(
        decided.matchId,
        fitChecks({ location: { outcome: 'fail' } }),
      );
      const { error } = await admin().from('job_decisions').insert({
        userId: decided.user.id,
        jobId: decided.role.jobId,
        status: 'applied',
      });
      expect(error).toBeNull();
      await expectBlock(decided, 'group_decided');

      const settled = await seedEmailable();
      await setChecks(
        settled.matchId,
        fitChecks({ location: { outcome: 'fail' } }),
      );
      await seedSend(settled, {
        to: settled.address,
        ago: '1 hour',
        status: 'skipped',
        job: { jobId: settled.role.jobId, postJobId: settled.post.jobId },
      });
      await expectBlock(settled, 'email_settled');

      const old = await seedEmailable();
      await setChecks(
        old.matchId,
        fitChecks({ location: { outcome: 'fail' } }),
      );
      await postedAt(old.role.jobId, `now() - interval '4 days'`);
      await expectBlock(old, 'location_unconfirmed');
    });

    it('the fit codes are never holds', async () => {
      const { rows } = await sql(
        `SELECT c, public.email_block_is_hold(c) AS hold FROM unnest($1::text[]) c`,
        [['location_unconfirmed', 'lead_stack_uncovered']],
      );
      expect(rows).toEqual([
        { c: 'location_unconfirmed', hold: false },
        { c: 'lead_stack_uncovered', hold: false },
      ]);
    });
  });

  describe('hold', () => {
    it('sending_off: the kill switch is off (after first on)', async () => {
      const e = await seedEmailable();
      // The gate fields are not checked while sending is off.
      await expectBlock(e, 'sending_off', {
        sendingOn: false,
        gatePromptHash: 'newer',
      });
    });

    it('paused: the user paused sending', async () => {
      const e = await seedEmailable();
      await settings(e.user.id, 'paused = true');
      await expectBlock(e, 'paused');
    });

    it('a paused user is paused, never burst', async () => {
      const e = await seedEmailable();
      await settings(e.user.id, 'paused = true');
      const { rows } = await sql(
        `SELECT "pausedReason" FROM public.email_settings WHERE "userId" = $1`,
        [e.user.id],
      );
      expect(rows).toEqual([{ pausedReason: 'user' }]);
      await expectBlock(e, 'paused');
    });

    it('no_gmail: the connection expired or was revoked', async () => {
      const e = await seedEmailable();
      await connectGmail(e.user.id, { expiresAt: 'now()' });
      await expectBlock(e, 'no_gmail');
      await connectGmail(e.user.id, { status: 'revoked' });
      await expectBlock(e, 'no_gmail');
    });

    it('no_resume: the profile has no resume', async () => {
      const e = await seedEmailable();
      await sql(
        `UPDATE public.profiles SET "resumeKey" = NULL, "resumeFilename" = NULL WHERE id = $1`,
        [e.profileId],
      );
      await expectBlock(e, 'no_resume');
    });

    it('missing_name: a blank name with the default template', async () => {
      const e = await seedEmailable();
      await sql(`UPDATE public.users SET name = '  ' WHERE id = $1`, [
        e.user.id,
      ]);
      await expectBlock(e, 'missing_name');
    });

    it('missing_linkedin: no LinkedIn contact with the default template', async () => {
      const e = await seedEmailable();
      await sql(
        `DELETE FROM public.contacts WHERE "userId" = $1 AND kind = 'linkedin'`,
        [e.user.id],
      );
      await expectBlock(e, 'missing_linkedin');
    });

    it('templates: the profile override wins over the user template, which wins over the default', async () => {
      const e = await seedEmailable();
      await sql(`UPDATE public.users SET name = NULL WHERE id = $1`, [
        e.user.id,
      ]);
      // The user's template uses neither placeholder: nothing missing.
      const { error } = await e.user.client.from('email_templates').insert({
        userId: e.user.id,
        profileId: null,
        subject: 'Hello',
        body: 'Resume attached.',
      });
      expect(error).toBeNull();
      await expectBlock(e, null);
      // The profile's override uses {name}.
      const override = await e.user.client.from('email_templates').insert({
        userId: e.user.id,
        profileId: e.profileId,
        subject: 'Hello',
        body: 'Best, {name}',
      });
      expect(override.error).toBeNull();
      await expectBlock(e, 'missing_name');
    });

    it('the default template placeholders match DEFAULT_TEMPLATE', async () => {
      const { rows } = await sql(
        'SELECT public.email_default_placeholders() AS p',
      );
      expect(rows[0].p).toEqual(usedPlaceholders(DEFAULT_TEMPLATE));
    });

    it('the default template text matches DEFAULT_TEMPLATE', async () => {
      const { rows } = await sql(
        'SELECT public.email_default_template_text() AS t',
      );
      expect(rows[0].t).toBe(
        `${DEFAULT_TEMPLATE.subject}\n${DEFAULT_TEMPLATE.body}`,
      );
    });

    it('email_template_placeholders matches requiredPlaceholders and usedPlaceholders', async () => {
      const t = {
        subject: 'Hi {name}[[ at {company}]]',
        body: '{role} [[{fit}]] {linkedin}',
      };
      const text = `${t.subject}\n${t.body}`;
      const { rows } = await sql(
        'SELECT public.email_template_placeholders($1, true) AS r, public.email_template_placeholders($1, false) AS u',
        [text],
      );
      expect(rows[0].r).toEqual(requiredPlaceholders(t));
      expect(rows[0].u).toEqual(usedPlaceholders(t));
    });

    it('missing_name ignores {name} inside an optional part', async () => {
      const e = await seedEmailable();
      await sql(`UPDATE public.users SET name = NULL WHERE id = $1`, [
        e.user.id,
      ]);
      const { error } = await e.user.client.from('email_templates').insert({
        userId: e.user.id,
        profileId: null,
        subject: 'Hello',
        body: 'Resume attached.[[ Best, {name}]]',
      });
      expect(error).toBeNull();
      await expectBlock(e, null);
    });

    it('missing_name reads only the en template', async () => {
      const e = await seedEmailable();
      await sql(`UPDATE public.users SET name = NULL WHERE id = $1`, [
        e.user.id,
      ]);
      const rows = [
        { language: 'en', body: 'Resume attached.' },
        { language: 'fr', body: 'Cordialement, {name}' },
      ];
      for (const r of rows) {
        const { error } = await e.user.client.from('email_templates').insert({
          userId: e.user.id,
          profileId: null,
          subject: 'Hello',
          ...r,
        });
        expect(error).toBeNull();
      }
      await expectBlock(e, null);
    });

    it('address_today: a send to the address 23 h ago, about another role', async () => {
      const e = await seedEmailable();
      await seedSend(e, { to: e.address, ago: '23 hours' });
      await expectBlock(e, 'address_today');
    });

    it('address_today: a failed send counts only when it may have gone out', async () => {
      const e = await seedEmailable();
      const id = await seedSend(e, {
        to: e.address,
        ago: '1 hour',
        status: 'failed',
      });
      await expectBlock(e, null);
      await sql(
        `UPDATE public.email_sends SET "maybeSent" = true WHERE id = $1`,
        [id],
      );
      await expectBlock(e, 'address_today');
    });

    it('address_today: hand sends count too; a send 25 h ago does not', async () => {
      const e = await seedEmailable();
      const id = await seedSend(e, {
        to: e.address,
        ago: '25 hours',
        source: 'hand',
      });
      await expectBlock(e, null);
      await sql(
        `UPDATE public.email_sends SET "sentAt" = now() - interval '2 hours' WHERE id = $1`,
        [id],
      );
      await expectBlock(e, 'address_today');
    });

    it('address_week: 5 sends to the address within 7 days, none in 24 h', async () => {
      const e = await seedEmailable();
      for (const days of [2, 3, 4, 5]) {
        await seedSend(e, {
          to: e.address,
          ago: `${days} days`,
          title: `Role ${days}`,
        });
      }
      await expectBlock(e, null);
      await seedSend(e, { to: e.address, ago: '6 days', title: 'Role 6' });
      await expectBlock(e, 'address_week');
    });

    it('daily_cap: cap 2, two sends in 24 h to other addresses', async () => {
      const e = await seedEmailable();
      await settings(e.user.id, `"dailyCap" = 2`);
      await seedSend(e, { to: 'one@elsewhere.test', ago: '2 hours' });
      await expectBlock(e, null);
      await seedSend(e, { to: 'two@elsewhere.test', ago: '1 hour' });
      await expectBlock(e, 'daily_cap');
    });

    it('cancelled and skipped rows count toward nothing', async () => {
      const e = await seedEmailable();
      await seedSend(e, { to: e.address, ago: '1 hour', status: 'skipped' });
      await expectBlock(e, null);
    });

    it("a confirmed row newer than the role's own pending row counts toward neither address_today nor same_role", async () => {
      const e = await seedEmailable();
      await seedSend(e, {
        to: e.address,
        ago: '2 minutes',
        status: 'pending',
        title: 'Senior Backend Engineer',
        job: { jobId: e.role.jobId, postJobId: e.post.jobId },
      });
      const other = await seedSend(e, {
        to: e.address,
        ago: '1 minute',
        source: 'hand',
        confirmed: ['covered'],
      });
      await expectBlock(e, null);
      await sql(
        `UPDATE public.email_sends SET confirmed = '{}' WHERE id = $1`,
        [other],
      );
      await expectBlock(e, 'address_today');
      await sql(`DELETE FROM public.email_sends WHERE id = $1`, [other]);
      // The same title: created after the role's own row, so no copy (covered) either.
      const copy = await seedSend(e, {
        to: e.address,
        ago: '1 minute',
        source: 'hand',
        title: 'Senior Backend Engineer',
        job: await seedCopyJob(e),
        confirmed: ['covered'],
      });
      await expectBlock(e, null);
      await sql(
        `UPDATE public.email_sends SET confirmed = '{}' WHERE id = $1`,
        [copy],
      );
      await expectBlock(e, 'same_role');
    });

    it("a confirmation excuses only its own warning: a newer hand row confirming another one still limits the role's own row", async () => {
      const e = await seedEmailable();
      // The role's own automatic row (answered after a hold: pending again), older than the hand row.
      await seedSend(e, {
        to: e.address,
        ago: '2 minutes',
        status: 'pending',
        title: 'Senior Backend Engineer',
        job: { jobId: e.role.jobId, postJobId: e.post.jobId },
      });
      const other = await seedSend(e, {
        to: e.address,
        ago: '1 minute',
        source: 'hand',
        confirmed: ['same_role'],
      });
      await expectBlock(e, 'address_today');
      for (const code of ['address_today', 'address_week', 'covered']) {
        await sql(
          `UPDATE public.email_sends SET confirmed = $2 WHERE id = $1`,
          [other, [code]],
        );
        await expectBlock(e, null);
      }
      await sql(`DELETE FROM public.email_sends WHERE id = $1`, [other]);
      // The same title, confirming address_today only: same_role still counts it.
      const copy = await seedSend(e, {
        to: e.address,
        ago: '1 minute',
        source: 'hand',
        title: 'Senior Backend Engineer',
        job: await seedCopyJob(e),
        confirmed: ['address_today'],
      });
      await expectBlock(e, 'same_role');
      await sql(`UPDATE public.email_sends SET confirmed = $2 WHERE id = $1`, [
        copy,
        ['same_role'],
      ]);
      // same_role excused; address_today is not (it confirmed same_role only).
      await expectBlock(e, 'address_today');
    });
  });

  describe('a deleted profile', () => {
    /** A second profile of e's user, which the send rows name, then deletes it. */
    const sendFromDeleted = async (
      e: Emailable,
      opts: Omit<Parameters<typeof seedSend>[1], 'to'>,
    ) => {
      const gone = await seedProfile(e.user.id);
      const id = await seedSend(
        { user: e.user, profileId: gone },
        { to: e.address, ...opts },
      );
      await sql(`DELETE FROM public.profiles WHERE id = $1`, [gone]);
      const { rows } = await sql(
        `SELECT "profileId", status FROM public.email_sends WHERE id = $1`,
        [id],
      );
      return rows;
    };

    it('keeps its sent row, profileId null, and it still counts toward address_today', async () => {
      const e = await seedEmailable();
      expect(await sendFromDeleted(e, { ago: '1 hour' })).toEqual([
        { profileId: null, status: 'sent' },
      ]);
      await expectBlock(e, 'address_today');
    });

    it('keeps its sent row, and it still counts toward same_role', async () => {
      const e = await seedEmailable();
      expect(
        await sendFromDeleted(e, {
          ago: '2 days',
          // Created 9 days before the role was posted: not a copy (covered).
          createdAgo: '9 days',
          title: 'Senior Backend Engineer',
        }),
      ).toEqual([{ profileId: null, status: 'sent' }]);
      await expectBlock(e, 'same_role');
    });
  });

  describe('email_profile_for', () => {
    const profileFor = (e: Emailable) =>
      sql('SELECT public.email_profile_for($1, $2) AS id', [
        e.user.id,
        e.role.jobId,
      ]).then((r) => r.rows[0].id as string | null);

    it('the first qualifying profile in profileOrder, else the oldest; no_resume reads it', async () => {
      const e = await seedEmailable();
      const second = await seedProfile(e.user.id, { postSearch: true });
      await publishProfile(second);
      // Post search on since before the role was first seen (publish stamped now).
      await sql(
        `UPDATE public.profiles
            SET "createdAt" = now() + interval '1 minute', "postSearchOnAt" = now() - interval '1 day'
          WHERE id = $1`,
        [second],
      );
      await seedMatchOn(e.user.id, second, e.role, {
        outcome: 'qualified',
        checks: SEND_FIT_CHECKS,
      });
      expect(await profileFor(e)).toBe(e.profileId);
      await settings(
        e.user.id,
        `"profileOrder" = ARRAY['${randomUUID()}', '${second}', '${e.profileId}']::uuid[]`,
      );
      expect(await profileFor(e)).toBe(second);
      // The first-ranked profile has no resume: held, with no fallback.
      await expectBlock(e, 'no_resume');
    });

    it('prefers a qualified profile that fits; with none, the first-ranked one and its code', async () => {
      const e = await seedEmailable();
      const second = await seedProfile(e.user.id, { postSearch: true });
      await publishProfile(second);
      // Ranked after e's profile, with a resume, post search on before the role was first seen.
      await sql(
        `UPDATE public.profiles
            SET "createdAt" = now() + interval '1 minute', "postSearchOnAt" = now() - interval '1 day',
                "resumeKey" = $2, "resumeFilename" = 'sam.pdf'
          WHERE id = $1`,
        [second, `${e.user.id}/${second}/resume.pdf`],
      );
      const secondMatch = await seedMatchOn(e.user.id, second, e.role, {
        outcome: 'qualified',
        checks: SEND_FIT_CHECKS,
      });
      await setChecks(e.matchId, fitChecks({ location: { outcome: 'fail' } }));
      expect(await profileFor(e)).toBe(second);
      await expectBlock(e, null);
      await setChecks(secondMatch, fitChecks({ stack: { outcome: 'fail' } }));
      expect(await profileFor(e)).toBe(e.profileId);
      await expectBlock(e, 'location_unconfirmed');
    });

    it('is null when no published profile qualifies', async () => {
      const e = await seedEmailable();
      await sql(
        `UPDATE public.job_matches SET outcome = 'review', "reviewRule" = 'seniority', "reviewField" = 'seniority' WHERE id = $1`,
        [e.matchId],
      );
      expect(await profileFor(e)).toBeNull();
    });
  });

  it('none of the three is callable by a signed-in user', async () => {
    const e = await seedEmailable();
    for (const [fn, args] of [
      ['post_email_block', { p_user: e.user.id, p_job: e.role.jobId }],
      ['email_profile_for', { p_user: e.user.id, p_job: e.role.jobId }],
      ['email_block_is_hold', { code: 'paused' }],
    ] as const) {
      const { error } = await e.user.client.rpc(fn as never, args as never);
      expect(error, fn).not.toBeNull();
    }
  });
});

describe('the posts reads', () => {
  it('before switch-on, post_list_extras shows no Email pending and the reason', async () => {
    const e = await seedEmailable();
    await sql(`DELETE FROM public.gmail_connections WHERE "userId" = $1`, [
      e.user.id,
    ]);
    const { data, error } = await e.user.client.rpc('post_list_extras', {
      p_job_ids: [e.role.jobId],
    });
    expect(error).toBeNull();
    expect(data).toMatchObject([
      {
        jobId: e.role.jobId,
        emailPending: false,
        emailReason: 'not_switched_on',
      },
    ]);
  });

  it('a held role is Email pending with its reason; a sendable one has none', async () => {
    const e = await seedEmailable();
    const read = (fn: string, arg: string) =>
      withSendingOn(async (c) => {
        await actAs(c, e.user.id);
        const { rows } = await c.query(
          `SELECT "emailPending", "emailReason" FROM public.${fn}(${arg})`,
          [fn === 'post_list_extras' ? [e.role.jobId] : e.role.jobId],
        );
        return rows;
      });
    for (const [fn, arg] of [
      ['post_list_extras', '$1::uuid[]'],
      ['post_details', '$1::uuid'],
    ]) {
      expect(await read(fn, arg)).toEqual([
        { emailPending: true, emailReason: null },
      ]);
    }
    await seedSend(e, { to: e.address, ago: '1 hour' });
    for (const [fn, arg] of [
      ['post_list_extras', '$1::uuid[]'],
      ['post_details', '$1::uuid'],
    ]) {
      expect(await read(fn, arg)).toEqual([
        { emailPending: true, emailReason: 'address_today' },
      ]);
    }
  });

  it('post_list_extras: a covered copy returns its covering email; others return null', async () => {
    const e = await seedEmailable({ siblings: ['two'] });
    await seedMatchOn(e.user.id, e.profileId, e.siblings[0], {
      outcome: 'qualified',
      checks: SEND_FIT_CHECKS,
    });
    const job = await seedCopyJob(e, { authorName: 'Casey Copier' });
    const id = await seedSend(e, {
      to: e.address,
      ago: '2 days',
      title: 'Senior Backend Engineer',
      job,
    });
    const { data, error } = await e.user.client.rpc('post_list_extras', {
      p_job_ids: [e.role.jobId, e.siblings[0].jobId],
    });
    expect(error).toBeNull();
    expect(data).toMatchObject([
      {
        jobId: e.role.jobId,
        emailReason: 'covered',
        covering: {
          id,
          jobId: job.jobId,
          postJobId: job.postJobId,
          kind: 'copy',
          status: 'sent',
          authorName: 'Casey Copier',
        },
      },
      // Another title (Backend Engineer): not a copy.
      { jobId: e.siblings[0].jobId, covering: null },
    ]);
  });

  it("another user's email never covers", async () => {
    const e = await seedEmailable({ siblings: ['two'] });
    const other = await seedEmailable();
    // The other user's emails: one on e's sibling role, one on a copy of e's role.
    await seedSend(other, {
      to: e.address,
      ago: '1 hour',
      title: 'Backend Engineer',
      job: { jobId: e.siblings[0].jobId, postJobId: e.post.jobId },
    });
    await seedSend(other, {
      to: e.address,
      ago: '2 hours',
      title: 'Senior Backend Engineer',
      job: await seedCopyJob(e),
    });
    expect(await coveringOf(e)).toBeNull();
    await expectBlock(e, null);
    const { data, error } = await e.user.client.rpc('post_list_extras', {
      p_job_ids: [e.role.jobId],
    });
    expect(error).toBeNull();
    expect(data).toMatchObject([{ jobId: e.role.jobId, covering: null }]);
  });

  it('post_list_extras: handLive is true while a hand email is pending or sending', async () => {
    const live = async (e: Emailable) => {
      const { data, error } = await e.user.client.rpc('post_list_extras', {
        p_job_ids: [e.role.jobId],
      });
      expect(error).toBeNull();
      return (data as { handLive: boolean }[])[0].handLive;
    };
    const job = (e: Emailable) => ({
      jobId: e.role.jobId,
      postJobId: e.post.jobId,
    });
    for (const status of ['pending', 'sending'] as const) {
      const e = await seedEmailable();
      expect(await live(e)).toBe(false);
      await seedSend(e, {
        to: e.address,
        ago: '1 hour',
        status,
        source: 'hand',
        job: job(e),
      });
      expect(await live(e)).toBe(true);
    }
    for (const [status, source] of [
      ['cancelled', 'hand'],
      ['pending', 'auto'],
    ] as const) {
      const e = await seedEmailable();
      await seedSend(e, {
        to: e.address,
        ago: '1 hour',
        status,
        source,
        job: job(e),
      });
      expect(await live(e)).toBe(false);
    }
  });

  it('a role that is not qualified has no reason', async () => {
    const e = await seedEmailable();
    await sql(
      `UPDATE public.job_matches SET outcome = 'rejected' WHERE id = $1`,
      [e.matchId],
    );
    await sql(
      `UPDATE public.job_extractions SET "verdictConfidence" = 'unsure' WHERE id = $1`,
      [e.post.extractionId],
    );
    const { data, error } = await e.user.client.rpc('post_details', {
      p_job_id: e.role.jobId,
    });
    expect(error).toBeNull();
    expect(data).toMatchObject([{ emailPending: false, emailReason: null }]);
  });
});
