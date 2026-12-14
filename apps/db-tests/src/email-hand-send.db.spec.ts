import { afterAll, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import type pg from 'pg';
import {
  actAs,
  SEND_FIT_CHECKS,
  seedEmailable,
  seedSend,
  withSendingOn,
  type Emailable,
} from './support/email-fixtures.js';
import {
  cleanupDetailedJobs,
  enablePostSearch,
  postDetail,
  publishProfile,
  seedMatchOn,
  seedPost,
  seedPostQuery,
  seedPostRole,
  seedPostRawItem,
  seedProfile,
  type SeededJob,
} from './support/fixtures.js';
import { withCatalog } from './support/pg.js';
import { cleanupTestUsers, createTestUser } from './support/test-users.js';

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
  reason: string | null;
  dueAt: Date;
};

type SendResult =
  | { ok: true; id: string; dueAt: string }
  | {
      ok: false;
      reason: string;
      warning?: true;
      warnings?: Record<string, unknown>[];
    };

const POST_TEXT =
  'We are hiring a Senior Backend Engineer. Write to Jobs@Acme.test with your CV.';

/** A user who can send, whose rejected role (stating jobs@acme.test) they rescued. */
const seedRescuedRole = async (): Promise<Emailable> => {
  const e = await seedEmailable({ descriptionText: POST_TEXT });
  await sql(
    `UPDATE public.job_matches SET outcome = 'rejected' WHERE id = $1`,
    [e.matchId],
  );
  await rescue(e.user.id, e.role.jobId, 'disqualified');
  return e;
};

const rescue = (
  userId: string,
  jobId: string,
  origin: 'junk' | 'disqualified',
) =>
  sql(
    `INSERT INTO public.post_rescues ("userId", "jobId", origin, snapshot)
     VALUES ($1, $2, $3, '{}'::jsonb)`,
    [userId, jobId, origin],
  );

/** A Junk post (no roles) of e's user's, with two addresses, that they rescued. */
const seedRescuedJunk = async (e: Emailable): Promise<SeededJob> => {
  const post = await seedPost({
    verdict: 'junk',
    descriptionText:
      'DM me or mail talent@Beta.test, cc hr+jobs@beta.test; again: TALENT@beta.test.',
    sources: [postDetail({ authorKey: 'profile:junky' })],
  });
  await rescue(e.user.id, post.jobId, 'junk');
  return post;
};

const handSend = async (
  c: pg.Client,
  userId: string,
  args: {
    job: string;
    address: string;
    title: string;
    profile: string;
    confirm?: string[];
  },
) => {
  await actAs(c, userId);
  const { rows } = await c.query<{ r: SendResult }>(
    `SELECT public.email_hand_send($1, $2, $3, $4, $5) AS r`,
    [args.job, args.address, args.title, args.profile, args.confirm ?? []],
  );
  await c.query('RESET ROLE');
  return rows[0].r;
};

const handCancel = async (c: pg.Client, userId: string, id: string) => {
  await actAs(c, userId);
  const { rows } = await c.query<{ r: boolean }>(
    `SELECT public.email_hand_cancel($1) AS r`,
    [id],
  );
  await c.query('RESET ROLE');
  return rows[0].r;
};

const sendsOf = async (c: pg.Client, userId: string) =>
  (
    await c.query<Send>(
      `SELECT * FROM public.email_sends WHERE "userId" = $1 ORDER BY "createdAt", id`,
      [userId],
    )
  ).rows;

const block = async (
  c: pg.Client,
  e: Emailable,
  address: string,
  title = 'Senior Backend Engineer',
  job = e.role.jobId,
  confirm: string[] = [],
) =>
  (
    await c.query<{ code: string | null }>(
      `SELECT public.email_hand_block($1, $2, $3, $4, $5, $6, NULL) AS code`,
      [e.user.id, job, address, e.profileId, title, confirm],
    )
  ).rows[0].code;

const sendArgs = (e: Emailable, address = 'Jobs@Acme.test') => ({
  job: e.role.jobId,
  address,
  title: 'Senior Backend Engineer',
  profile: e.profileId,
});

describe('email_hand_options', () => {
  it('a rescued role: its post address as written, Extract title, the published profiles', async () => {
    const e = await seedRescuedRole();
    // A second published profile, first in profileOrder, without a resume; and a draft.
    const second = await seedProfile(e.user.id);
    await publishProfile(second);
    await seedProfile(e.user.id);
    await sql(
      `INSERT INTO public.email_settings ("userId", "profileOrder") VALUES ($1, ARRAY[$2]::uuid[])
       ON CONFLICT ("userId") DO UPDATE SET "profileOrder" = EXCLUDED."profileOrder"`,
      [e.user.id, second],
    );
    const { data, error } = await e.user.client.rpc('email_hand_options', {
      p_job: e.role.jobId,
    });
    expect(error).toBeNull();
    const { rows: labels } = await sql(
      `SELECT pr.id, rk.label FROM public.profiles pr
         JOIN public.role_kinds rk ON rk.code = pr.position
        WHERE pr.id = ANY ($1::uuid[])`,
      [[e.profileId, second]],
    );
    const label = (id: string) => labels.find((l) => l.id === id)?.label;
    expect(data).toEqual({
      addresses: ['Jobs@Acme.test'],
      title: 'Senior Backend Engineer',
      company: 'Acme',
      profiles: [
        {
          id: second,
          label: label(second),
          hasResume: false,
          resumeFilename: null,
        },
        {
          id: e.profileId,
          label: label(e.profileId),
          hasResume: true,
          resumeFilename: 'sam.pdf',
        },
      ],
    });
  });

  it("returns the role job's company for the preview", async () => {
    const e = await seedRescuedRole();
    await sql(
      `UPDATE public.normalized_jobs SET "companyName" = 'Globex' WHERE id = $1`,
      [e.role.jobId],
    );
    const { data } = await e.user.client.rpc('email_hand_options', {
      p_job: e.role.jobId,
    });
    expect((data as { company: string }).company).toBe('Globex');
  });

  it('a Junk-rescued post: two distinct addresses in first-seen order, no title', async () => {
    const e = await seedEmailable();
    const post = await seedRescuedJunk(e);
    const { data, error } = await e.user.client.rpc('email_hand_options', {
      p_job: post.jobId,
    });
    expect(error).toBeNull();
    expect(data).toMatchObject({
      addresses: ['talent@Beta.test', 'hr+jobs@beta.test'],
      title: null,
    });
  });

  it('raises for a job the caller neither rescued nor may rescue (another user’s)', async () => {
    const e = await seedEmailable({ descriptionText: POST_TEXT });
    const notRescued = await e.user.client.rpc('email_hand_options', {
      p_job: e.role.jobId,
    });
    expect(notRescued.error).not.toBeNull();
    // Another user's rescue, and an undone one.
    const b = await seedRescuedRole();
    const others = await e.user.client.rpc('email_hand_options', {
      p_job: b.role.jobId,
    });
    expect(others.error).not.toBeNull();
    await sql(
      `UPDATE public.post_rescues SET "undoneAt" = now() WHERE "userId" = $1`,
      [b.user.id],
    );
    // An undone rescue of a rejected role is rescuable again, so the options answer.
    const undone = await b.user.client.rpc('email_hand_options', {
      p_job: b.role.jobId,
    });
    expect(undone.error).toBeNull();
  });
});

