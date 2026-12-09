import { afterAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import {
  actAs,
  blockOn,
  seedEmailable,
  seedSend,
  withSendingOn,
} from './support/email-fixtures.js';
import {
  cleanupDetailedJobs,
  seedMatchOn,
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

const enqueued = async (c: pg.Client, matchId: string) => {
  const { rows } = await c.query<{ id: string | null }>(
    `SELECT public.email_enqueue_match($1) AS id`,
    [matchId],
  );
  if (!rows[0].id) throw new Error(`No email row for match ${matchId}`);
  return rows[0].id;
};

const rowOf = async (c: pg.Client, id: string) =>
  (await c.query(`SELECT * FROM public.email_sends WHERE id = $1`, [id]))
    .rows[0];

const held = (c: pg.Client, id: string, reason = 'check_failed') =>
  c.query(`SELECT public.email_record_held($1, $2)`, [id, reason]);

describe('email_record_held', () => {
  it('moves the post to Matches: not pending, email_settled', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      const before = await blockOn(c, e.user.id, e.role.jobId);
      await c.query(
        `UPDATE public.email_sends SET "claimedAt" = now(), status = 'sending' WHERE id = $1`,
        [id],
      );
      await held(c, id, 'needs_answers');
      return {
        before,
        after: await blockOn(c, e.user.id, e.role.jobId),
        row: await rowOf(c, id),
      };
    });
    expect(r.before.pending).toBe(true);
    expect(r.after).toEqual({
      block: 'email_settled',
      pending: false,
      hold: false,
    });
    expect(r.row).toMatchObject({
      status: 'held',
      reason: 'needs_answers',
      claimedAt: null,
    });
  });

  it("blocks the post's other role with covered", async () => {
    const e = await seedHooked({ siblings: ['sibling'] });
    await seedMatchOn(e.user.id, e.profileId, e.siblings[0], {
      outcome: 'qualified',
    });
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await held(c, id);
      return blockOn(c, e.user.id, e.siblings[0].jobId);
    });
    expect(r.block).toBe('covered');
  });

  it.each(['check_failed', 'no_mail_server'])(
    'makes a not_emailed delivery for %s',
    async (reason) => {
      const e = await seedHooked();
      const r = await withSendingOn(async (c) => {
        const id = await enqueued(c, e.matchId);
        await held(c, id, reason);
        const { rows } = await c.query(
          `SELECT trigger, "emailSendId", "matchId" FROM public.webhook_deliveries WHERE "jobId" = $1`,
          [e.role.jobId],
        );
        return { id, rows };
      });
      expect(r.rows).toEqual([
        { trigger: 'not_emailed', emailSendId: r.id, matchId: e.matchId },
      ]);
    },
  );

  it('leaves a sent row alone', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(
        `UPDATE public.email_sends SET status = 'sent' WHERE id = $1`,
        [id],
      );
      await held(c, id);
      return rowOf(c, id);
    });
    expect(r.status).toBe('sent');
  });

  it('refuses a reason that is not a hold reason', async () => {
    const e = await seedHooked();
    await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await expect(held(c, id, 'because')).rejects.toThrow(
        /unknown hold reason/,
      );
      await c.query('ROLLBACK');
    });
  });

  it('is engine-only', async () => {
    const e = await seedEmailable();
    await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await actAs(c, e.user.id);
      for (const call of [
        `SELECT public.email_record_held('${id}', 'x')`,
        `SELECT public.email_defer_draft('${id}', 'x')`,
        `SELECT public.email_record_draft('${id}', 'en', '{}', '[]')`,
        `SELECT public.email_delay_draft('${id}', 'x')`,
      ]) {
        await c.query('SAVEPOINT s');
        await expect(c.query(call)).rejects.toThrow(/permission denied/);
        await c.query('ROLLBACK TO s');
      }
    });
  });
});

