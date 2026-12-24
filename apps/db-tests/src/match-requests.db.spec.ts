import {
  JOB_FACT_INPUT_COLUMNS,
  MATCH_WINDOW_DAYS,
} from '@xjobs/database/matches';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  cleanupDetailedJobs,
  seedDetailedJob,
  type SeededJob,
} from './support/fixtures.js';
import { withCatalog } from './support/pg.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms);
const ahead = (ms: number) => new Date(Date.now() + ms);

afterAll(cleanupDetailedJobs);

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

  it('an ordinary sighting writes nothing', async () => {
    const { jobId } = await seedMatchableJob();
    await set(jobId, { expiresAt: ahead(DAY) });
    const before = await counterOf(jobId);

    await set(jobId, {
      lastSeenAt: new Date(),
      updatedAt: new Date(),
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
  ])('a job outside the set (%s) writes no line', async (_, outside) => {
    const { jobId } = await seedMatchableJob();
    await set(jobId, outside);
    const before = await counterOf(jobId);

    await set(jobId, { location: 'Lyon, France' });

    expect(await counterOf(jobId)).toBe(before + 1);
    expect(await linesOf(jobId)).toEqual([]);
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