describe('email_hand_options before the rescue', () => {
  const options = (e: Emailable, job: string) =>
    e.user.client.rpc('email_hand_options', { p_job: job });

  it('a rejected role the caller can rescue now', async () => {
    const e = await seedEmailable({ descriptionText: POST_TEXT });
    await sql(
      `UPDATE public.job_matches SET outcome = 'rejected' WHERE id = $1`,
      [e.matchId],
    );
    const { data, error } = await options(e, e.role.jobId);
    expect(error).toBeNull();
    expect(data).toMatchObject({
      addresses: ['Jobs@Acme.test'],
      title: 'Senior Backend Engineer',
    });
    const { rows } = await sql(
      `SELECT count(*)::int AS n FROM public.post_rescues WHERE "userId" = $1`,
      [e.user.id],
    );
    expect(rows[0].n).toBe(0);
  });

  it('a Junk post the caller can rescue now', async () => {
    const e = await seedEmailable();
    const post = await seedPost({
      verdict: 'junk',
      descriptionText: 'DM me or mail talent@Beta.test, cc hr+jobs@beta.test.',
      sources: [postDetail({ authorKey: 'profile:junky' })],
    });
    // Found through one of the caller's post-search profiles, as the Junk list requires.
    await enablePostSearch(e.profileId);
    await seedPostRawItem(post.jobId, [await seedPostQuery(e.profileId)]);
    const { data, error } = await options(e, post.jobId);
    expect(error).toBeNull();
    expect(data).toMatchObject({
      addresses: ['talent@Beta.test', 'hr+jobs@beta.test'],
      title: null,
    });
  });

  it('still raises for a role that is not rescuable (qualified), and another user’s job', async () => {
    const e = await seedEmailable({ descriptionText: POST_TEXT });
    const qualified = await options(e, e.role.jobId);
    expect(qualified.error).not.toBeNull();
    const other = await seedEmailable({ descriptionText: POST_TEXT });
    await sql(
      `UPDATE public.job_matches SET outcome = 'rejected' WHERE id = $1`,
      [other.matchId],
    );
    const theirs = await options(e, other.role.jobId);
    expect(theirs.error).not.toBeNull();
  });

  it('email_hand_send still needs a live rescue', async () => {
    const e = await seedEmailable({ descriptionText: POST_TEXT });
    await sql(
      `UPDATE public.job_matches SET outcome = 'rejected' WHERE id = $1`,
      [e.matchId],
    );
    const r = await withSendingOn((c) => handSend(c, e.user.id, sendArgs(e)));
    expect(r).toEqual({ ok: false, reason: 'not_rescued' });
  });
});

describe('email_hand_block', () => {
  it('null for an address of the post, compared normalized', async () => {
    const e = await seedRescuedRole();
    const codes = await withSendingOn(async (c) => [
      await block(c, e, 'Jobs@Acme.test'),
      await block(c, e, ' jobs+x@acme.TEST '),
    ]);
    expect(codes).toEqual([null, null]);
  });

  it('not_in_post: an address the post text does not contain', async () => {
    const e = await seedRescuedRole();
    const codes = await withSendingOn(async (c) => [
      await block(c, e, 'other@acme.test'),
      await block(c, e, 'not an address'),
    ]);
    expect(codes).toEqual(['not_in_post', 'not_in_post']);
  });

  it('the stops: sending_off, paused, no_gmail, no_resume', async () => {
    const e = await seedRescuedRole();
    const off = await withSendingOn((c) => block(c, e, e.address), {
      sendingOn: false,
    });
    const r = await withSendingOn(async (c) => {
      const out: (string | null)[] = [];
      await c.query(
        `INSERT INTO public.email_settings ("userId", paused) VALUES ($1, true)
           ON CONFLICT ("userId") DO UPDATE SET paused = true`,
        [e.user.id],
      );
      out.push(await block(c, e, e.address));
      await c.query(
        `UPDATE public.email_settings SET paused = false WHERE "userId" = $1`,
        [e.user.id],
      );
      await c.query(
        `UPDATE public.gmail_connections SET status = 'revoked' WHERE "userId" = $1`,
        [e.user.id],
      );
      out.push(await block(c, e, e.address));
      await c.query(
        `DELETE FROM public.gmail_connections WHERE "userId" = $1`,
        [e.user.id],
      );
      out.push(await block(c, e, e.address));
      return out;
    });
    const noResume = await withSendingOn(async (c) => {
      await c.query(
        `UPDATE public.profiles SET "resumeKey" = NULL WHERE id = $1`,
        [e.profileId],
      );
      return block(c, e, e.address);
    });
    expect([off, ...r, noResume]).toEqual([
      'sending_off',
      'paused',
      'no_gmail',
      'no_gmail',
      'no_resume',
    ]);
  });

  it('reads only the en template, and only placeholders outside [[ ]]', async () => {
    const e = await seedRescuedRole();
    const withTemplate = async (language: string, body: string) => {
      await admin().from('email_templates').insert({
        userId: e.user.id,
        profileId: null,
        language,
        subject: 'Hello',
        body,
      });
    };
    const blank = (c: {
      query: (q: string, v: unknown[]) => Promise<unknown>;
    }) =>
      c.query(`UPDATE public.users SET name = NULL WHERE id = $1`, [e.user.id]);
    // An fr template using {name} does not hold an English send that never uses it.
    await withTemplate('en', 'Resume attached.');
    await withTemplate('fr', 'Cordialement, {name}');
    expect(
      await withSendingOn(async (c) => {
        await blank(c);
        return block(c, e, e.address);
      }),
    ).toBeNull();
    // {name} inside an optional part is not required either.
    await admin()
      .from('email_templates')
      .update({ body: 'Resume attached.[[ Best, {name}]]' })
      .eq('userId', e.user.id)
      .eq('language', 'en');
    expect(
      await withSendingOn(async (c) => {
        await blank(c);
        return block(c, e, e.address);
      }),
    ).toBeNull();
    // Outside a part it is.
    await admin()
      .from('email_templates')
      .update({ body: 'Best, {name}' })
      .eq('userId', e.user.id)
      .eq('language', 'en');
    expect(
      await withSendingOn(async (c) => {
        await blank(c);
        return block(c, e, e.address);
      }),
    ).toBe('missing_name');
  });

  it('missing_name, missing_linkedin, blocked_author, blocked_address, group_decided', async () => {
    const e = await seedRescuedRole();
    const step = (set: string) =>
      withSendingOn(async (c) => {
        await c.query(set, [e.user.id]);
        return block(c, e, e.address);
      });
    expect(
      await step(`UPDATE public.users SET name = '  ' WHERE id = $1`),
    ).toBe('missing_name');
    expect(await step(`DELETE FROM public.contacts WHERE "userId" = $1`)).toBe(
      'missing_linkedin',
    );
    expect(
      await step(
        `INSERT INTO public.blocked_authors ("userId", "authorKey") VALUES ($1, 'profile:poster')`,
      ),
    ).toBe('blocked_author');
    expect(
      await step(
        `INSERT INTO public.blocked_addresses ("userId", address) VALUES ($1, 'jobs@acme.test')`,
      ),
    ).toBe('blocked_address');
    expect(
      await withSendingOn(async (c) => {
        await c.query(
          `INSERT INTO public.job_decisions ("userId", "jobId", status) VALUES ($1, $2, 'applied')`,
          [e.user.id, e.role.jobId],
        );
        return block(c, e, e.address);
      }),
    ).toBe('group_decided');
  });

  it('same_role: the typed title against a send to the address 3 days ago', async () => {
    const e = await seedRescuedRole();
    // seedSend's facts differ from the role's, so only the title key can make it the same role.
    // Created 9 days before the role was posted: not a copy of it (covered).
    await seedSend(e, {
      to: e.address,
      ago: '3 days',
      createdAgo: '9 days',
      title: 'Senior Backend Engineer',
    });
    const codes = await withSendingOn(async (c) => [
      await block(c, e, e.address, 'Sr. Backend Eng'),
      await block(c, e, e.address, 'Data Plumber'),
    ]);
    expect(codes).toEqual(['same_role', null]);
  });

  it('address_today: an email to the address 2 hours ago (a maybe-sent failure counts)', async () => {
    const e = await seedRescuedRole();
    await seedSend(e, {
      to: 'JOBS@acme.test',
      ago: '2 hours',
      status: 'failed',
      maybeSent: true,
      title: 'Data Plumber',
    });
    expect(await withSendingOn((c) => block(c, e, e.address))).toBe(
      'address_today',
    );
  });

  it('address_week and daily_cap', async () => {
    const e = await seedRescuedRole();
    for (let i = 0; i < 5; i++) {
      await seedSend(e, {
        to: e.address,
        ago: `${2 + i} days`,
        title: `Plumber ${i}`,
      });
    }
    expect(
      await withSendingOn((c) => block(c, e, e.address, 'Other Role')),
    ).toBe('address_week');
    const f = await seedRescuedRole();
    await sql(
      `INSERT INTO public.email_settings ("userId", "dailyCap") VALUES ($1, 1)
     ON CONFLICT ("userId") DO UPDATE SET "dailyCap" = 1`,
      [f.user.id],
    );
    await seedSend(f, { to: 'someone@else.test', ago: '1 hour' });
    expect(await withSendingOn((c) => block(c, f, f.address))).toBe(
      'daily_cap',
    );
  });
});

