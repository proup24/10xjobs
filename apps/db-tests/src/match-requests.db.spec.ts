import {
  JOB_FACT_INPUT_COLUMNS,
  MATCH_WINDOW_DAYS,
} from '@xjobs/database/matches';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import {
  cleanupDetailedJobs,
  postDetail,
  publishProfile,
  seedDetailedJob,
  seedPost,
  seedPostRole,
  seedProfile,
  seedSkill,
  type SeededJob,
} from './support/fixtures.js';
import { withCatalog } from './support/pg.js';
import {
  cleanupTestUsers,
  createTestUser,
  type TestUser,
} from './support/test-users.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms);
const ahead = (ms: number) => new Date(Date.now() + ms);

// Users first: their rows point at the seeded jobs.
afterAll(async () => {
  await cleanupTestUsers();
  await cleanupDetailedJobs();
});

/** Updates a job as the catalog role; jsonb values go in as text. */
async function update(
  client: pg.Client,
  jobId: string,
  values: Record<string, unknown>,
) {
  const columns = Object.keys(values);
  await client.query(
    `UPDATE public.normalized_jobs
        SET ${columns.map((c, i) => `"${c}" = $${i + 2}`).join(', ')}
      WHERE id = $1`,
    [jobId, ...Object.values(values)],
  );
}

const set = (jobId: string, values: Record<string, unknown>) =>
  withCatalog((client) => update(client, jobId, values));

const counterOf = (jobId: string): Promise<number> =>
  withCatalog(async (client) => {
    const { rows } = await client.query(
      `SELECT "factsInputVersion" AS v FROM public.normalized_jobs WHERE id = $1`,
      [jobId],
    );
    return rows[0].v;
  });

