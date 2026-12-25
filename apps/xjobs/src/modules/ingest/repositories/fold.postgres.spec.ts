import { randomUUID } from 'node:crypto';
import { Channel } from 'src/common/enums';
import type { DatabaseService } from 'src/database';
import { createDatabaseClient, type DatabaseClient } from '@xjobs/database';
import { RenormalizeService } from '../services/renormalize.service';
import { contentHash, sourceKey } from '../utils';
import harvestJobs from '../utils/fixtures/linkedin-job-harvest.json';
import { Logger } from '@nestjs/common';
import { vi } from 'vitest';
import {
  FoldLateLockDeadlock,
  logFoldRetry,
  refolds,
  takesPending,
} from './fold.writer';
import { expectRowMerged } from './merge-check.testing';
import {
  PrismaRawStorageRepository,
  type SaveItemInput,
} from './raw.repository';

/**
 * Needs INGEST_TEST_DATABASE_URL: a disposable `ingest_test` database on
 * 127.0.0.1, migrated to the current contract. Truncates its tables; files on
 * that database run one at a time (see `vitest.config.mts`).
 */
const url = process.env.INGEST_TEST_DATABASE_URL;
const t1 = new Date('2026-12-10T10:00:00Z');
const t2 = new Date('2026-12-10T11:00:00Z');
const t3 = new Date('2026-12-10T12:00:00Z');
const t4 = new Date('2026-12-10T13:00:00Z');

const base = harvestJobs.find((j) => j.id === '4488222855')!;

interface Place {
  text: string;
  country: string;
  city: string;
  state: string | null;
}
const KENYA: Place = {
  text: 'Nairobi, Kenya',
  country: 'KE',
  city: 'Nairobi',
  state: null,
};
const CANADA: Place = {
  text: 'Toronto, Ontario, Canada',
  country: 'CA',
  city: 'Toronto',
  state: 'Ontario',
};
const MEXICO: Place = {
  text: 'Monterrey, Nuevo León, Mexico',
  country: 'MX',
  city: 'Monterrey',
  state: 'Nuevo León',
};

/** One harvestapi copy of the same Acme role, posted for one place. */
function copy(
  id: string,
  place: Place,
  options: { language?: string; title?: string; expireAt?: string } = {},
): Record<string, unknown> {
  const language = options.language ?? 'Java';
  const country = place.text.split(', ').at(-1);
  return {
    ...structuredClone(base),
    id,
    linkedinUrl: `https://www.linkedin.com/jobs/view/${id}/`,
    expireAt: options.expireAt ?? '2099-01-01T00:00:00.000Z',
    title: options.title ?? 'Senior Backend Engineer',
    descriptionHtml: `<p>Acme is hiring a Senior Backend Engineer based in ${country}.</p><p>You will design, build and run the payment services that move money for millions of customers, write ${language} every day, own services end to end and mentor the engineers around you.</p><p>We offer a competitive salary, remote work from ${country} and a yearly team trip.</p>`,
    location: {
      linkedinText: place.text,
      postalAddress: null,
      countryCode: place.country.toLowerCase(),
      geoId: null,
      parsed: {
        text: place.text,
        countryCode: place.country,
        regionCode: null,
        city: place.city,
        state: place.state,
      },
    },
  };
}

describe('refolds', () => {
  const at = new Date('2026-12-16T12:00:00Z');
  const place = (rawItemId: string, firstSeenAt: string) => ({
    rawItemId,
    firstSeenAt,
  });
  const job = (over: Record<string, unknown>) =>
    ({
      closed: false,
      expiresAt: null,
      places: [place('a', '2026-12-01T00:00:00Z')],
      ...over,
    }) as never;
  const before = job({});
  const gained = [
    place('a', '2026-12-01T00:00:00Z'),
    place('b', '2026-12-16T02:00:00Z'),
  ];

  it('is true for an open job gaining a place first seen in the last 24 hours', () => {
    expect(refolds(job({ places: gained }), before, at)).toBe(true);
  });

  it('is false for a closed job', () => {
    expect(refolds(job({ places: gained, closed: true }), before, at)).toBe(
      false,
    );
  });

  it('is false for an expired job or an old gained place', () => {
    expect(
      refolds(
        job({ places: gained, expiresAt: new Date('2026-12-16T00:00:00Z') }),
        before,
        at,
      ),
    ).toBe(false);
    expect(
      refolds(
        job({
          places: [gained[0], place('b', '2026-12-14T00:00:00Z')],
        }),
        before,
        at,
      ),
    ).toBe(false);
  });
});