describe('email_hand_send', () => {
  it('queues a hand row due 30 seconds later, to the address as written', async () => {
    const e = await seedRescuedRole();
    const r = await withSendingOn(async (c) => {
      const result = await handSend(c, e.user.id, {
        ...sendArgs(e, 'jobs@acme.test'),
        title: '  Senior Backend Engineer  ',
      });
      const { rows } = await c.query<{ lag: number }>(
        `SELECT extract(epoch FROM "dueAt" - now())::float AS lag
           FROM public.email_sends WHERE "userId" = $1`,
        [e.user.id],
      );
      return { result, rows: await sendsOf(c, e.user.id), lag: rows[0]?.lag };
    });
    expect(r.result).toMatchObject({ ok: true });
    expect(r.rows).toHaveLength(1);
    expect(r.result.ok && r.result.id).toBe(r.rows[0].id);
    expect(r.rows[0]).toMatchObject({
      source: 'hand',
      status: 'pending',
      profileId: e.profileId,
      jobId: e.role.jobId,
      postJobId: e.post.jobId,
      matchId: e.matchId,
      toAddress: 'Jobs@Acme.test',
      toNormalized: 'jobs@acme.test',
      roleTitle: 'Senior Backend Engineer',
      titleKey: 'seniorbackendengineer',
    });
    expect(r.lag).toBeGreaterThan(29);
    expect(r.lag).toBeLessThanOrEqual(30.001);
    expect(r.result.ok && new Date(r.result.dueAt).getTime()).toBe(
      r.rows[0].dueAt.getTime(),
    );
  });

  it('a Junk rescue: the row sits on the post job, with the typed title', async () => {
    const e = await seedEmailable();
    const post = await seedRescuedJunk(e);
    const r = await withSendingOn(async (c) => ({
      result: await handSend(c, e.user.id, {
        job: post.jobId,
        address: 'hr+jobs@beta.test',
        title: 'Platform Engineer',
        profile: e.profileId,
      }),
      rows: await sendsOf(c, e.user.id),
    }));
    expect(r.result).toMatchObject({ ok: true });
    expect(r.rows).toMatchObject([
      {
        jobId: post.jobId,
        postJobId: post.jobId,
        matchId: null,
        toAddress: 'hr+jobs@beta.test',
        roleTitle: 'Platform Engineer',
      },
    ]);
  });

  it("a rescued Junk post: its own role's earlier email covers it (a covered warning)", async () => {
    const e = await seedEmailable();
    const post = await seedPost({
      verdict: 'junk',
      roles: [{ roleKey: 'role', email: 'talent@beta.test' }],
      descriptionText: 'Mail talent@Beta.test with your CV.',
      sources: [postDetail({ authorKey: 'profile:junky' })],
    });
    const role = await seedPostRole(post, 'role');
    const sent = await seedSend(e, {
      to: 'talent@beta.test',
      ago: '2 days',
      title: 'Backend Engineer',
      job: { jobId: role.jobId, postJobId: post.jobId },
    });
    await rescue(e.user.id, post.jobId, 'junk');
    const r = await withSendingOn(async (c) => ({
      result: await handSend(c, e.user.id, {
        job: post.jobId,
        address: 'talent@beta.test',
        title: 'Platform Engineer',
        profile: e.profileId,
      }),
      confirmed: await handSend(c, e.user.id, {
        job: post.jobId,
        address: 'talent@beta.test',
        title: 'Platform Engineer',
        profile: e.profileId,
        confirm: ['covered'],
      }),
    }));
    expect(r.result).toEqual({
      ok: false,
      reason: 'covered',
      warning: true,
      warnings: [
        {
          code: 'covered',
          covering: expect.objectContaining({
            id: sent,
            kind: 'sibling',
            status: 'sent',
            jobId: role.jobId,
          }),
        },
      ],
    });
    expect(r.confirmed).toMatchObject({ ok: true });
  });

  it('not_in_post refuses and inserts nothing', async () => {
    const e = await seedRescuedRole();
    const r = await withSendingOn(async (c) => ({
      result: await handSend(c, e.user.id, sendArgs(e, 'ceo@acme.test')),
      rows: await sendsOf(c, e.user.id),
    }));
    expect(r).toEqual({
      result: { ok: false, reason: 'not_in_post' },
      rows: [],
    });
  });

  it('address_today warns and inserts nothing', async () => {
    const e = await seedRescuedRole();
    await seedSend(e, { to: e.address, ago: '1 hour', title: 'Data Plumber' });
    const r = await withSendingOn(async (c) => ({
      result: await handSend(c, e.user.id, sendArgs(e)),
      rows: (await sendsOf(c, e.user.id)).filter((s) => s.source === 'hand'),
    }));
    expect(r).toEqual({
      result: {
        ok: false,
        reason: 'address_today',
        warning: true,
        warnings: [{ code: 'address_today', at: expect.any(String) }],
      },
      rows: [],
    });
  });

  it('a second hand send of the same role: role_emailed', async () => {
    const e = await seedRescuedRole();
    const r = await withSendingOn(async (c) => {
      const first = await handSend(c, e.user.id, sendArgs(e));
      const second = await handSend(c, e.user.id, {
        ...sendArgs(e),
        confirm: ['covered', 'same_role', 'address_today', 'address_week'],
      });
      await c.query(
        `UPDATE public.email_sends SET status = 'failed', "maybeSent" = true, "claimedAt" = now()
          WHERE "userId" = $1`,
        [e.user.id],
      );
      const third = await handSend(c, e.user.id, sendArgs(e));
      return { first, second, third, n: (await sendsOf(c, e.user.id)).length };
    });
    expect(r.first.ok).toBe(true);
    expect(r.second).toEqual({ ok: false, reason: 'role_emailed' });
    // A failed send that may have gone out is the role's email too.
    expect(r.third).toEqual({ ok: false, reason: 'role_emailed' });
    expect(r.n).toBe(1);
  });

  it('a maybe-sent own row: a hand send to another address of the post is role_emailed, no row', async () => {
    const e = await seedEmailable({
      descriptionText:
        'We are hiring a Senior Backend Engineer. Write to Jobs@Acme.test or hr@acme.test.',
    });
    await sql(
      `UPDATE public.job_matches SET outcome = 'rejected' WHERE id = $1`,
      [e.matchId],
    );
    await rescue(e.user.id, e.role.jobId, 'disqualified');
    const own = await seedSend(e, {
      to: e.address,
      ago: '1 hour',
      status: 'failed',
      maybeSent: true,
      title: 'Senior Backend Engineer',
      job: { jobId: e.role.jobId, postJobId: e.post.jobId },
    });
    const r = await withSendingOn(async (c) => ({
      result: await handSend(c, e.user.id, sendArgs(e, 'hr@acme.test')),
      rows: (await sendsOf(c, e.user.id)).map((x) => x.id),
    }));
    expect(r).toEqual({
      result: { ok: false, reason: 'role_emailed' },
      rows: [own],
    });
  });

  it('a hand send after 11 sends in 24 hours is not refused', async () => {
    const e = await seedRescuedRole();
    for (let i = 1; i <= 11; i++) {
      await seedSend(e, { to: `c${i}@counted${i}.test`, ago: '1 hour' });
    }
    const r = await withSendingOn((c) => handSend(c, e.user.id, sendArgs(e)));
    expect(r).toMatchObject({ ok: true });
  });

  it('a cancelled hand row does not block another send', async () => {
    const e = await seedRescuedRole();
    const r = await withSendingOn(async (c) => {
      const first = await handSend(c, e.user.id, sendArgs(e));
      if (!first.ok) throw new Error('first send refused');
      await handCancel(c, e.user.id, first.id);
      return handSend(c, e.user.id, sendArgs(e));
    });
    expect(r.ok).toBe(true);
  });

  it('not_rescued, bad_profile and bad_title refuse and insert nothing', async () => {
    const e = await seedRescuedRole();
    const other = await seedEmailable({ descriptionText: POST_TEXT });
    const draft = await seedProfile(e.user.id);
    const r = await withSendingOn(async (c) => ({
      notRescued: await handSend(c, e.user.id, {
        ...sendArgs(e),
        job: other.role.jobId,
      }),
      othersProfile: await handSend(c, e.user.id, {
        ...sendArgs(e),
        profile: other.profileId,
      }),
      draft: await handSend(c, e.user.id, { ...sendArgs(e), profile: draft }),
      blank: await handSend(c, e.user.id, { ...sendArgs(e), title: '   ' }),
      long: await handSend(c, e.user.id, {
        ...sendArgs(e),
        title: 'x'.repeat(201),
      }),
      rows: await sendsOf(c, e.user.id),
    }));
    expect(r).toEqual({
      notRescued: { ok: false, reason: 'not_rescued' },
      othersProfile: { ok: false, reason: 'bad_profile' },
      draft: { ok: false, reason: 'bad_profile' },
      blank: { ok: false, reason: 'bad_title' },
      long: { ok: false, reason: 'bad_title' },
      rows: [],
    });
  });
});