const linesOf = (target: string) =>
  withCatalog(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM public.match_requests WHERE target = $1`,
      [target],
    );
    return rows;
  });

const clearLines = (target: string) =>
  withCatalog((client) =>
    client.query(`DELETE FROM public.match_requests WHERE target = $1`, [
      target,
    ]),
  );

const line = (reason: string, seq = 1) =>
  expect.objectContaining({ kind: 'job', reason, seq, force: false });

/** A job in the matched set, with no line yet. */
async function seedMatchableJob(): Promise<SeededJob> {
  const job = await seedDetailedJob({ channels: [], noFacts: true });
  await set(job.jobId, { currentExtractionId: job.extractionId });
  await clearLines(job.jobId);
  return job;
}

describe('the job input counter and its match request', () => {
  const changed: Record<(typeof JOB_FACT_INPUT_COLUMNS)[number], unknown> = {
    workplaceType: 'hybrid',
    countryCode: 'FR',
    regionCode: 'EMEA',
    city: 'Lyon',
    geoId: '101240143',
    location: 'Lyon, France',
    salaryMin: 71000,
    salaryMax: 91000,
    salaryCurrency: 'USD',
    salaryPeriod: 'month',
    salaryProvidedByEmployer: true,
    experienceLevel: 'mid',
    contractType: 'contract',
    descriptionText: 'Build other services.',
  };

  it.each(JOB_FACT_INPUT_COLUMNS)(
    'raises the counter for %s',
    async (column) => {
      const { jobId } = await seedMatchableJob();
      const before = await counterOf(jobId);

      await set(jobId, { [column]: changed[column] });

      expect(await counterOf(jobId)).toBe(before + 1);
      expect(await linesOf(jobId)).toEqual([line('job_changed')]);
    },
  );

  it('leaves a statement that raises the counter itself as it is', async () => {
    const { jobId } = await seedMatchableJob();
    const before = await counterOf(jobId);

    await set(jobId, { factsInputVersion: before + 1, city: 'Lyon' });

    expect(await counterOf(jobId)).toBe(before + 1);
    expect(await linesOf(jobId)).toEqual([line('job_changed')]);
  });

  it('the input trigger lists every input column and only those', async () => {
    const columns = await withCatalog(async (client) => {
      const { rows } = await client.query(
        `SELECT a.attname FROM pg_trigger t
           JOIN pg_attribute a ON a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr)
          WHERE t.tgname = 'normalized_jobs_input_version'`,
      );
      return rows.map((r) => r.attname as string);
    });

    expect([...columns].sort()).toEqual(
      [
        ...JOB_FACT_INPUT_COLUMNS,
        'places',
        'expiresAt',
        'factsInputVersion',
      ].sort(),
    );
  });

  it('an update naming an input with the same value leaves the counter', async () => {
    const { jobId } = await seedMatchableJob();
    const city = await withCatalog(async (client) => {
      const { rows } = await client.query(
        `SELECT city FROM public.normalized_jobs WHERE id = $1`,
        [jobId],
      );
      return rows[0].city;
    });
    const before = await counterOf(jobId);

    await set(jobId, { city });

    expect(await counterOf(jobId)).toBe(before);
    expect(await linesOf(jobId)).toEqual([]);
  });

  it('an ordinary sighting writes nothing', async () => {
    const { jobId } = await seedMatchableJob();
    await set(jobId, { expiresAt: ahead(DAY) });
    const before = await counterOf(jobId);

    await set(jobId, {
      lastSeenAt: new Date(),
      updatedAt: new Date(),
      title: 'Senior Backend Engineer',
      companyName: 'Acme Inc',
      applicantCount: 42,
      postedAt: ago(HOUR),
      expiresAt: ahead(2 * DAY),
    });

    expect(await counterOf(jobId)).toBe(before);
    expect(await linesOf(jobId)).toEqual([]);
  });

  it('new dates and links in places write nothing; a new place does', async () => {
    const entry = {
      channel: 'LINKEDIN_JOB_BOARD',
      countryCode: 'FR',
      city: 'Paris',
      closed: false,
      applyUrl: 'https://acme.example/apply',
      postingUrl: 'https://acme.example/job',
      postedAt: '2026-11-01T00:00:00Z',
      firstSeenAt: '2026-11-01T00:00:00Z',
    };
    const { jobId } = await seedMatchableJob();
    let places: object[] = [entry];
    const setPlaces = async (next: object[]) => {
      places = next;
      await set(jobId, { places: JSON.stringify(places) });
    };
    await setPlaces(places);
    await clearLines(jobId);
    const before = await counterOf(jobId);

    await setPlaces([
      {
        ...entry,
        postedAt: '2026-11-02T00:00:00Z',
        firstSeenAt: '2026-11-02T00:00:00Z',
        applyUrl: 'https://acme.example/apply-2',
        postingUrl: 'https://acme.example/job-2',
      },
    ]);
    expect(await counterOf(jobId)).toBe(before);
    expect(await linesOf(jobId)).toEqual([]);

    const changes = [
      [{ ...entry, countryCode: 'DE' }],
      [{ ...entry, countryCode: 'DE', closed: true }],
      [
        { ...entry, countryCode: 'DE', closed: true },
        { ...entry, city: 'Lyon' },
      ],
    ];
    for (const [i, next] of changes.entries()) {
      await clearLines(jobId);
      await setPlaces(next);
      expect(await counterOf(jobId)).toBe(before + i + 1);
      expect(await linesOf(jobId)).toEqual([line('job_changed')]);
    }
  });

  it.each([
    ['to tomorrow', () => ahead(DAY)],
    ['to no expiry', () => null],
  ])(
    'an expired listing extended %s raises the counter and writes a line',
    async (_, expiresAt) => {
      const { jobId } = await seedMatchableJob();
      await set(jobId, { expiresAt: ago(DAY) });
      expect(await linesOf(jobId)).toEqual([]);
      const before = await counterOf(jobId);

      await set(jobId, { expiresAt: expiresAt() });

      expect(await counterOf(jobId)).toBe(before + 1);
      expect(await linesOf(jobId)).toEqual([line('job_ready')]);
    },
  );

  it('a new extraction writes a line without raising the counter', async () => {
    const { jobId } = await seedMatchableJob();
    const other = await seedMatchableJob();
    const before = await counterOf(jobId);

    await set(jobId, { currentExtractionId: other.extractionId });

    expect(await counterOf(jobId)).toBe(before);
    expect(await linesOf(jobId)).toEqual([line('job_ready')]);
  });

  it('a job inserted into the set writes a line', async () => {
    const { extractionId } = await seedMatchableJob();
    const id = await withCatalog(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO public.normalized_jobs
           (id, "jobKey", kind, status, "postingUrl", closed, "fieldSources",
            "firstSeenAt", "lastSeenAt", "normalizerVersion",
            "processingStatus", "currentExtractionId")
         VALUES (gen_random_uuid(), 'test:' || gen_random_uuid(), 'job', 'active',
            'https://example.test/job', false, '{}', now(), now(), 1,
            'processed', $1)
         RETURNING id`,
        [extractionId],
      );
      return rows[0].id as string;
    });
    try {
      expect(await linesOf(id)).toEqual([line('job_ready')]);
    } finally {
      await withCatalog((client) =>
        client.query(`DELETE FROM public.normalized_jobs WHERE id = $1`, [id]),
      );
    }
  });

  describe('a job that comes back writes a line', () => {
    let survivor: SeededJob;
    beforeAll(async () => {
      survivor = await seedMatchableJob();
    });

    const lastSeen = (at: Date) => ({ firstSeenAt: at, lastSeenAt: at });
    it.each([
      ['last seen 8 days ago', () => lastSeen(ago(8 * DAY)), lastSeen],
      ['closed', () => ({ closed: true }), () => ({ closed: false })],
      [
        'merged',
        () => ({ status: 'merged', mergedIntoId: survivor.jobId }),
        () => ({ status: 'active', mergedIntoId: null }),
      ],
      [
        'archived',
        () => ({ processingStatus: 'archived' }),
        () => ({ processingStatus: 'processed' }),
      ],
      [
        'pending',
        () => ({ processingStatus: 'pending' }),
        () => ({ processingStatus: 'processed' }),
      ],
    ])('from %s', async (_, leave, back) => {
      const { jobId } = await seedMatchableJob();
      await set(jobId, leave());
      expect(await linesOf(jobId)).toEqual([]);

      await set(jobId, back(new Date()));

      expect(await linesOf(jobId)).toEqual([line('job_ready')]);
    });
  });

  it.each([
    ['pending', { processingStatus: 'pending' }],
    [
      'last seen 8 days ago',
      { firstSeenAt: ago(8 * DAY), lastSeenAt: ago(8 * DAY) },
    ],
    ['a post', { kind: 'post' }],
    ['without an extraction', { currentExtractionId: null }],
  ])('a job outside the set (%s) writes no line', async (_, outside) => {
    const { jobId } = await seedMatchableJob();
    await set(jobId, outside);
    const before = await counterOf(jobId);

    await set(jobId, { location: 'Lyon, France' });

    expect(await counterOf(jobId)).toBe(before + 1);
    expect(await linesOf(jobId)).toEqual([]);
  });

  it('a post role in the set writes a line', async () => {
    const post = await seedPost({ verdict: 'hiring' });
    const role = await seedPostRole(post, 'backend');
    await set(role.jobId, { currentExtractionId: role.extractionId });
    await clearLines(role.jobId);

    await set(role.jobId, { location: 'Lyon, France' });

    expect(await linesOf(role.jobId)).toEqual([line('job_changed')]);
  });

  it('a scalar entry in places is compared as it is', async () => {
    const { jobId } = await seedMatchableJob();
    const entry = { countryCode: 'FR', postedAt: '2026-11-01T00:00:00Z' };
    await set(jobId, { places: JSON.stringify(['Paris', entry]) });
    await clearLines(jobId);
    const before = await counterOf(jobId);

    await set(jobId, {
      places: JSON.stringify([
        'Paris',
        { ...entry, postedAt: '2026-11-02T00:00:00Z' },
      ]),
    });
    expect(await counterOf(jobId)).toBe(before);
    expect(await linesOf(jobId)).toEqual([]);

    await set(jobId, { places: JSON.stringify(['Lyon', entry]) });
    expect(await counterOf(jobId)).toBe(before + 1);
    expect(await linesOf(jobId)).toEqual([line('job_changed')]);
  });

  it('several updates in one transaction leave one line', async () => {
    const { jobId } = await seedMatchableJob();

    await withCatalog(async (client) => {
      await client.query('BEGIN');
      for (const location of ['Lyon', 'Paris', 'Lille'])
        await update(client, jobId, { location });
      await client.query('COMMIT');
    });

    expect(await linesOf(jobId)).toEqual([line('job_changed', 3)]);
  });

  it('deleting the job deletes its line', async () => {
    const { jobId } = await seedMatchableJob();
    await set(jobId, { location: 'Lyon' });
    expect(await linesOf(jobId)).toHaveLength(1);

    // Extractions restrict a job's delete, so they go first, as data retention does.
    await withCatalog(async (client) => {
      await client.query(
        `DELETE FROM public.job_extractions WHERE "jobId" = $1`,
        [jobId],
      );
      await client.query(`DELETE FROM public.normalized_jobs WHERE id = $1`, [
        jobId,
      ]);
    });

    expect(await linesOf(jobId)).toEqual([]);
  });

  it.each([
    ['inside', -HOUR, true],
    ['outside', HOUR, false],
  ])('the window matches MATCH_WINDOW_DAYS (%s)', async (_, offset, inSet) => {
    const { jobId } = await seedMatchableJob();
    const at = ago(MATCH_WINDOW_DAYS * DAY + offset);
    await set(jobId, { firstSeenAt: at, lastSeenAt: at });

    const { rows } = await withCatalog((client) =>
      client.query(
        `SELECT public.job_in_match_set(j) AS "inSet"
           FROM public.normalized_jobs j WHERE id = $1`,
        [jobId],
      ),
    );

    expect(rows).toEqual([{ inSet }]);
  });
});

