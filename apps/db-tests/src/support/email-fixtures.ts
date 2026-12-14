import type pg from 'pg';
import {
  postDetail,
  publishProfile,
  seedMatchOn,
  seedPost,
  seedPostRole,
  seedProfile,
  type SeededJob,
} from './fixtures.js';
import { withCatalog } from './pg.js';
import { createTestUser, type TestUser } from './test-users.js';

/**
 * The extraction key seedPost writes on every post extraction (promptHash, schemaVersion,
 * extractionModel). email_runtime's gate fields equal it in withSendingOn, so a seeded post is
 * on the current extraction.
 */
export const SEEDED_POST_GATE = {
  gatePromptHash: 'test',
  gateSchemaVersion: 1,
  gateModel: 'test',
} as const;

/**
 * A match's checks that pass post_email_block's fit (email_send_fit): the location check
 * passes at tier 1, and the stack check passes with its one top-importance unit covered.
 */
export const SEND_FIT_CHECKS = [
  {
    rule: 'location',
    outcome: 'pass',
    jobValue: ['remote'],
    profileValue: ['remote'],
    reason: 'remote fits your locations',
    unsure: false,
    unsureField: null,
    // A pass is sent automatically only at tier 1 or 2.
    detail: { tier: 1, openings: [] },
  },
  {
    rule: 'stack',
    outcome: 'pass',
    jobValue: ['typescript'],
    profileValue: ['typescript'],
    reason: 'every main technology covered',
    unsure: false,
    unsureField: null,
    // A pass is sent automatically only when every main unit is covered.
    detail: {
      mains: [{ unit: 'typescript', covered: true, mainCovered: true }],
      missing: [],
      missingLanguages: [],
      niceCovered: [],
      niceMissing: [],
      requiredCovered: 1,
    },
  },
];

export type Runtime = {
  sendingOn: boolean;
  gatePromptHash: string | null;
  gateSchemaVersion: number | null;
  gateModel: string | null;
  /** An SQL expression, e.g. `now() - interval '1 day'`, or null. */
  firstOnAt: string | null;
};

/**
 * Runs `fn` on one connection inside a transaction where email_runtime is switched on (gate
 * fields equal to seeded posts', first on a day ago), then rolls back. email_runtime is one row
 * every spec file shares, so it is never committed switched on.
 */
export async function withSendingOn<T>(
  fn: (c: pg.Client) => Promise<T>,
  runtime: Partial<Runtime> = {},
): Promise<T> {
  const r: Runtime = {
    sendingOn: true,
    ...SEEDED_POST_GATE,
    firstOnAt: `now() - interval '1 day'`,
    ...runtime,
  };
  return withCatalog(async (c) => {
    await c.query('BEGIN');
    try {
      await c.query(
        `UPDATE public.email_runtime
            SET "sendingOn" = $1, "gatePromptHash" = $2, "gateSchemaVersion" = $3, "gateModel" = $4,
                "firstOnAt" = ${r.firstOnAt ?? 'NULL'}
          WHERE id = 1`,
        [r.sendingOn, r.gatePromptHash, r.gateSchemaVersion, r.gateModel],
      );
      return await fn(c);
    } finally {
      await c.query('ROLLBACK');
    }
  });
}

/** Inside a transaction: the rest of it runs as `userId`, signed in (auth.uid()). */
export async function actAs(c: pg.Client, userId: string): Promise<void> {
  await c.query(
    `SELECT set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)`,
    [JSON.stringify({ sub: userId, role: 'authenticated' }), userId],
  );
  await c.query('SET LOCAL ROLE authenticated');
}

/** userId's Gmail connection, connected a day ago and switched on then; replaces any. */
export async function connectGmail(
  userId: string,
  opts: {
    status?: 'connected' | 'revoked';
    /** SQL expressions. */
    expiresAt?: string;
    sendingSince?: string | null;
  } = {},
): Promise<void> {
  await withCatalog((c) =>
    c.query(
      `INSERT INTO public.gmail_connections
         ("userId", address, "refreshTokenCiphertext", scopes, "connectedAt", "expiresAt", status,
          "sendingSince", "createdAt", "updatedAt")
       VALUES ($1, 'me@gmail.test', 'not-a-token', '{}', now() - interval '1 day',
               ${opts.expiresAt ?? `now() + interval '6 days'`}, $2,
               ${opts.sendingSince === undefined ? `now() - interval '1 day'` : (opts.sendingSince ?? 'NULL')},
               now(), now())
       ON CONFLICT ("userId") DO UPDATE
         SET status = EXCLUDED.status, "expiresAt" = EXCLUDED."expiresAt",
             "sendingSince" = EXCLUDED."sendingSince"`,
      [userId, opts.status ?? 'connected'],
    ),
  );
}

/** Sets a role job's postedAt to an SQL expression (default: an hour ago). */
export async function postedAt(
  jobId: string,
  expression: string | null = `now() - interval '1 hour'`,
): Promise<void> {
  await withCatalog((c) =>
    c.query(
      `UPDATE public.normalized_jobs SET "postedAt" = ${expression ?? 'NULL'} WHERE id = $1`,
      [jobId],
    ),
  );
}

export type Emailable = {
  user: TestUser;
  profileId: string;
  post: SeededJob;
  role: SeededJob;
  matchId: string;
  /** The address the role states, as written. */
  address: string;
};

/**
 * A new user who can send: named, with a LinkedIn contact, a published profile with a resume and
 * post search on, and a Gmail connection switched on a day ago. Their qualified match, which fits
 * (SEND_FIT_CHECKS), on a fresh (posted an hour ago, first seen now) role, titled `title`, of a
 * sure hiring post stating `email`. With withSendingOn, post_email_block is null for it.
 */