describe('email_hand_cancel', () => {
  it('cancels the caller’s pending hand row (true), not once sending (false)', async () => {
    const e = await seedRescuedRole();
    const r = await withSendingOn(async (c) => {
      const sent = await handSend(c, e.user.id, sendArgs(e));
      if (!sent.ok) throw new Error('send refused');
      const cancelled = await handCancel(c, e.user.id, sent.id);
      const again = await handCancel(c, e.user.id, sent.id);
      const status = (await sendsOf(c, e.user.id))[0].status;
      return { cancelled, again, status };
    });
    expect(r).toEqual({ cancelled: true, again: false, status: 'cancelled' });

    const s = await withSendingOn(async (c) => {
      const sent = await handSend(c, e.user.id, sendArgs(e));
      if (!sent.ok) throw new Error('send refused');
      await c.query(
        `UPDATE public.email_sends SET status = 'sending' WHERE id = $1`,
        [sent.id],
      );
      return {
        cancelled: await handCancel(c, e.user.id, sent.id),
        status: (await sendsOf(c, e.user.id))[0].status,
      };
    });
    expect(s).toEqual({ cancelled: false, status: 'sending' });
  });

  it('another user cannot cancel the row (false), nor an automatic row', async () => {
    const a = await seedRescuedRole();
    const b = await createTestUser();
    const r = await withSendingOn(async (c) => {
      const sent = await handSend(c, a.user.id, sendArgs(a));
      if (!sent.ok) throw new Error('send refused');
      const byB = await handCancel(c, b.id, sent.id);
      await c.query(
        `UPDATE public.email_sends SET source = 'auto' WHERE id = $1`,
        [sent.id],
      );
      const auto = await handCancel(c, a.user.id, sent.id);
      return { byB, auto, status: (await sendsOf(c, a.user.id))[0].status };
    });
    expect(r).toEqual({ byB: false, auto: false, status: 'pending' });
  });
});

describe('email_claim of a hand row', () => {
  const claim = async (c: pg.Client, id: string) =>
    (
      await c.query<{ result: string; reason: string | null }>(
        `SELECT * FROM public.email_claim($1, true)`,
        [id],
      )
    ).rows[0];
  const due = (c: pg.Client, id: string) =>
    c.query(
      `UPDATE public.email_sends SET "dueAt" = now() - interval '1 second' WHERE id = $1`,
      [id],
    );

  it('not before it is due; then sending', async () => {
    const e = await seedRescuedRole();
    const r = await withSendingOn(async (c) => {
      const sent = await handSend(c, e.user.id, sendArgs(e));
      if (!sent.ok) throw new Error('send refused');
      const early = await claim(c, sent.id);
      await due(c, sent.id);
      const now = await claim(c, sent.id);
      return { early, now, row: (await sendsOf(c, e.user.id))[0] };
    });
    expect(r.early).toEqual({ result: 'none', reason: null });
    expect(r.now).toEqual({ result: 'sending', reason: null });
    expect(r.row).toMatchObject({ status: 'sending' });
  });

  it('a rule that blocks by claim time skips the row, with no webhook delivery', async () => {
    const e = await seedRescuedRole();
    const r = await withSendingOn(async (c) => {
      const sent = await handSend(c, e.user.id, sendArgs(e));
      if (!sent.ok) throw new Error('send refused');
      await c.query(
        `INSERT INTO public.blocked_addresses ("userId", address) VALUES ($1, 'jobs@acme.test')`,
        [e.user.id],
      );
      await due(c, sent.id);
      const result = await claim(c, sent.id);
      const { rows } = await c.query(
        `SELECT 1 FROM public.webhook_deliveries WHERE "emailSendId" = $1`,
        [sent.id],
      );
      return {
        result,
        row: (await sendsOf(c, e.user.id))[0],
        deliveries: rows.length,
      };
    });
    expect(r.result).toEqual({ result: 'skipped', reason: 'blocked_address' });
    expect(r.row).toMatchObject({
      status: 'skipped',
      reason: 'blocked_address',
    });
    expect(r.deliveries).toBe(0);
  });

  it('the kill switch off skips it sending_off: no hold for a hand send', async () => {
    const e = await seedRescuedRole();
    const r = await withSendingOn(async (c) => {
      const sent = await handSend(c, e.user.id, sendArgs(e));
      if (!sent.ok) throw new Error('send refused');
      await due(c, sent.id);
      const { rows } = await c.query<{ result: string; reason: string | null }>(
        `SELECT * FROM public.email_claim($1, false)`,
        [sent.id],
      );
      return { result: rows[0], row: (await sendsOf(c, e.user.id))[0] };
    });
    expect(r.result).toEqual({ result: 'skipped', reason: 'sending_off' });
    expect(r.row).toMatchObject({ status: 'skipped', reason: 'sending_off' });
  });
});