describe('request_match', () => {
  const ask = (
    kind: string,
    target: string | null,
    reason: string,
    priority: number,
    force: boolean,
  ) =>
    withCatalog((client) =>
      client.query(`SELECT public.request_match($1, $2, $3, $4, $5)`, [
        kind,
        target,
        reason,
        priority,
        force,
      ]),
    );

  beforeEach(() => clearLines('all'));
  afterAll(() => clearLines('all'));

  it('asking again clears a failure and keeps force and the urgent priority', async () => {
    const { jobId } = await seedMatchableJob();
    await ask('job', jobId, 'first', 0, true);
    await withCatalog((client) =>
      client.query(
        `UPDATE public.match_requests
            SET "failedAt" = now(), attempts = 5, "lastError" = 'boom',
                "notBefore" = now(), "claimedUntil" = now()
          WHERE target = $1`,
        [jobId],
      ),
    );

    await ask('job', jobId, 'again', 1, false);

    expect(await linesOf(jobId)).toEqual([
      expect.objectContaining({
        jobId,
        profileId: null,
        reason: 'again',
        seq: 2,
        force: true,
        priority: 0,
        attempts: 0,
        lastError: null,
        notBefore: null,
        failedAt: null,
        // A running claim is not taken over.
        claimedUntil: expect.any(Date),
      }),
    ]);
  });

  it('asking again moves an expanded line to the front', async () => {
    const { jobId } = await seedMatchableJob();
    await ask('job', jobId, 'first', 1, false);
    await withCatalog((client) =>
      client.query(
        `UPDATE public.match_requests SET "position" = 40 WHERE target = $1`,
        [jobId],
      ),
    );

    await ask('job', jobId, 'x', 0, false);

    expect(await linesOf(jobId)).toEqual([
      expect.objectContaining({ priority: 0, position: 0, seq: 2 }),
    ]);
  });

  it('asking again leaves a running claim alone', async () => {
    const { jobId } = await seedMatchableJob();
    await ask('job', jobId, 'first', 0, false);
    const claimedUntil = ahead(HOUR);
    await withCatalog((client) =>
      client.query(
        `UPDATE public.match_requests SET "claimedUntil" = $2 WHERE target = $1`,
        [jobId, claimedUntil],
      ),
    );

    await ask('job', jobId, 'again', 0, false);

    expect(await linesOf(jobId)).toEqual([
      expect.objectContaining({ claimedUntil, seq: 2 }),
    ]);
  });

  it('writes the line for everything under the target "all"', async () => {
    await ask('all', null, 'first', 1, false);
    await ask('all', null, 'again', 0, true);

    expect(await linesOf('all')).toEqual([
      expect.objectContaining({
        kind: 'all',
        jobId: null,
        profileId: null,
        seq: 2,
        priority: 0,
        force: true,
      }),
    ]);
  });
});