describe('a held row', () => {
  it('warns covered (held) on a hand send of a rescued sibling role; the send goes once confirmed', async () => {
    const e = await seedHooked({
      siblings: ['sibling'],
      descriptionText:
        'We are hiring a Senior Backend Engineer. Write to Jobs@Acme.test with your CV.',
    });
    const sibling = e.siblings[0];
    await seedMatchOn(e.user.id, e.profileId, sibling, {
      outcome: 'rejected',
    });
    await sql(
      `INSERT INTO public.post_rescues ("userId", "jobId", origin, snapshot)
       VALUES ($1, $2, 'disqualified', '{}'::jsonb)`,
      [e.user.id, sibling.jobId],
    );
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await held(c, id);
      await actAs(c, e.user.id);
      const send = async (confirm: string[]) =>
        (
          await c.query(
            `SELECT public.email_hand_send($1, $2, 'Backend Engineer', $3, $4) AS r`,
            [sibling.jobId, e.address, e.profileId, confirm],
          )
        ).rows[0].r;
      return { id, warned: await send([]), confirmed: await send(['covered']) };
    });
    expect(r.warned).toEqual({
      ok: false,
      reason: 'covered',
      warning: true,
      warnings: [
        {
          code: 'covered',
          covering: expect.objectContaining({
            id: r.id,
            kind: 'sibling',
            status: 'held',
          }),
        },
      ],
    });
    expect(r.confirmed).toMatchObject({ ok: true });
  });

  it('is cancelled by a group decision, with no webhook', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await held(c, id);
      await c.query(
        `DELETE FROM public.webhook_deliveries WHERE "jobId" = $1`,
        [e.role.jobId],
      );
      await c.query(
        `INSERT INTO public.job_decisions ("userId", "jobId", status) VALUES ($1, $2, 'applied')`,
        [e.user.id, e.role.jobId],
      );
      await c.query(`SELECT public.email_sweep_settle()`);
      const { rows } = await c.query(
        `SELECT 1 FROM public.webhook_deliveries WHERE "jobId" = $1`,
        [e.role.jobId],
      );
      return { row: await rowOf(c, id), deliveries: rows };
    });
    expect(r.row.status).toBe('cancelled');
    expect(r.deliveries).toEqual([]);
  });

  it('stays held with no group decision', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await held(c, id);
      await c.query(`SELECT public.email_sweep_settle()`);
      return rowOf(c, id);
    });
    expect(r.status).toBe('held');
  });

  it('never counts toward address limits or the daily cap', async () => {
    const e = await seedEmailable();
    await seedSend(e, { to: e.address, ago: '1 hour', status: 'held' });
    await withSendingOn(async (c) => {
      expect((await blockOn(c, e.user.id, e.role.jobId)).block).toBeNull();
      const { rows } = await c.query(
        `SELECT public.email_counted_sends($1, now() - interval '1 day', now()) AS n`,
        [e.user.id],
      );
      expect(rows[0].n).toBe(0);
    });
  });

  it('is one live row per role', async () => {
    const e = await seedEmailable({ siblings: ['sibling'] });
    await seedSend(e, {
      to: e.address,
      ago: '1 hour',
      status: 'held',
      job: { jobId: e.role.jobId, postJobId: e.post.jobId },
    });
    await expect(
      seedSend(e, {
        to: e.address,
        ago: '1 hour',
        status: 'pending',
        job: { jobId: e.role.jobId, postJobId: e.post.jobId },
      }),
    ).rejects.toThrow(/email_sends_live_job/);
    // A sibling's row is its own role's.
    await seedSend(e, {
      to: e.address,
      ago: '1 hour',
      status: 'pending',
      job: { jobId: e.siblings[0].jobId, postJobId: e.post.jobId },
    });
  });
});