describe('email_claim of a hand row: the rescue and the age', () => {
  const claimOn = async (c: pg.Client, id: string, sendingOn: boolean) =>
    (
      await c.query<{ result: string; reason: string | null }>(
        `SELECT * FROM public.email_claim($1, $2)`,
        [id, sendingOn],
      )
    ).rows[0];

  /** A sent-by-hand pending row of e's, created `ago` before now and due a second ago. */
  const handRow = async (c: pg.Client, e: Emailable, ago: string) => {
    const sent = await handSend(c, e.user.id, sendArgs(e));
    if (!sent.ok) throw new Error('send refused');
    await c.query(
      `UPDATE public.email_sends
          SET "createdAt" = now() - $2::interval, "dueAt" = now() - interval '1 second'
        WHERE id = $1`,
      [sent.id, ago],
    );
    return sent.id;
  };

  const deliveries = async (c: pg.Client, id: string) =>
    (
      await c.query(
        `SELECT 1 FROM public.webhook_deliveries WHERE "emailSendId" = $1`,
        [id],
      )
    ).rows.length;

  it('an undone rescue skips the row with not_rescued, and no webhook', async () => {
    const e = await seedRescuedRole();
    const r = await withSendingOn(async (c) => {
      const id = await handRow(c, e, '10 seconds');
      await c.query(
        `UPDATE public.post_rescues SET "undoneAt" = now() WHERE "userId" = $1`,
        [e.user.id],
      );
      return {
        claim: await claimOn(c, id, true),
        row: (await sendsOf(c, e.user.id))[0],
        deliveries: await deliveries(c, id),
      };
    });
    expect(r.claim).toEqual({ result: 'skipped', reason: 'not_rescued' });
    expect(r.row).toMatchObject({ status: 'skipped', reason: 'not_rescued' });
    expect(r.deliveries).toBe(0);
  });

  it('a deleted profile skips the row with bad_profile, and no webhook', async () => {
    const e = await seedRescuedRole();
    const r = await withSendingOn(async (c) => {
      const id = await handRow(c, e, '10 seconds');
      await c.query(`DELETE FROM public.profiles WHERE id = $1`, [e.profileId]);
      return {
        claim: await claimOn(c, id, true),
        row: (await sendsOf(c, e.user.id))[0],
        deliveries: await deliveries(c, id),
      };
    });
    expect(r.claim).toEqual({ result: 'skipped', reason: 'bad_profile' });
    expect(r.row).toMatchObject({
      status: 'skipped',
      reason: 'bad_profile',
      profileId: null,
    });
    expect(r.deliveries).toBe(0);
  });

  it('created over 24 hours ago: skipped too_old, with sending on or off', async () => {
    const e = await seedRescuedRole();
    const run = (sendingOn: boolean) =>
      withSendingOn(async (c) => {
        const id = await handRow(c, e, '25 hours');
        return {
          claim: await claimOn(c, id, sendingOn),
          row: (await sendsOf(c, e.user.id))[0],
          deliveries: await deliveries(c, id),
        };
      });
    for (const r of [await run(true), await run(false)]) {
      expect(r.claim).toEqual({ result: 'skipped', reason: 'too_old' });
      expect(r.row).toMatchObject({ status: 'skipped', reason: 'too_old' });
      expect(r.deliveries).toBe(0);
    }
  });

  it('created an hour ago with sending off: skipped sending_off, no hold, no delivery', async () => {
    const e = await seedRescuedRole();
    const r = await withSendingOn(async (c) => {
      const id = await handRow(c, e, '1 hour');
      return {
        claim: await claimOn(c, id, false),
        row: (await sendsOf(c, e.user.id))[0],
        deliveries: await deliveries(c, id),
      };
    });
    expect(r.claim).toEqual({ result: 'skipped', reason: 'sending_off' });
    expect(r.row).toMatchObject({ status: 'skipped', reason: 'sending_off' });
    expect(r.deliveries).toBe(0);
  });
});

describe('hand send of a fit-blocked role (send fit)', () => {
  const [FIT_LOCATION, FIT_STACK] = SEND_FIT_CHECKS;

  /** A user's qualified role the send fit holds back (location unknown), not rescued. */
  const seedFitBlocked = async (
    fit: 'location' | 'stack' = 'location',
  ): Promise<Emailable> => {
    const e = await seedEmailable({ descriptionText: POST_TEXT });
    const checks =
      fit === 'location'
        ? [{ ...FIT_LOCATION, outcome: 'unknown' }, FIT_STACK]
        : [
            FIT_LOCATION,
            {
              ...FIT_STACK,
              detail: {
                mains: [
                  { unit: 'go', covered: false, mainCovered: false },
                  { unit: 'typescript', covered: true, mainCovered: true },
                ],
                missing: ['go'],
                missingLanguages: [],
                niceCovered: [],
                niceMissing: [],
                requiredCovered: 1,
              },
            },
          ];
    await sql(
      `UPDATE public.job_matches SET checks = $2::jsonb WHERE id = $1`,
      [e.matchId, JSON.stringify(checks)],
    );
    return e;
  };

  const claim = async (c: pg.Client, id: string) => {
    await c.query(
      `UPDATE public.email_sends SET "dueAt" = now() - interval '1 second' WHERE id = $1`,
      [id],
    );
    return (
      await c.query<{ result: string; reason: string | null }>(
        `SELECT * FROM public.email_claim($1, true)`,
        [id],
      )
    ).rows[0];
  };

  it('email_hand_options: the addresses and profiles, with no rescue', async () => {
    for (const fit of ['location', 'stack'] as const) {
      const e = await seedFitBlocked(fit);
      const { data, error } = await e.user.client.rpc('email_hand_options', {
        p_job: e.role.jobId,
      });
      expect(error).toBeNull();
      expect(data).toMatchObject({
        addresses: ['Jobs@Acme.test'],
        title: 'Senior Backend Engineer',
        profiles: [{ id: e.profileId, hasResume: true }],
      });
    }
  });

  it('email_hand_send queues a hand row due 30 seconds later', async () => {
    const e = await seedFitBlocked();
    const r = await withSendingOn(async (c) => {
      const result = await handSend(c, e.user.id, sendArgs(e));
      const { rows } = await c.query<{ lag: number }>(
        `SELECT extract(epoch FROM "dueAt" - now())::float AS lag
           FROM public.email_sends WHERE "userId" = $1`,
        [e.user.id],
      );
      return { result, rows: await sendsOf(c, e.user.id), lag: rows[0]?.lag };
    });
    expect(r.result).toMatchObject({ ok: true });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      source: 'hand',
      status: 'pending',
      profileId: e.profileId,
      matchId: e.matchId,
    });
    expect(r.lag).toBeGreaterThan(29);
    expect(r.lag).toBeLessThanOrEqual(30.001);
  });

  it('email_hand_send after the automatic row was skipped location_unconfirmed (deploy case)', async () => {
    const e = await seedFitBlocked();
    const skipped = await seedSend(e, {
      to: e.address,
      ago: '1 hour',
      status: 'skipped',
      job: { jobId: e.role.jobId, postJobId: e.post.jobId },
    });
    await sql(
      `UPDATE public.email_sends SET reason = 'location_unconfirmed' WHERE id = $1`,
      [skipped],
    );
    const r = await withSendingOn((c) => handSend(c, e.user.id, sendArgs(e)));
    expect(r).toMatchObject({ ok: true });
  });

  it('a fitting qualified role that is not rescued: options raise, send is not_rescued', async () => {
    const e = await seedEmailable({ descriptionText: POST_TEXT });
    const options = await e.user.client.rpc('email_hand_options', {
      p_job: e.role.jobId,
    });
    expect(options.error).not.toBeNull();
    const r = await withSendingOn((c) => handSend(c, e.user.id, sendArgs(e)));
    expect(r).toEqual({ ok: false, reason: 'not_rescued' });
  });

  it('a decided fit-blocked role: group_decided (email_hand_block)', async () => {
    const e = await seedFitBlocked();
    await sql(
      `INSERT INTO public.job_decisions ("userId", "jobId", status) VALUES ($1, $2, 'applied')`,
      [e.user.id, e.role.jobId],
    );
    const r = await withSendingOn((c) => handSend(c, e.user.id, sendArgs(e)));
    expect(r).toEqual({ ok: false, reason: 'group_decided' });
  });

  it('the claim of its hand row: sending', async () => {
    const e = await seedFitBlocked();
    const r = await withSendingOn(async (c) => {
      const sent = await handSend(c, e.user.id, sendArgs(e));
      if (!sent.ok) throw new Error('send refused');
      return claim(c, sent.id);
    });
    expect(r).toEqual({ result: 'sending', reason: null });
  });

  it('its match rejected before the claim: skipped not_qualified', async () => {
    const e = await seedFitBlocked();
    const r = await withSendingOn(async (c) => {
      const sent = await handSend(c, e.user.id, sendArgs(e));
      if (!sent.ok) throw new Error('send refused');
      await c.query(
        `UPDATE public.job_matches SET outcome = 'rejected' WHERE id = $1`,
        [e.matchId],
      );
      return {
        claim: await claim(c, sent.id),
        row: (await sendsOf(c, e.user.id))[0],
      };
    });
    expect(r.claim).toEqual({ result: 'skipped', reason: 'not_qualified' });
    expect(r.row).toMatchObject({ status: 'skipped', reason: 'not_qualified' });
  });

  it('a rescued role whose rescue was undone: still not_rescued', async () => {
    const e = await seedRescuedRole();
    const r = await withSendingOn(async (c) => {
      const sent = await handSend(c, e.user.id, sendArgs(e));
      if (!sent.ok) throw new Error('send refused');
      await c.query(
        `UPDATE public.post_rescues SET "undoneAt" = now() WHERE "userId" = $1`,
        [e.user.id],
      );
      return claim(c, sent.id);
    });
    expect(r).toEqual({ result: 'skipped', reason: 'not_rescued' });
  });
});