const clearAll = (targets: string[]) =>
  withCatalog((client) =>
    client.query(`DELETE FROM public.match_requests WHERE target = ANY ($1)`, [
      targets,
    ]),
  );

/** The lines of the targets, `profile` before `searches`. */
const linesFor = (...targets: string[]) =>
  withCatalog(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM public.match_requests WHERE target = ANY ($1)
        ORDER BY array_position($1::text[], target), kind`,
      [targets],
    );
    return rows;
  });

const asked = (kind: string, target: string, reason?: string) =>
  expect.objectContaining({
    kind,
    target,
    profileId: target,
    priority: 0,
    force: false,
    ...(reason === undefined ? {} : { reason }),
  });

const both = (profileId: string, reason?: string) => [
  asked('profile', profileId, reason),
  asked('searches', profileId, reason),
];

async function ok(write: PromiseLike<{ error: unknown }>): Promise<void> {
  expect((await write).error).toBeNull();
}

/** A user with two published profiles and a draft, one skill each, and no lines yet. */
async function seedOwner() {
  const user = await createTestUser();
  const ids: string[] = [];
  const skills: string[] = [];
  for (let i = 0; i < 3; i++) {
    const id = await seedProfile(user.id);
    skills.push(await seedSkill(user.id, id));
    ids.push(id);
  }
  const [first, second, draft] = ids as [string, string, string];
  await publishProfile(first);
  await publishProfile(second);
  await clearAll(ids);
  return { user, first, second, draft, skills };
}

/** A save through the web app's client, which cannot touch match_requests. */
const saveProfile = (
  user: TestUser,
  profileId: string,
  values: Record<string, unknown>,
) => ok(user.client.from('profiles').update(values).eq('id', profileId));

const saveUser = (user: TestUser, values: Record<string, unknown>) =>
  ok(user.client.from('users').update(values).eq('id', user.id));

describe('match requests for profile and user changes', () => {
  it("a user's own edit of a published profile writes profile and searches", async () => {
    const { user, first, second, draft } = await seedOwner();

    await saveProfile(user, first, { yearsOfExperience: 11 });

    expect(await linesFor(first, second, draft)).toEqual(
      both(first, 'profile_changed'),
    );
  });

  it.each<[string, (o: Awaited<ReturnType<typeof seedOwner>>) => unknown]>([
    [
      'a residence country',
      ({ user }) => saveUser(user, { residenceCountry: 'ES' }),
    ],
    [
      'a sponsorship answer',
      ({ user }) => saveUser(user, { acceptsSponsorship: true }),
    ],
    [
      'a work authorization',
      ({ user }) =>
        ok(
          user.client.from('work_authorizations').insert({
            id: randomUUID(),
            userId: user.id,
            kind: 'work-permit',
            place: 'FR',
          }),
        ),
    ],
  ])('%s writes both for every published profile', async (_, change) => {
    const owner = await seedOwner();
    const { first, second, draft } = owner;

    await change(owner);

    expect(await linesFor(first, second, draft)).toEqual([
      ...both(first),
      ...both(second),
    ]);
  });

  it('a skill change writes both for its profile', async () => {
    const { user, first, second, draft, skills } = await seedOwner();

    await ok(
      user.client
        .from('profile_skills')
        .update({ isMain: false })
        .eq('id', skills[0] as string),
    );

    expect(await linesFor(first, second, draft)).toEqual(
      both(first, 'profile_changed'),
    );
  });

  it('a draft edit writes nothing', async () => {
    const { user, draft } = await seedOwner();

    await saveProfile(user, draft, { yearsOfExperience: 11 });

    expect(await linesFor(draft)).toEqual([]);
  });

  it('publishing writes both', async () => {
    const { draft } = await seedOwner();

    await publishProfile(draft);

    expect(await linesFor(draft)).toEqual(both(draft, 'profile_published'));
  });

  it('a profile inserted as published writes both', async () => {
    const user = await createTestUser();

    const id = await seedProfile(user.id, {
      state: 'published',
      publishedAt: new Date().toISOString(),
    });

    expect(await linesFor(id)).toEqual(both(id, 'profile_published'));
  });

  it('blocking and unblocking an author writes profile only', async () => {
    const { user, first, second, draft } = await seedOwner();
    const authorKey = `profile:${randomUUID()}`;
    const profileOnly = [
      asked('profile', first, 'eligibility_changed'),
      asked('profile', second, 'eligibility_changed'),
    ];

    await ok(
      user.client
        .from('blocked_authors')
        .insert({ id: randomUUID(), userId: user.id, authorKey }),
    );
    expect(await linesFor(first, second, draft)).toEqual(profileOnly);

    await clearAll([first, second]);
    await ok(
      user.client.from('blocked_authors').delete().eq('authorKey', authorKey),
    );
    expect(await linesFor(first, second, draft)).toEqual(profileOnly);
  });

  it("another user's profile gets nothing", async () => {
    const { user, first } = await seedOwner();
    const other = await seedOwner();

    await saveProfile(user, first, { yearsOfExperience: 11 });
    await saveUser(user, { residenceCountry: 'ES' });

    expect(await linesFor(other.first, other.second)).toEqual([]);
  });

  // The engine writes searchesVersion and the switches; users have no grant on them.
  const engine = (profileId: string, values: Record<string, unknown>) =>
    ok(admin().from('profiles').update(values).eq('id', profileId));

  const versionOf = async (profileId: string): Promise<number> => {
    const { data, error } = await admin()
      .from('profiles')
      .select('matchVersion')
      .eq('id', profileId)
      .single();
    expect(error).toBeNull();
    return (data as { matchVersion: number }).matchVersion;
  };

  it('searches falling behind writes searches', async () => {
    const { user, first } = await seedOwner();
    await saveProfile(user, first, { yearsOfExperience: 11 });
    const version = await versionOf(first);
    await engine(first, { searchesVersion: version });

    for (const searchesVersion of [version - 1, null]) {
      await clearAll([first]);
      await engine(first, { searchesVersion });
      expect(await linesFor(first)).toEqual([
        asked('searches', first, 'searches_behind'),
      ]);
    }
  });

  it('searches catching up, and a switch change on a current profile, write nothing', async () => {
    const { user, first } = await seedOwner();
    await saveProfile(user, first, { yearsOfExperience: 11 });
    await clearAll([first]);

    await engine(first, { searchesVersion: await versionOf(first) });
    await engine(first, { postSearch: true });

    expect(await linesFor(first)).toEqual([]);
  });

  it('a user with published profiles can still be deleted', async () => {
    const { user } = await seedOwner();
    await ok(
      user.client.from('work_authorizations').insert({
        id: randomUUID(),
        userId: user.id,
        kind: 'work-permit',
        place: 'FR',
      }),
    );

    await ok(admin().auth.admin.deleteUser(user.id));
  });
});

describe('match requests for a post’s roles', () => {
  const source = postDetail({ authorKey: 'profile:someone' });
  const other = postDetail({ authorKey: 'company:acme' });
  const sourcesOf = (...sources: object[]) => ({
    postSources: JSON.stringify({ sources }),
  });

  /** A processed post with two roles in the set and an archived one, and no lines yet. */
  async function seedRoles() {
    const post = await seedPost({ verdict: 'hiring', sources: [source] });
    const roles: SeededJob[] = [];
    for (const key of ['backend', 'frontend', 'gone']) {
      const role = await seedPostRole(post, key);
      await set(role.jobId, { currentExtractionId: role.extractionId });
      roles.push(role);
    }
    const [a, b, gone] = roles.map((r) => r.jobId) as [string, string, string];
    await set(gone, { processingStatus: 'archived' });
    const all = [a, b, gone];
    await clearAll(all);
    return { post, inSet: [a, b], all };
  }

  const forced = (jobId: string) =>
    expect.objectContaining({
      kind: 'job',
      jobId,
      reason: 'post_changed',
      force: true,
      priority: 0,
      seq: 1,
    });

  it('a post finishing forces its roles', async () => {
    const { post, inSet, all } = await seedRoles();
    await set(post.jobId, { processingStatus: 'processing' });
    expect(await linesFor(...all)).toEqual([]);

    await set(post.jobId, { processingStatus: 'processed' });

    expect(await linesFor(...all)).toEqual(inSet.map(forced));
  });

  it('a new extraction on a processed post forces its roles', async () => {
    const { post, inSet, all } = await seedRoles();
    const another = await seedPost({ verdict: 'hiring' });

    await set(post.jobId, { currentExtractionId: another.extractionId });

    expect(await linesFor(...all)).toEqual(inSet.map(forced));
  });

  it('a new author on a post forces its roles; new like counts do not', async () => {
    const { post, inSet, all } = await seedRoles();
    await set(post.jobId, sourcesOf(source, other));
    expect(await linesFor(...all)).toEqual(inSet.map(forced));
    await clearAll(all);

    await set(
      post.jobId,
      sourcesOf({ ...other, likes: 12 }, { ...source, likes: 3 }),
    );

    expect(await linesFor(...all)).toEqual([]);
  });
});