export async function seedEmailable(
  opts: {
    email?: string;
    title?: string;
    /** More roles of the same post (no match on them). */
    siblings?: string[];
    /** The post's text (seedPost's default otherwise). */
    descriptionText?: string;
  } = {},
): Promise<Emailable & { siblings: SeededJob[] }> {
  const address = opts.email ?? 'jobs@acme.test';
  const user = await createTestUser();
  // Post search on: publish stamps its on-time, before the role below is first seen.
  const profileId = await seedProfile(user.id, { postSearch: true });
  await publishProfile(profileId);
  await withCatalog(async (c) => {
    await c.query(`UPDATE public.users SET name = 'Sam Sender' WHERE id = $1`, [
      user.id,
    ]);
    await c.query(
      `UPDATE public.profiles SET "resumeKey" = $2, "resumeFilename" = 'sam.pdf' WHERE id = $1`,
      [profileId, `${user.id}/${profileId}/resume.pdf`],
    );
    await c.query(
      `INSERT INTO public.contacts (id, "userId", kind, value, "isPrimary", "createdAt", "updatedAt")
       VALUES (gen_random_uuid(), $1, 'linkedin', 'https://www.linkedin.com/in/sam', true, now(), now())`,
      [user.id],
    );
  });
  await connectGmail(user.id);
  const siblingKeys = opts.siblings ?? [];
  const post = await seedPost({
    verdict: 'hiring',
    roles: [
      {
        roleKey: 'role',
        email: address,
        title: opts.title ?? 'Senior Backend Engineer',
      },
      ...siblingKeys.map((k) => ({ roleKey: k, email: address })),
    ],
    sources: [postDetail({ authorKey: 'profile:poster' })],
    descriptionText: opts.descriptionText,
  });
  const role = await seedPostRole(post, 'role');
  await postedAt(role.jobId);
  const siblings: SeededJob[] = [];
  for (const k of siblingKeys) {
    const s = await seedPostRole(post, k);
    await postedAt(s.jobId);
    siblings.push(s);
  }
  const matchId = await seedMatchOn(user.id, profileId, role, {
    outcome: 'qualified',
    checks: SEND_FIT_CHECKS,
  });
  return { user, profileId, post, role, matchId, address, siblings };
}

/**
 * An email_sends row of the user's, timed `ago` (an SQL interval) before now: sentAt for a
 * `sent` row, claimedAt otherwise; createdAt (and dueAt) `createdAgo` before now, `ago` by
 * default. Without `job` it is about a new role of a new post, whose same-role facts (title,
 * kind, seniority, stack) differ from seedEmailable's role.
 */
export async function seedSend(
  e: Pick<Emailable, 'user' | 'profileId'>,
  opts: {
    to: string;
    ago: string;
    /** createdAt's interval before now; `ago` by default. */
    createdAgo?: string;
    status?:
      | 'pending'
      | 'sending'
      | 'sent'
      | 'failed'
      | 'skipped'
      | 'held'
      | 'cancelled';
    maybeSent?: boolean;
    source?: 'auto' | 'hand';
    job?: { jobId: string; postJobId: string };
    title?: string;
    roleKind?: string | null;
    seniority?: string | null;
    mainStack?: string[];
    /** The warning codes a hand send confirmed. */
    confirmed?: string[];
    /** email_sends.reason (a skipped row's code, for example). */
    reason?: string | null;
  },
): Promise<string> {
  let job = opts.job;
  if (!job) {
    const post = await seedPost({
      verdict: 'hiring',
      roles: [{ roleKey: 'other', email: opts.to }],
    });
    const role = await seedPostRole(post, 'other');
    job = { jobId: role.jobId, postJobId: post.jobId };
  }
  const status = opts.status ?? 'sent';
  const title = opts.title ?? 'Frontend Dev';
  return withCatalog(async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.email_sends
         ("userId", "profileId", "jobId", "postJobId", source, status, "toAddress", "toNormalized",
          "roleTitle", "titleKey", "roleKind", seniority, "mainStack", "maybeSent",
          confirmed, reason, "claimedAt", "sentAt", "dueAt", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, public.normalize_email_address($7),
               $8, public.email_title_key($8), $9, $10, $11, $12, $14, $16,
               now() - $13::interval,
               CASE WHEN $6 = 'sent' THEN now() - $13::interval END,
               now() - $15::interval, now() - $15::interval, now())
       RETURNING id`,
      [
        e.user.id,
        e.profileId,
        job.jobId,
        job.postJobId,
        opts.source ?? 'auto',
        status,
        opts.to,
        title,
        opts.roleKind === undefined ? 'frontend_engineer' : opts.roleKind,
        opts.seniority === undefined ? 'junior' : opts.seniority,
        opts.mainStack ?? ['react'],
        opts.maybeSent ?? false,
        opts.ago,
        opts.confirmed ?? [],
        opts.createdAgo ?? opts.ago,
        opts.reason ?? null,
      ],
    );
    return rows[0].id;
  });
}

/** The block code, post_email_pending and email_block_is_hold of the code, on connection c. */
export async function blockOn(
  c: pg.Client,
  userId: string,
  jobId: string,
): Promise<{ block: string | null; pending: boolean; hold: boolean | null }> {
  const { rows } = await c.query<{
    block: string | null;
    pending: boolean;
    hold: boolean | null;
  }>(
    `SELECT b.block, public.post_email_pending($1, $2) AS pending,
            public.email_block_is_hold(b.block) AS hold
       FROM (SELECT public.post_email_block($1, $2) AS block) b`,
    [userId, jobId],
  );
  return rows[0];
}