describe('hand send of an approved unsure hiring role', () => {
  /**
   * A user's role whose post is hiring but unsure, sent to review on seniority; `approved`: the
   * user settled the review as qualified.
   */
  const seedUnsure = async (approved: boolean): Promise<Emailable> => {
    const e = await seedEmailable({ descriptionText: POST_TEXT });
    await sql(
      `UPDATE public.job_extractions SET "verdictConfidence" = 'unsure' WHERE id = $1`,
      [e.post.extractionId],
    );
    await sql(
      `UPDATE public.job_matches SET outcome = 'review', "reviewRule" = 'seniority',
              "reviewField" = 'seniority' WHERE id = $1`,
      [e.matchId],
    );
    if (approved) {
      const { error } = await e.user.client.from('match_reviews').insert({
        userId: e.user.id,
        profileId: e.profileId,
        matchId: e.matchId,
        jobId: e.role.jobId,
        choice: 'qualified',
        rule: 'seniority',
        field: 'seniority',
      });
      expect(error).toBeNull();
    }
    return e;
  };

  const claim = async (c: pg.Client, id: string) => {
    await c.query(
      `UPDATE public.email_sends SET "dueAt" = now() - interval '1 second' WHERE id = $1`,
      [id],
    );
    return (
      await c.query<{ result: string; reason: string | null }>(
        `SELECT * FROM public.email_claim($1, true)`,
        [id],
      )
    ).rows[0];
  };

  it('email_hand_unsure is true only for an approved unsure hiring role', async () => {
    const unsure = (e: Emailable) =>
      sql(`SELECT public.email_hand_unsure($1, $2) AS u`, [
        e.user.id,
        e.role.jobId,
      ]).then((r) => r.rows[0].u as boolean);
    const approved = await seedUnsure(true);
    expect(await unsure(approved)).toBe(true);
    expect(await unsure(await seedUnsure(false))).toBe(false);
    // A sure post is not unsure; a not_hiring one is not hiring.
    expect(await unsure(await seedEmailable())).toBe(false);
    await sql(
      `UPDATE public.job_extractions SET verdict = 'not_hiring' WHERE id = $1`,
      [approved.post.extractionId],
    );
    expect(await unsure(approved)).toBe(false);
  });

  it('email_hand_options is offered for an approved unsure role', async () => {
    const e = await seedUnsure(true);
    const { data, error } = await e.user.client.rpc('email_hand_options', {
      p_job: e.role.jobId,
    });
    expect(error).toBeNull();
    expect(data).toMatchObject({
      addresses: ['Jobs@Acme.test'],
      title: 'Senior Backend Engineer',
      profiles: [{ id: e.profileId, hasResume: true }],
    });
  });

  it('an approved unsure role can be sent by hand and its row is claimed', async () => {
    const e = await seedUnsure(true);
    const r = await withSendingOn(async (c) => {
      const sent = await handSend(c, e.user.id, sendArgs(e));
      if (!sent.ok) return { sent, claim: null };
      return { sent, claim: await claim(c, sent.id) };
    });
    expect(r.sent).toMatchObject({ ok: true });
    expect(r.claim).toEqual({ result: 'sending', reason: null });
  });

  it('an unapproved unsure role (still in review) is refused not_rescued', async () => {
    const e = await seedUnsure(false);
    const r = await withSendingOn((c) => handSend(c, e.user.id, sendArgs(e)));
    expect(r).toEqual({ ok: false, reason: 'not_rescued' });
  });
});

describe('retry after a skip', () => {
  const RETRY_REASONS = [
    'old_extraction',
    'sending_off',
    'paused',
    'no_gmail',
    'no_resume',
    'daily_cap',
    'address_today',
    'address_week',
    'too_old',
  ];

  /** A row of e's user's (or `by`'s) about e's role, `ago` before now. */
  const rowOn = (
    e: Emailable,
    opts: {
      ago: string;
      status: 'sent' | 'failed' | 'skipped' | 'cancelled';
      reason?: string | null;
      source?: 'auto' | 'hand';
      maybeSent?: boolean;
      by?: Emailable;
    },
  ) =>
    seedSend(opts.by ?? e, {
      to: e.address,
      ago: opts.ago,
      status: opts.status,
      reason: opts.reason ?? null,
      source: opts.source,
      maybeSent: opts.maybeSent,
      job: { jobId: e.role.jobId, postJobId: e.post.jobId },
    });

  const retry = (e: Emailable) =>
    sql(`SELECT public.email_hand_retry($1, $2) AS r`, [
      e.user.id,
      e.role.jobId,
    ]).then((r) => r.rows[0].r as boolean);

  /** The hand send's answer and e's user's hand pending rows after it. */
  const tryHandSend = (e: Emailable) =>
    withSendingOn(async (c) => {
      const sent = await handSend(c, e.user.id, sendArgs(e));
      const pending = (await sendsOf(c, e.user.id)).filter(
        (s) => s.source === 'hand' && s.status === 'pending',
      );
      return { sent, pending: pending.length };
    });

  it('no row of the role opens nothing', async () => {
    expect(
      await retry(await seedEmailable({ descriptionText: POST_TEXT })),
    ).toBe(false);
  });

  it('each retry reason reopens hand send: options load, the send is queued', async () => {
    for (const reason of RETRY_REASONS) {
      const e = await seedEmailable({ descriptionText: POST_TEXT });
      await rowOn(e, { ago: '1 hour', status: 'skipped', reason });
      expect(await retry(e), reason).toBe(true);
      const { data, error } = await e.user.client.rpc('email_hand_options', {
        p_job: e.role.jobId,
      });
      expect(error, reason).toBeNull();
      expect(data, reason).toMatchObject({ addresses: ['Jobs@Acme.test'] });
      const r = await tryHandSend(e);
      expect(r.sent, reason).toMatchObject({ ok: true });
      expect(r.pending, reason).toBe(1);
    }
  });

  it('a cancelled row reopens it, auto or hand', async () => {
    for (const source of ['auto', 'hand'] as const) {
      const e = await seedEmailable({ descriptionText: POST_TEXT });
      await rowOn(e, { ago: '1 hour', status: 'cancelled', source });
      expect(await retry(e), source).toBe(true);
      const r = await tryHandSend(e);
      expect(r.sent, source).toMatchObject({ ok: true });
      expect(r.pending, source).toBe(1);
    }
  });

  it('a job reason stays closed', async () => {
    for (const reason of [
      'blocked_address',
      'same_role',
      'group_decided',
      'covered',
    ]) {
      const e = await seedEmailable({ descriptionText: POST_TEXT });
      await rowOn(e, { ago: '1 hour', status: 'skipped', reason });
      expect(await retry(e), reason).toBe(false);
      const r = await tryHandSend(e);
      expect(r.sent, reason).toEqual({ ok: false, reason: 'not_rescued' });
      expect(r.pending, reason).toBe(0);
    }
  });

  it('the newest row decides', async () => {
    const closed = await seedEmailable({ descriptionText: POST_TEXT });
    await rowOn(closed, {
      ago: '2 hours',
      status: 'skipped',
      reason: 'old_extraction',
    });
    await rowOn(closed, {
      ago: '1 hour',
      status: 'skipped',
      reason: 'blocked_address',
    });
    expect(await retry(closed)).toBe(false);
    expect((await tryHandSend(closed)).sent).toEqual({
      ok: false,
      reason: 'not_rescued',
    });

    const open = await seedEmailable({ descriptionText: POST_TEXT });
    await rowOn(open, {
      ago: '2 hours',
      status: 'skipped',
      reason: 'blocked_address',
    });
    await rowOn(open, {
      ago: '1 hour',
      status: 'skipped',
      reason: 'old_extraction',
    });
    expect(await retry(open)).toBe(true);
    expect((await tryHandSend(open)).sent).toMatchObject({ ok: true });
  });

  it('a sent row after the skip closes it', async () => {
    const sent = await seedEmailable({ descriptionText: POST_TEXT });
    await rowOn(sent, {
      ago: '2 hours',
      status: 'skipped',
      reason: 'old_extraction',
    });
    await rowOn(sent, { ago: '1 hour', status: 'sent', source: 'hand' });
    expect(await retry(sent)).toBe(false);
    const a = await tryHandSend(sent);
    expect(a.sent.ok).toBe(false);
    expect(['not_rescued', 'role_emailed']).toContain(
      (a.sent as { reason: string }).reason,
    );
    expect(a.pending).toBe(0);

    // A maybe-sent failure never reopens, even under a newer retry skip.
    const maybe = await seedEmailable({ descriptionText: POST_TEXT });
    await rowOn(maybe, { ago: '2 hours', status: 'failed', maybeSent: true });
    await rowOn(maybe, {
      ago: '1 hour',
      status: 'skipped',
      reason: 'old_extraction',
    });
    expect(await retry(maybe)).toBe(false);
    const b = await tryHandSend(maybe);
    expect(b.sent.ok).toBe(false);
    expect(['not_rescued', 'role_emailed']).toContain(
      (b.sent as { reason: string }).reason,
    );
    expect(b.pending).toBe(0);
  });

  it("another user's skipped row opens nothing", async () => {
    const e = await seedEmailable({ descriptionText: POST_TEXT });
    const other = await seedEmailable();
    await rowOn(e, {
      ago: '1 hour',
      status: 'skipped',
      reason: 'old_extraction',
      by: other,
    });
    expect(await retry(e)).toBe(false);
    const r = await tryHandSend(e);
    expect(r.sent).toEqual({ ok: false, reason: 'not_rescued' });
    expect(r.pending).toBe(0);
  });
});