describe('email_record_draft and email_defer_draft', () => {
  const draft = (
    c: pg.Client,
    id: string,
    questions: unknown[],
    language = 'fr',
  ) =>
    c.query(`SELECT public.email_record_draft($1, $2, $3::jsonb, $4::jsonb)`, [
      id,
      language,
      JSON.stringify({ company: 'Acme', title: 'Dev', tech: ['go'] }),
      JSON.stringify(questions),
    ]);

  it('record_draft stores the draft and replaces the questions', async () => {
    const e = await seedHooked();
    const other = await seedHooked({ email: 'other@acme.test' });
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await draft(c, id, [
        { quote: 'Send your CV', required: 'yes', why: 'asks for it' },
        { quote: 'Salary?', required: 'unsure', why: 'maybe' },
      ]);
      const first = (
        await c.query(
          `SELECT quote, required, why, "userId", "postJobId" FROM public.email_questions
            WHERE "emailSendId" = $1 ORDER BY quote`,
          [id],
        )
      ).rows;
      await draft(c, id, [
        { quote: 'Portfolio', required: 'no', why: 'optional' },
      ]);
      const second = (
        await c.query(
          `SELECT quote FROM public.email_questions WHERE "emailSendId" = $1`,
          [id],
        )
      ).rows;
      // The owner reads their questions, not another user's.
      await draft(c, await enqueued(c, other.matchId), [
        { quote: 'Not yours', required: 'yes', why: 'other user' },
      ]);
      await actAs(c, e.user.id);
      const own = (await c.query(`SELECT quote FROM public.email_questions`))
        .rows;
      return { row: await rowOf(c, id), first, second, own };
    });
    expect(r.row).toMatchObject({
      draftLanguage: 'fr',
      draftSlots: { company: 'Acme', title: 'Dev', tech: ['go'] },
    });
    expect(r.row.draftedAt).toBeInstanceOf(Date);
    expect(r.first).toEqual([
      {
        quote: 'Salary?',
        required: 'unsure',
        why: 'maybe',
        userId: e.user.id,
        postJobId: e.post.jobId,
      },
      {
        quote: 'Send your CV',
        required: 'yes',
        why: 'asks for it',
        userId: e.user.id,
        postJobId: e.post.jobId,
      },
    ]);
    expect(r.second).toEqual([{ quote: 'Portfolio' }]);
    expect(r.own).toEqual([{ quote: 'Portfolio' }]);
  });

  it('record_draft with a hold saves the draft and questions and holds the row in one call', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(
        `SELECT public.email_record_draft($1, 'en', '{}'::jsonb, $2::jsonb, 'needs_answers')`,
        [
          id,
          JSON.stringify([{ quote: 'Salary?', required: 'yes', why: 'asks' }]),
        ],
      );
      const q = (
        await c.query(
          `SELECT quote FROM public.email_questions WHERE "emailSendId" = $1`,
          [id],
        )
      ).rows;
      const d = (
        await c.query(
          `SELECT trigger, "emailSendId" FROM public.webhook_deliveries WHERE "jobId" = $1`,
          [e.role.jobId],
        )
      ).rows;
      return { id, row: await rowOf(c, id), q, d };
    });
    expect(r.row).toMatchObject({
      status: 'held',
      reason: 'needs_answers',
      claimedAt: null,
      draftLanguage: 'en',
    });
    expect(r.q).toEqual([{ quote: 'Salary?' }]);
    expect(r.d).toEqual([{ trigger: 'not_emailed', emailSendId: r.id }]);
  });

  it('record_draft with an unknown hold reason raises and saves nothing', async () => {
    const e = await seedHooked();
    await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await expect(
        c.query(
          `SELECT public.email_record_draft($1, 'en', '{}'::jsonb, '[]'::jsonb, 'because')`,
          [id],
        ),
      ).rejects.toThrow(/unknown hold reason/);
      await c.query('ROLLBACK');
    });
  });

  it('defer_draft returns 0 for a row that is not pending', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await held(c, id);
      return (
        await c.query(`SELECT public.email_defer_draft($1, 'x') AS n`, [id])
      ).rows[0].n;
    });
    expect(r).toBe(0);
  });

  it('record_draft acts only on a pending auto row', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(
        `UPDATE public.email_sends SET status = 'skipped' WHERE id = $1`,
        [id],
      );
      await draft(c, id, [{ quote: 'q', required: 'yes', why: 'w' }]);
      const n = (
        await c.query(`SELECT count(*)::int AS n FROM public.email_questions`)
      ).rows[0].n;
      return { row: await rowOf(c, id), n };
    });
    expect(r.row.draftedAt).toBeNull();
    expect(r.n).toBe(0);
  });

  it('defer_draft counts attempts, pushes dueAt 5 minutes and records the error', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      const one = (
        await c.query(`SELECT public.email_defer_draft($1, 'boom') AS n`, [id])
      ).rows[0].n;
      const two = (
        await c.query(
          `SELECT public.email_defer_draft($1, 'boom again') AS n`,
          [id],
        )
      ).rows[0].n;
      const { rows } = await c.query(
        `SELECT abs(extract(epoch FROM "dueAt" - (now() + interval '5 minutes'))) < 0.001 AS ok
           FROM public.email_sends WHERE id = $1`,
        [id],
      );
      return { one, two, ok: rows[0].ok, row: await rowOf(c, id) };
    });
    expect([r.one, r.two]).toEqual([1, 2]);
    expect(r.ok).toBe(true);
    expect(r.row).toMatchObject({
      draftAttempts: 2,
      lastError: 'boom again',
      status: 'pending',
    });
  });
});

describe('drafting before the claim', () => {
  const claim = async (c: pg.Client, id: string) =>
    (
      await c.query<{ result: string; reason: string | null }>(
        `SELECT * FROM public.email_claim($1, true)`,
        [id],
      )
    ).rows[0];

  it('claim refuses an undrafted auto row', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      const before = await rowOf(c, id);
      const refused = await claim(c, id);
      const after = await rowOf(c, id);
      await c.query(
        `SELECT public.email_record_draft($1, 'en', '{"title":"Dev"}'::jsonb, '[]'::jsonb)`,
        [id],
      );
      return { before, refused, after, drafted: await claim(c, id) };
    });
    expect(r.refused).toEqual({ result: 'held', reason: 'not_drafted' });
    // Nothing written: still pending, due as before, no attempt, no stored reason.
    expect(r.after).toEqual(r.before);
    expect(r.after).toMatchObject({
      status: 'pending',
      attempts: 0,
      reason: null,
    });
    expect(r.drafted).toEqual({ result: 'sending', reason: null });
  });

  it('delay_draft pushes dueAt 5 minutes without counting a try', async () => {
    const e = await seedHooked();
    const r = await withSendingOn(async (c) => {
      const id = await enqueued(c, e.matchId);
      await c.query(`SELECT public.email_delay_draft($1, 'usage limit')`, [id]);
      const { rows } = await c.query(
        `SELECT abs(extract(epoch FROM "dueAt" - (now() + interval '5 minutes'))) < 0.001 AS ok
           FROM public.email_sends WHERE id = $1`,
        [id],
      );
      return { ok: rows[0].ok, row: await rowOf(c, id) };
    });
    expect(r.ok).toBe(true);
    expect(r.row).toMatchObject({
      draftAttempts: 0,
      lastError: 'usage limit',
      status: 'pending',
    });
  });
});