describe('takesPending', () => {
  const survivor = (over: Record<string, unknown>) =>
    ({
      processingStatus: 'processed',
      currentExtractionId: 'x',
      ...over,
    }) as never;

  it('is true with no current extraction (failed, never processed) or when archived', () => {
    expect(
      takesPending(
        survivor({ processingStatus: 'failed', currentExtractionId: null }),
      ),
    ).toBe(true);
    expect(
      takesPending(
        survivor({ processingStatus: null, currentExtractionId: null }),
      ),
    ).toBe(true);
    expect(takesPending(survivor({ processingStatus: 'archived' }))).toBe(true);
  });

  it('is false for a read job, a pending one and a prefilter-skipped one', () => {
    expect(takesPending(survivor({}))).toBe(false);
    expect(takesPending(survivor({ processingStatus: 'failed' }))).toBe(false);
    expect(
      takesPending(
        survivor({ processingStatus: 'pending', currentExtractionId: null }),
      ),
    ).toBe(false);
    expect(
      takesPending(
        survivor({ processingStatus: 'skipped', currentExtractionId: null }),
      ),
    ).toBe(false);
  });
});

describe('logFoldRetry', () => {
  it('warns with the block key and the attempt for a late-lock deadlock only', () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      const deadlock = Object.assign(new Error('deadlock detected'), {
        sqlState: '40P01',
      });
      logFoldRetry(
        new Error('transaction failed', {
          cause: new FoldLateLockDeadlock('block-1', 'item-1', deadlock),
        }),
        1,
      );
      logFoldRetry(deadlock, 0);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toMatch(
        /item-1.*block-1.*attempt 2/,
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe.skipIf(!url)('role fold in PostgreSQL', () => {
  let db: DatabaseClient;
  let repo: PrismaRawStorageRepository;
  let queryId: string;

  async function batch(): Promise<string> {
    const run = await db.orm.public.SearchSegmentRun.create({
      channel: Channel.LINKEDIN_JOB_BOARD,
      segmentKey: 'k',
      segmentHash: randomUUID(),
      queryIds: [queryId],
      windowStart: t1,
      windowEnd: t4,
      startedAt: t4,
      finishedAt: t4,
      status: 'succeeded',
      fetched: 0,
      costMicroUsd: null,
      capped: false,
      truncatedQueryIds: [],
      perQuery: {},
      error: null,
    });
    const row = await db.orm.public.CollectionBatch.create({
      channel: Channel.LINKEDIN_JOB_BOARD,
      segmentRunId: run.id,
      storageKey: `x/${run.id}.json`,
      formatVersion: 1,
      observedAt: t4,
      itemCount: 0,
      actor: 'test',
      apifyRunId: null,
      status: 'pending',
    });
    return row.id;
  }

  async function save(payload: Record<string, unknown>, observedAt: Date) {
    const channel = Channel.LINKEDIN_JOB_BOARD;
    const key = sourceKey(channel, payload);
    if (!('key' in key)) throw new Error(key.invalid);
    const input: SaveItemInput = {
      batchId: await batch(),
      channel,
      kind: 'job',
      sourceKey: key.key,
      contentHash: contentHash(channel, payload),
      payload,
      queryId,
      rank: 1,
      observedAt,
    };
    const saved = await repo.saveItem(input);
    if ('invalid' in saved.job) throw new Error(saved.job.invalid);
    return saved.job;
  }

  const jobs = () => db.orm.public.NormalizedJob.all();
  const active = async () =>
    (await jobs()).filter((j) => j.status === 'active');
  const sources = () => db.orm.public.NormalizedJobSource.all();
  const itemId = async (id: string) =>
    (await db.orm.public.RawItem.where({ sourceKey: `id:${id}` }).first())!.id;
  const jobOf = async (id: string) =>
    (await db.orm.public.NormalizedJob.where({
      jobKey: `linkedin-job:${id}`,
    }).first())!;
  const byId = async (jobId: string) =>
    (await db.orm.public.NormalizedJob.where({ id: jobId }).first())!;
  /** The raw item ids on each active job, keyed by nothing: a grouping. */
  const grouping = async () => {
    const links = await sources();
    const groups = (await active()).map((j) =>
      links
        .filter((l) => l.jobId === j.id)
        .map((l) => l.rawItemId)
        .sort()
        .join(','),
    );
    return groups.filter(Boolean).sort();
  };

  async function processWith(jobId: string) {
    const extraction = await db.orm.public.JobExtraction.create({
      jobId,
      inputHash: 'test',
      schemaVersion: 5,
      promptHash: 'test',
      decisionModel: 'test',
      extractionModel: 'test',
      data: { doc: 'x' },
      needsReview: false,
      worldwide: false,
      regionCodes: [],
      countryCodes: [],
      cityIds: [],
      techTags: [],
      mainStackTags: [],
      costUsd: '0.25',
    });
    await db.orm.public.NormalizedJob.where({ id: jobId }).updateAll({
      processingStatus: 'processed',
      processingReason: null,
      processingRequestedAt: null,
      currentExtractionId: extraction.id,
      processedAt: t1,
    });
    return extraction;
  }

  async function user(): Promise<string> {
    const userId = randomUUID();
    await db.execute(
      db.raw
        .sql`INSERT INTO auth.users (id, aud, role, email) VALUES (${userId}::uuid, 'authenticated', 'authenticated', ${`${userId}@example.com`})`
        .affectedCount()
        .build(),
    );
    await db.execute(
      db.raw
        .sql`INSERT INTO users (id, "createdAt", "updatedAt") VALUES (${userId}::uuid, now(), now()) ON CONFLICT (id) DO NOTHING`
        .affectedCount()
        .build(),
    );
    return userId;
  }

  const decide = (
    userId: string,
    jobId: string,
    status: string,
    reason: string | null,
    decidedAt: Date,
  ) =>
    db.orm.public.JobDecision.create({
      userId,
      jobId,
      status,
      reason,
      decidedAt,
    });

  async function match(userId: string, jobId: string, extractionId: string) {
    const profile = await db.orm.public.Profile.create({
      userId,
      position: 'backend_engineer',
      yearsOfExperience: 6,
      timezoneCurrent: 60,
      timezoneMin: -60,
      timezoneMax: 180,
      engagements: ['employee'],
      seniorities: ['senior'],
      noticePeriodDays: 30,
      contractTypes: ['full_time'],
      locations: { remote: [], hybrid: [], onsite: [] },
      languages: [{ lang: 'en', level: 'fluent' }],
      salaryMin: null,
      salaryCurrency: null,
      salaryPeriod: null,
      acceptsAnyCurrency: true,
      acceptedCurrencies: [],
      state: 'published',
      publishedAt: t1,
    } as never);
    await db.orm.public.JobMatch.create({
      userId,
      profileId: profile.id,
      jobId,
      extractionId,
      factsHash: 'h1',
      matcherVersion: 1,
      outcome: 'qualified',
      unverified: false,
      reviewRule: null,
      reviewField: null,
      stackMissing: 0,
      checks: [],
      decidedAt: t1,
      profileVersion: profile.matchVersion,
      eligibilityVersion: 0,
    } as never);
  }

  beforeAll(() => {
    const target = new URL(url!);
    if (target.hostname !== '127.0.0.1' || target.pathname !== '/ingest_test')
      throw new Error('Use a disposable localhost ingest_test database');
    db = createDatabaseClient({
      url: url!,
      connectionTimeoutMs: 3000,
      idleTimeoutMs: 1000,
      slowQueryMs: 60000,
      logQueries: false,
    });
    repo = new PrismaRawStorageRepository({ db } as DatabaseService);
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await db.execute(
      db.raw
        .sql`TRUNCATE job_matches, job_views, job_decisions, job_extractions, normalized_job_sources, normalized_jobs, companies, normalized_versions, raw_item_sightings, raw_item_versions, raw_items, collection_batches, search_segment_runs, query_search_builder CASCADE`
        .affectedCount()
        .build(),
    );
    const builder = await db.orm.public.QuerySearchBuilder.create({
      channel: Channel.LINKEDIN_JOB_BOARD,
      location: 'worldwide',
      experience: 'senior',
      technologies: [],
      domain: 'backend',
      type: 'remote',
      keyword: 'backend',
      version: 1,
      params: {},
      hash: randomUUID(),
      associatedProfiles: 1,
      isActive: true,
      isDeleted: false,
    });
    queryId = builder.id;
  });

  it('stores each version with its fold block key', async () => {
    await save(copy('4500000001', KENYA), t1);
    const [version] = await db.orm.public.NormalizedVersion.all();
    expect(version!.foldBlockKey).toMatch(/^[0-9a-f]{32}$/);
  });

  it('folds a Canada copy into the Kenya job', async () => {
    await save(copy('4500000001', KENYA), t1);
    const inputVersion = (await jobOf('4500000001')).factsInputVersion;
    const outcome = await save(copy('4500000002', CANADA), t2);

    const kenya = await jobOf('4500000001');
    const canada = await jobOf('4500000002');
    expect(outcome).toMatchObject({ jobId: kenya.id, created: false });
    expect(await active()).toEqual([expect.objectContaining({ id: kenya.id })]);
    expect((await sources()).map((s) => s.jobId)).toEqual([kenya.id, kenya.id]);
    expect(
      (kenya.places as { countryCode: string }[]).map((p) => p.countryCode),
    ).toEqual(['KE', 'CA']);
    // The pending copy is merged, so it is never processed.
    expect(canada).toMatchObject({
      status: 'merged',
      mergedIntoId: kenya.id,
      mergeReason: 'fold',
      processingStatus: null,
    });
    // Facts built before the fold are stale (matcher STALE_FACTS), so the
    // survivor's facts are rebuilt with both places and it is rematched.
    expect(kenya.factsInputVersion).toBeGreaterThan(inputVersion);
  });

  // With two places, the copy seen again is the one seen last: the job takes its own place and
  // description from that copy, so a sighting of the other one does change what facts read.
  it.each([
    ['one place', [copy('4500000001', KENYA)]],
    ['two places', [copy('4500000001', KENYA), copy('4500000002', CANADA)]],
  ])(
    'an ordinary sighting of a job with %s asks for no match',
    async (_, copies) => {
      // The matched set only holds jobs seen in the last days, so these are real times.
      const hoursAgo = (n: number) => new Date(Date.now() - n * 3_600_000);
      const first = hoursAgo(3);
      for (const c of copies) await save(c, first);
      const { id } = await jobOf('4500000001');
      await processWith(id);
      const state = async () => {
        const job = await byId(id);
        const [line] = await db.orm.public.MatchRequest.where({
          jobId: id,
        }).all();
        return {
          places: (job.places as unknown[]).length,
          inputVersion: job.factsInputVersion,
          seq: line?.seq,
          lastSeenAt: job.lastSeenAt,
        };
      };
      const before = await state();
      expect(before).toMatchObject({
        places: copies.length,
        seq: expect.any(Number) as number,
        lastSeenAt: first,
      });

      const later = hoursAgo(1);
      await save(copies.at(-1)!, later);

      expect(await state()).toEqual({ ...before, lastSeenAt: later });
    },
  );

  it("a job merged by leaveJob has no matches, and its user's decision and view are on the target", async () => {
    await save(copy('4500000001', KENYA), t1);
    await save(copy('4500000002', CANADA, { language: 'Go' }), t1);
    const kenya = await jobOf('4500000001');
    const canada = await jobOf('4500000002');
    await processWith(kenya.id);
    const extraction = await processWith(canada.id);
    const userId = await user();
    await match(userId, canada.id, extraction.id);
    await match(await user(), kenya.id, extraction.id);
    await decide(userId, canada.id, 'dismissed', 'salary', t2);
    await db.orm.public.JobView.create({
      userId,
      jobId: canada.id,
      viewedAt: t2,
    });

    await save(copy('4500000002', CANADA), t3);

    expect(await jobOf('4500000002')).toMatchObject({
      status: 'merged',
      mergedIntoId: kenya.id,
    });
    const matches = await db.orm.public.JobMatch.all();
    expect(matches.map((m) => m.jobId)).toEqual([kenya.id]);
    expect(await db.orm.public.JobDecision.all()).toEqual([
      expect.objectContaining({ userId, jobId: kenya.id, status: 'dismissed' }),
    ]);
    expect(await db.orm.public.JobView.all()).toEqual([
      expect.objectContaining({ userId, jobId: kenya.id }),
    ]);
  });

  it('groups the same way in the reverse order, around the earliest copy', async () => {
    await save(copy('4500000002', CANADA), t1);
    await save(copy('4500000001', KENYA), t2);

    const canada = await jobOf('4500000002');
    expect(await active()).toEqual([
      expect.objectContaining({ id: canada.id }),
    ]);
    expect(await jobOf('4500000001')).toMatchObject({
      status: 'merged',
      mergedIntoId: canada.id,
      mergeReason: 'fold',
    });
  });

  it('keeps a copy with another title apart', async () => {
    await save(copy('4500000001', KENYA), t1);
    await save(
      copy('4500000002', CANADA, { title: 'Staff Backend Engineer' }),
      t2,
    );
    expect(await active()).toHaveLength(2);
  });

  it('keeps the copy with an extraction as the survivor, even first seen later', async () => {
    await save(copy('4500000002', CANADA, { language: 'Go' }), t1);
    await save(copy('4500000001', KENYA), t2);
    expect(await active()).toHaveLength(2);
    const kenya = await jobOf('4500000001');
    const extraction = await processWith(kenya.id);

    await save(copy('4500000002', CANADA), t3);

    expect(await active()).toEqual([
      expect.objectContaining({
        id: kenya.id,
        currentExtractionId: extraction.id,
        processingStatus: 'processed',
      }),
    ]);
    expect(await jobOf('4500000002')).toMatchObject({
      status: 'merged',
      mergedIntoId: kenya.id,
      mergeReason: 'fold',
    });
  });

  it('links a folded copy seen again unchanged straight to the survivor', async () => {
    await save(copy('4500000001', KENYA), t1);
    await save(copy('4500000002', CANADA), t2);
    const kenya = await jobOf('4500000001');
    await processWith(kenya.id);
    const userId = await user();
    await decide(userId, kenya.id, 'dismissed', 'salary', t2);
    const before = await jobs();

    const outcome = await save(copy('4500000002', CANADA), t3);

    expect(outcome).toMatchObject({ jobId: kenya.id, created: false });
    expect(await jobs()).toHaveLength(before.length);
    expect(await jobOf('4500000002')).toMatchObject({
      status: 'merged',
      mergedIntoId: kenya.id,
      mergeReason: 'fold',
    });
    expect(await db.orm.public.JobDecision.all()).toHaveLength(1);
    expect(await byId(kenya.id)).toMatchObject({
      processingStatus: 'processed',
    });
  });

  it('splits a copy whose text changed back to its own job, with a copy of the decisions', async () => {
    await save(copy('4500000001', KENYA), t1);
    await save(copy('4500000002', CANADA), t2);
    const kenya = await jobOf('4500000001');
    await processWith(kenya.id);
    const userId = await user();
    await decide(userId, kenya.id, 'dismissed', 'salary', t2);

    const outcome = await save(
      copy('4500000002', CANADA, { language: 'Go' }),
      t3,
    );

    const canada = await jobOf('4500000002');
    expect(outcome).toMatchObject({ jobId: canada.id, pending: true });
    expect(canada).toMatchObject({
      status: 'active',
      mergedIntoId: null,
      mergeReason: null,
      processingStatus: 'pending',
      processingReason: 'new',
    });
    const links = await sources();
    expect(links.find((s) => s.jobId === canada.id)?.rawItemId).toBe(
      await itemId('4500000002'),
    );
    expect(links.filter((s) => s.jobId === kenya.id)).toHaveLength(1);
    expect(await byId(kenya.id)).toMatchObject({
      processingStatus: 'processed',
    });
    const decisions = await db.orm.public.JobDecision.all();
    expect(decisions.map((d) => [d.jobId, d.status]).sort()).toEqual(
      [
        [kenya.id, 'dismissed'],
        [canada.id, 'dismissed'],
      ].sort(),
    );

    // Seen again with the same text, it stays where it is.
    await save(copy('4500000002', CANADA, { language: 'Go' }), t4);
    expect(await active()).toHaveLength(2);
    expect(await jobOf('4500000002')).toMatchObject({
      processingStatus: 'pending',
      processingReason: 'new',
    });
    await expectRowMerged(db, canada.id);
    await expectRowMerged(db, kenya.id);
  });

  it("a copy that no longer folds never touches the survivor's processing", async () => {
    await save(copy('4500000001', KENYA), t1);
    await save(copy('4500000002', CANADA), t2);
    const kenya = await jobOf('4500000001');
    await processWith(kenya.id);

    // Seen again a month later with other text: past reopenAfterMs for the
    // survivor, but the copy splits out before any sighting reaches it.
    const later = new Date(t1.getTime() + 30 * 24 * 3_600_000);
    await save(copy('4500000002', CANADA, { language: 'Go' }), later);

    expect(await byId(kenya.id)).toMatchObject({
      status: 'active',
      processingStatus: 'processed',
      processingReason: null,
    });
    // The copy is its own job again, read anew (a month unseen: reopened).
    expect(await jobOf('4500000002')).toMatchObject({
      status: 'active',
      processingStatus: 'pending',
    });
  });

  it('a failed survivor gaining a pending copy goes back to pending', async () => {
    await save(copy('4500000001', KENYA), t1);
    const kenya = await jobOf('4500000001');
    await db.orm.public.NormalizedJob.where({ id: kenya.id }).updateAll({
      processingStatus: 'failed',
      processingReason: null,
      processingRequestedAt: null,
    });

    await save(copy('4500000002', CANADA), t2);

    expect(await jobOf('4500000002')).toMatchObject({
      status: 'merged',
      mergedIntoId: kenya.id,
    });
    expect(await byId(kenya.id)).toMatchObject({
      processingStatus: 'pending',
      processingReason: 'new',
    });
  });

  it("keeps the survivor's id with the copies when its own source changes", async () => {
    await save(copy('4500000001', KENYA), t1);
    await save(copy('4500000002', CANADA), t2);
    await save(copy('4500000003', MEXICO), t3);
    const survivor = await jobOf('4500000001');
    const extraction = await processWith(survivor.id);
    const userId = await user();
    await match(userId, survivor.id, extraction.id);
    await decide(userId, survivor.id, 'dismissed', 'salary', t3);

    await save(copy('4500000001', KENYA, { language: 'Go' }), t4);

    const kept = await byId(survivor.id);
    expect(kept).toMatchObject({
      status: 'active',
      currentExtractionId: extraction.id,
      // It took the key of its first folded copy, whose merged job took Kenya's.
      jobKey: 'linkedin-job:4500000002',
    });
    const links = await sources();
    expect(
      links
        .filter((s) => s.jobId === survivor.id)
        .map((s) => s.rawItemId)
        .sort(),
    ).toEqual([await itemId('4500000002'), await itemId('4500000003')].sort());
    const kenyaItem = await itemId('4500000001');
    const kenyaJob = await byId(
      links.find((s) => s.rawItemId === kenyaItem)!.jobId,
    );
    expect(kenyaJob.id).not.toBe(survivor.id);
    expect(kenyaJob).toMatchObject({
      status: 'active',
      jobKey: 'linkedin-job:4500000001',
      processingStatus: 'pending',
      processingReason: 'new',
    });
    expect((await db.orm.public.JobMatch.all()).map((m) => m.jobId)).toEqual([
      survivor.id,
    ]);
    expect(
      (await db.orm.public.JobDecision.all()).map((d) => d.jobId).sort(),
    ).toEqual([survivor.id, kenyaJob.id].sort());

    // Every copy seen again stays where it is.
    const before = await grouping();
    await save(copy('4500000001', KENYA, { language: 'Go' }), t4);
    await save(copy('4500000002', CANADA), t4);
    await save(copy('4500000003', MEXICO), t4);
    expect(await grouping()).toEqual(before);
    expect(await byId(survivor.id)).toMatchObject({
      currentExtractionId: extraction.id,
      processingStatus: 'processed',
    });
  });

  it("keeps the survivor's id with its one other copy when its own source changes", async () => {
    await save(copy('4500000001', KENYA), t1);
    await save(copy('4500000002', CANADA), t2);
    const survivor = await jobOf('4500000001');
    const extraction = await processWith(survivor.id);

    await save(copy('4500000001', KENYA, { language: 'Go' }), t3);

    const links = await sources();
    expect(links.find((s) => s.jobId === survivor.id)?.rawItemId).toBe(
      await itemId('4500000002'),
    );
    expect(await byId(survivor.id)).toMatchObject({
      currentExtractionId: extraction.id,
      jobKey: 'linkedin-job:4500000002',
    });
    expect(await jobOf('4500000001')).toMatchObject({
      status: 'active',
      processingStatus: 'pending',
      processingReason: 'new',
    });
    // Both seen again: nothing moves.
    const before = await grouping();
    await save(copy('4500000002', CANADA), t4);
    await save(copy('4500000001', KENYA, { language: 'Go' }), t4);
    expect(await grouping()).toEqual(before);
    expect(await active()).toHaveLength(2);
  });

  it("keeps a user's applied over a dismissal when copies fold", async () => {
    await save(copy('4500000001', KENYA), t1);
    await save(copy('4500000002', CANADA, { language: 'Go' }), t1);
    const kenya = await jobOf('4500000001');
    const canada = await jobOf('4500000002');
    const userId = await user();
    await decide(userId, canada.id, 'applied', null, t1);
    await decide(userId, kenya.id, 'dismissed', 'salary', t2);

    await save(copy('4500000002', CANADA), t3);

    const [survivor] = await active();
    expect(await db.orm.public.JobDecision.all()).toEqual([
      expect.objectContaining({ jobId: survivor!.id, status: 'applied' }),
    ]);
  });

  describe('a moved decision keeps the places its user saw', () => {
    /** Canada (first seen first, so the survivor) and Kenya apart, then folded. */
    async function foldKenyaIntoCanada(
      before: (kenyaId: string, canadaId: string) => Promise<void>,
    ) {
      await save(copy('4500000002', CANADA, { language: 'Go' }), t1);
      await save(copy('4500000001', KENYA), t2);
      const kenya = await jobOf('4500000001');
      const canada = await jobOf('4500000002');
      await before(kenya.id, canada.id);
      await save(copy('4500000002', CANADA), t3);
      const [survivor] = await active();
      expect(survivor!.id).toBe(canada.id);
      return { kenya, canada };
    }
    const decisions = () => db.orm.public.JobDecision.all();

    it('a location dismissal on Kenya keeps only Kenya after Canada folds in', async () => {
      const userId = await user();
      const { canada } = await foldKenyaIntoCanada(async (kenyaId) => {
        await decide(userId, kenyaId, 'dismissed', 'location', t2);
      });
      expect(await decisions()).toEqual([
        expect.objectContaining({
          jobId: canada.id,
          status: 'dismissed',
          reason: 'location',
          placeSources: [await itemId('4500000001')],
        }),
      ]);
    });

    it('a user who decided on both keeps both lists', async () => {
      const userId = await user();
      const { canada } = await foldKenyaIntoCanada(
        async (kenyaId, canadaId) => {
          await decide(userId, canadaId, 'applied', null, t1);
          await decide(userId, kenyaId, 'dismissed', 'location', t2);
        },
      );
      const [kept] = await decisions();
      expect(kept).toMatchObject({ jobId: canada.id, status: 'applied' });
      expect([...kept!.placeSources!].sort()).toEqual(
        [await itemId('4500000001'), await itemId('4500000002')].sort(),
      );
    });

    it('a decision from before the lists takes the source it moved with', async () => {
      const userId = await user();
      const { canada } = await foldKenyaIntoCanada(async (kenyaId) => {
        await decide(userId, kenyaId, 'dismissed', 'location', t2);
        await db.execute(
          db.raw
            .sql`UPDATE job_decisions SET "placeSources" = NULL WHERE "jobId" = ${kenyaId}::uuid`
            .affectedCount()
            .build(),
        );
      });
      expect(await decisions()).toEqual([
        expect.objectContaining({
          jobId: canada.id,
          placeSources: [await itemId('4500000001')],
        }),
      ]);
    });
  });

  describe('a prefilter-skipped survivor gaining a place', () => {
    const hours = (n: number) => new Date(Date.now() - n * 3_600_000);
    const skip = async (jobId: string) =>
      db.orm.public.NormalizedJob.where({ id: jobId }).updateAll({
        processingStatus: 'skipped',
        processingReason: null,
        processingRequestedAt: null,
      });

    it('goes back to pending, folded, for a copy first seen now', async () => {
      await save(copy('4500000001', KENYA), hours(240));
      const kenya = await jobOf('4500000001');
      await skip(kenya.id);

      await save(copy('4500000002', CANADA), hours(0));

      expect(await byId(kenya.id)).toMatchObject({
        status: 'active',
        processingStatus: 'pending',
        processingReason: 'folded',
      });
    });

    it('stays skipped for a copy first seen days ago (the renormalize case)', async () => {
      await save(copy('4500000001', KENYA), hours(240));
      const kenya = await jobOf('4500000001');
      await skip(kenya.id);

      await save(copy('4500000002', CANADA), hours(200));

      expect(await byId(kenya.id)).toMatchObject({
        processingStatus: 'skipped',
      });
      expect(await jobOf('4500000002')).toMatchObject({
        status: 'merged',
        mergedIntoId: kenya.id,
      });
    });

    it('stays skipped when the survivor is past its expiry', async () => {
      // A LinkedIn listing is never closed (only an ATS posting is); expiry is
      // the same guard db:recheck-skips reads (NOT closed AND not expired).
      const past = { expireAt: hours(48).toISOString() };
      await save(copy('4500000001', KENYA, past), hours(240));
      const kenya = await jobOf('4500000001');
      await skip(kenya.id);

      await save(copy('4500000002', CANADA, past), hours(0));

      expect(await byId(kenya.id)).toMatchObject({
        status: 'active',
        processingStatus: 'skipped',
      });
    });
  });

  it('db:renormalize gives the same jobs as live ingest', async () => {
    await save(copy('4500000003', MEXICO), t1);
    await save(copy('4500000001', KENYA), t2);
    await save(copy('4500000004', KENYA, { title: 'Data Engineer' }), t2);
    await save(copy('4500000002', CANADA), t3);
    const live = await grouping();
    const liveJobs = (await active()).map((j) => j.id).sort();
    expect(live).toHaveLength(2);

    // Same database: nothing moves.
    await new RenormalizeService({ db } as DatabaseService).run();
    expect(await grouping()).toEqual(live);
    expect((await active()).map((j) => j.id).sort()).toEqual(liveJobs);

    // From raw storage alone, in raw item order.
    await db.execute(
      db.raw
        .sql`TRUNCATE job_decisions, normalized_job_sources, normalized_jobs, companies, normalized_versions CASCADE`
        .affectedCount()
        .build(),
    );
    await new RenormalizeService({ db } as DatabaseService).run();
    expect(await grouping()).toEqual(live);
  });
});