describe('warnings', () => {
  const ALL = ['covered', 'same_role', 'address_today', 'address_week'];

  const claim = async (c: pg.Client, id: string) => {
    await c.query(
      `UPDATE public.email_sends
          SET "dueAt" = now() - interval '1 second',
              "draftedAt" = CASE WHEN source = 'auto' THEN now() ELSE "draftedAt" END
        WHERE id = $1`,
      [id],
    );
    return (
      await c.query<{ result: string; reason: string | null }>(
        `SELECT * FROM public.email_claim($1, true)`,
        [id],
      )
    ).rows[0];
  };
  const recordSent = (c: pg.Client, id: string) =>
    c.query(
      `SELECT public.email_record_sent($1, 's', 'b', 'f.pdf', 'm', 't', NULL)`,
      [id],
    );
  const confirmedOf = async (c: pg.Client, id: string) =>
    (
      await c.query<{ confirmed: string[] }>(
        `SELECT confirmed FROM public.email_sends WHERE id = $1`,
        [id],
      )
    ).rows[0].confirmed;

  /** e's qualified role with a sibling of the post; a sent sibling row covers the role. */
  const seedCoveredRole = async () => {
    const e = await seedEmailable({
      siblings: ['two'],
      descriptionText: POST_TEXT,
    });
    const covering = await seedSend(e, {
      to: e.address,
      ago: '1 hour',
      title: 'Backend Engineer',
      job: { jobId: e.siblings[0].jobId, postJobId: e.post.jobId },
    });
    return { e, covering };
  };

  it('a covered sibling: options load, send answers covered as a warning with the covering email, inserts nothing', async () => {
    const { e, covering } = await seedCoveredRole();
    const options = await e.user.client.rpc('email_hand_options', {
      p_job: e.role.jobId,
    });
    expect(options.error).toBeNull();
    const r = await withSendingOn(async (c) => ({
      result: await handSend(c, e.user.id, sendArgs(e)),
      hand: (await sendsOf(c, e.user.id)).filter((x) => x.source === 'hand'),
    }));
    expect(r.result).toEqual({
      ok: false,
      reason: 'covered',
      warning: true,
      warnings: [
        {
          code: 'covered',
          covering: expect.objectContaining({
            id: covering,
            kind: 'sibling',
            status: 'sent',
            jobId: e.siblings[0].jobId,
          }),
        },
      ],
    });
    expect(r.hand).toEqual([]);
  });

  it('confirmed covered: queued, with confirmed {covered}', async () => {
    const { e } = await seedCoveredRole();
    const r = await withSendingOn(async (c) => {
      const result = await handSend(c, e.user.id, {
        ...sendArgs(e),
        confirm: ['covered'],
      });
      if (!result.ok) throw new Error(`refused ${result.reason}`);
      return { result, confirmed: await confirmedOf(c, result.id) };
    });
    expect(r.result.ok).toBe(true);
    expect(r.confirmed).toEqual(['covered']);
  });

  it('a queued email to the address: address_today and same_role are warnings (case 4)', async () => {
    // A pending hand row to the address about the same title on another post: it covers the
    // role (a copy), and every count leaves the covering row out.
    const e = await seedEmailable({ descriptionText: POST_TEXT });
    const post = await seedPost({
      verdict: 'hiring',
      roles: [
        {
          roleKey: 'copy',
          email: e.address,
          title: 'Senior Backend Engineer',
        },
      ],
    });
    const copy = await seedPostRole(post, 'copy');
    const queued = await seedSend(e, {
      to: e.address,
      ago: '1 minute',
      status: 'pending',
      source: 'hand',
      title: 'Senior Backend Engineer',
      job: { jobId: copy.jobId, postJobId: post.jobId },
    });
    const r = await withSendingOn((c) => handSend(c, e.user.id, sendArgs(e)));
    expect(r).toEqual({
      ok: false,
      reason: 'covered',
      warning: true,
      warnings: [
        {
          code: 'covered',
          covering: expect.objectContaining({ id: queued, status: 'queued' }),
        },
      ],
    });

    // A pending row about another title: address_today.
    const f = await seedRescuedRole();
    await seedSend(f, {
      to: f.address,
      ago: '1 minute',
      status: 'pending',
      title: 'Data Plumber',
    });
    const s = await withSendingOn((c) => handSend(c, f.user.id, sendArgs(f)));
    expect(s).toEqual({
      ok: false,
      reason: 'address_today',
      warning: true,
      warnings: [{ code: 'address_today', at: expect.any(String) }],
    });
  });

  it('address_week and same_role confirmed together send', async () => {
    const e = await seedRescuedRole();
    // The same title 2 days ago (created 9 days before the role was posted: not a copy).
    await seedSend(e, {
      to: e.address,
      ago: '2 days',
      createdAgo: '9 days',
      title: 'Sr. Backend Eng',
    });
    for (let i = 0; i < 4; i++) {
      await seedSend(e, {
        to: e.address,
        ago: `${3 + i} days`,
        title: `Plumber ${i}`,
      });
    }
    const r = await withSendingOn(async (c) => {
      const none = await handSend(c, e.user.id, sendArgs(e));
      const one = await handSend(c, e.user.id, {
        ...sendArgs(e),
        confirm: ['same_role'],
      });
      const both = await handSend(c, e.user.id, {
        ...sendArgs(e),
        confirm: ['address_week', 'same_role'],
      });
      return {
        none,
        one,
        both,
        confirmed: both.ok ? await confirmedOf(c, both.id) : null,
      };
    });
    expect(r.none).toEqual({
      ok: false,
      reason: 'same_role',
      warning: true,
      warnings: [
        { code: 'same_role', at: expect.any(String) },
        { code: 'address_week' },
      ],
    });
    expect(r.one).toEqual({
      ok: false,
      reason: 'address_week',
      warning: true,
      warnings: [{ code: 'address_week' }],
    });
    expect(r.both).toMatchObject({ ok: true });
    expect(r.confirmed).toEqual(['address_week', 'same_role']);
  });

  it('hard refusals stay refusals whatever is confirmed', async () => {
    const e = await seedRescuedRole();
    const send = (set: string, params: unknown[]) =>
      withSendingOn(async (c) => {
        await c.query(set, params);
        return handSend(c, e.user.id, { ...sendArgs(e), confirm: ALL });
      });
    expect(
      await send(
        `INSERT INTO public.blocked_addresses ("userId", address) VALUES ($1, 'jobs@acme.test')`,
        [e.user.id],
      ),
    ).toEqual({ ok: false, reason: 'blocked_address' });
    await seedSend(e, { to: 'someone@else.test', ago: '1 hour' });
    expect(
      await send(
        `INSERT INTO public.email_settings ("userId", "dailyCap") VALUES ($1, 1)
           ON CONFLICT ("userId") DO UPDATE SET "dailyCap" = 1`,
        [e.user.id],
      ),
    ).toEqual({ ok: false, reason: 'daily_cap' });
    expect(
      await send(
        `INSERT INTO public.job_decisions ("userId", "jobId", status) VALUES ($1, $2, 'applied')`,
        [e.user.id, e.role.jobId],
      ),
    ).toEqual({ ok: false, reason: 'group_decided' });
  });

  it('p_confirm keeps only warning codes', async () => {
    const e = await seedRescuedRole();
    const confirmed = await withSendingOn(async (c) => {
      const r = await handSend(c, e.user.id, {
        ...sendArgs(e),
        confirm: ['covered', 'daily_cap', 'x', 'covered'],
      });
      if (!r.ok) throw new Error(`refused ${r.reason}`);
      return confirmedOf(c, r.id);
    });
    expect(confirmed).toEqual(['covered']);
  });

  /**
   * An automatic pending row of e's role, then a hand row of its rescued sibling, sent once the
   * covered warning (the automatic row) is confirmed.
   */
  const seedQueuedAndConfirmed = async (
    c: pg.Client,
    e: Emailable & { siblings: SeededJob[] },
  ) => {
    const auto = (
      await c.query<{ id: string }>(
        `SELECT public.email_enqueue_match($1) AS id`,
        [e.matchId],
      )
    ).rows[0].id;
    // Queued a minute before the hand send (one transaction here: now() is the same for both).
    await c.query(
      `UPDATE public.email_sends SET "createdAt" = now() - interval '1 minute' WHERE id = $1`,
      [auto],
    );
    const args = {
      job: e.siblings[0].jobId,
      address: e.address,
      title: 'Backend Engineer',
      profile: e.profileId,
    };
    const unconfirmed = await handSend(c, e.user.id, args);
    const hand = await handSend(c, e.user.id, {
      ...args,
      confirm: ['covered'],
    });
    if (!hand.ok) throw new Error(`refused ${hand.reason}`);
    return { auto, hand: hand.id, unconfirmed };
  };
  const seedSiblingRescued = async () => {
    const e = await seedEmailable({
      siblings: ['two'],
      descriptionText: POST_TEXT,
    });
    await seedMatchOn(e.user.id, e.profileId, e.siblings[0], {
      outcome: 'rejected',
    });
    await rescue(e.user.id, e.siblings[0].jobId, 'disqualified');
    return e;
  };

  it('a confirmed hand row and the queued email it was warned about both send', async () => {
    const e = await seedSiblingRescued();
    const r = await withSendingOn(async (c) => {
      const s = await seedQueuedAndConfirmed(c, e);
      const autoClaim = await claim(c, s.auto);
      await recordSent(c, s.auto);
      const handClaim = await claim(c, s.hand);
      return { ...s, autoClaim, handClaim };
    });
    expect(r.unconfirmed).toMatchObject({ reason: 'covered', warning: true });
    expect(r.autoClaim).toEqual({ result: 'sending', reason: null });
    expect(r.handClaim).toEqual({ result: 'sending', reason: null });

    // The reverse claim order also sends both.
    const f = await seedSiblingRescued();
    const v = await withSendingOn(async (c) => {
      const s = await seedQueuedAndConfirmed(c, f);
      const handClaim = await claim(c, s.hand);
      await recordSent(c, s.hand);
      const autoClaim = await claim(c, s.auto);
      return { handClaim, autoClaim };
    });
    expect(v.handClaim).toEqual({ result: 'sending', reason: null });
    expect(v.autoClaim).toEqual({ result: 'sending', reason: null });
  });

  it('an unconfirmed warning that appears by claim time skips the hand row', async () => {
    const e = await seedRescuedRole();
    const r = await withSendingOn(async (c) => {
      const sent = await handSend(c, e.user.id, sendArgs(e));
      if (!sent.ok) throw new Error(`refused ${sent.reason}`);
      const other = await seedPost({
        verdict: 'hiring',
        roles: [{ roleKey: 'other', email: e.address }],
      });
      const role = await seedPostRole(other, 'other');
      await c.query(
        `INSERT INTO public.email_sends
           ("userId", "profileId", "jobId", "postJobId", source, status, "toAddress", "toNormalized",
            "roleTitle", "titleKey", "claimedAt", "sentAt")
         VALUES ($1, $2, $3, $4, 'auto', 'sent', $5, public.normalize_email_address($5),
                 'Data Plumber', public.email_title_key('Data Plumber'), now(), now())`,
        [e.user.id, e.profileId, role.jobId, other.jobId, e.address],
      );
      return claim(c, sent.id);
    });
    expect(r).toEqual({ result: 'skipped', reason: 'address_today' });
  });
});

describe('hand send grants', () => {
  it('the client RPCs are for signed-in users; email_hand_block, email_hand_fit_blocked and email_hand_retry are engine-only', async () => {
    const fns = [
      ['email_hand_options(uuid)', true],
      ['email_hand_send(uuid, text, text, uuid, text[])', true],
      ['email_hand_cancel(uuid)', true],
      ['email_hand_block(uuid, uuid, text, uuid, text, text[], uuid)', false],
      ['email_hand_warnings(uuid, uuid, text, text, uuid)', false],
      ['email_hand_fit_blocked(uuid, uuid)', false],
      ['email_hand_retry(uuid, uuid)', false],
    ] as const;
    const rows = await withCatalog(async (c) => {
      const out: unknown[] = [];
      for (const [f] of fns) {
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
    expect(rows).toEqual(
      fns.map(([f, authed]) => ({
        f,
        definer: true,
        config: ['search_path=""'],
        authed,
        anon: false,
      })),
    );
  });

  it('the old signatures are gone', async () => {
    const { rows } = await sql(
      `SELECT to_regprocedure('public.email_hand_send(uuid, text, text, uuid)') AS send,
              to_regprocedure('public.email_hand_block(uuid, uuid, text, uuid, text)') AS block,
              to_regprocedure('public.email_same_role(text, text, text, text[], text, text, text, text[])') AS same`,
    );
    expect(rows[0]).toEqual({ send: null, block: null, same: null });
  });

  it('email_hand_warnings, email_hand_block and email_hand_retry are not callable by a signed-in user; email_hand_send with 5 arguments is', async () => {
    const e = await seedRescuedRole();
    for (const [fn, args] of [
      [
        'email_hand_warnings',
        {
          p_user: e.user.id,
          p_job: e.role.jobId,
          p_address: e.address,
          p_title: 'x',
          p_row: null,
        },
      ],
      [
        'email_hand_block',
        {
          p_user: e.user.id,
          p_job: e.role.jobId,
          p_address: e.address,
          p_profile: e.profileId,
          p_title: 'x',
          p_confirm: [],
          p_row: null,
        },
      ],
      ['email_hand_retry', { p_user: e.user.id, p_job: e.role.jobId }],
    ] as const) {
      const { error } = await e.user.client.rpc(fn as never, args as never);
      expect(error, fn).not.toBeNull();
    }
    const { error } = await e.user.client.rpc(
      'email_hand_send' as never,
      {
        p_job: e.role.jobId,
        p_address: 'nobody@nowhere.test',
        p_title: 'Senior Backend Engineer',
        p_profile: e.profileId,
        p_confirm: [],
      } as never,
    );
    expect(error).toBeNull();
  });
});
