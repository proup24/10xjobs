import { randomUUID } from 'node:crypto';
import {
  createDatabaseClient,
  type DatabaseClient,
  processorListsSeed,
} from '@xjobs/database';
import { Channel } from 'src/common/enums';
import type { SeedEnvironmentVariables } from 'src/config';
import type { DatabaseService } from 'src/database';
import { EXTRACTION_SCHEMA_VERSION } from 'src/modules/processor/schema';
import { fixtureDocument } from 'src/modules/processor/schema/fixture.testing';
import { PrismaRatesRepository } from 'src/modules/rates/rates.repository';
import { PrismaMatcherRepository } from '../repositories/matcher.repository';
import { PrismaMatchCheckRepository } from './match-check.repository';
import { isClean, MatchCheckService } from './match-check.service';
import { inReadOnlyTransaction } from './read-only';
import { checkMatches, createMatchCheck, createMatcher } from './run-check';

/**
 * Needs PROCESSOR_TEST_DATABASE_URL: a disposable `processor_test` database on
 * 127.0.0.1, migrated to the current contract. Truncates its tables.
 */
const url = process.env.PROCESSOR_TEST_DATABASE_URL;
const t0 = new Date('2026-11-01T08:00:00Z');

describe.skipIf(!url)('match check in PostgreSQL', () => {
  let db: DatabaseClient;
  const config = {
    url: url!,
    connectionTimeoutMs: 3000,
    idleTimeoutMs: 1000,
    slowQueryMs: 60000,
    logQueries: false,
  };
  /** The command, on `db`. */
  const check = {
    run: (opts: { recompute: number }) => checkMatches(db, opts),
  };
  /** The engine's matcher, on the real clock. */
  const engine = () =>
    createMatcher({ db } as DatabaseService, () => new Date());

  /** Runs statements in one transaction; with `quietly`, no trigger sees them. */
  async function run(statements: string[], quietly = false): Promise<void> {
    await db.transaction(async (tx) => {
      const all = quietly
        ? ['SET LOCAL session_replication_role = replica', ...statements]
        : statements;
      for (const statement of all)
        await tx.execute(
          tx.raw
            .sql(Object.assign([statement], { raw: [statement] }))
            .affectedCount()
            .build(),
        );
    });
  }

  async function profile(): Promise<{ id: string; userId: string }> {
    const userId = randomUUID();
    await run([
      `INSERT INTO auth.users (id, aud, role, email) VALUES ('${userId}', 'authenticated', 'authenticated', '${userId}@example.com')`,
      `INSERT INTO users (id, "createdAt", "updatedAt") VALUES ('${userId}', now(), now()) ON CONFLICT (id) DO NOTHING`,
    ]);
    const row = await db.orm.public.Profile.create({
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
      remoteAlsoOk: [{ kind: 'region', code: 'EMEA' }],
      languages: [{ lang: 'en', level: 'fluent' }],
      salaryMin: null,
      salaryCurrency: null,
      salaryPeriod: null,
      acceptsAnyCurrency: true,
      acceptedCurrencies: [],
      state: 'published',
      publishedAt: new Date(),
    } as never);
    await db.orm.public.ProfileSkill.create({
      userId,
      profileId: row.id,
      technology: 'nodejs',
      isMain: true,
    } as never);
    return { id: row.id, userId };
  }

  /** A processed active LinkedIn listing with a current extraction. */
  async function job(): Promise<string> {
    const { id: jobId } = await db.orm.public.NormalizedJob.create({
      jobKey: randomUUID(),
      kind: 'job',
      status: 'active',
      mergedIntoId: null,
      title: 'Backend Engineer',
      companyName: 'Acme',
      location: 'Berlin, Germany',
      descriptionText: 'We build things.',
      postingUrl: `https://example.com/${randomUUID()}`,
      closed: false,
      fieldSources: {},
      firstSeenAt: t0,
      lastSeenAt: new Date(),
      processingStatus: 'processed',
      processingRequestedAt: t0,
      normalizerVersion: 1,
    } as never);
    const channel = Channel.LINKEDIN_JOB_BOARD;
    const segment = await db.orm.public.SearchSegmentRun.create({
      channel,
      segmentKey: 'k',
      segmentHash: randomUUID(),
      queryIds: [],
      windowStart: t0,
      windowEnd: new Date(t0.getTime() + 3_600_000),
      startedAt: t0,
      finishedAt: t0,
      status: 'succeeded',
      fetched: 0,
      costMicroUsd: null,
      capped: false,
      truncatedQueryIds: [],
      perQuery: {},
      error: null,
    });
    const batch = await db.orm.public.CollectionBatch.create({
      channel,
      segmentRunId: segment.id,
      storageKey: `${channel}/x/${segment.id}.json`,
      formatVersion: 1,
      observedAt: t0,
      itemCount: 1,
      actor: 'test',
      apifyRunId: null,
      status: 'ingested',
    });
    const item = await db.orm.public.RawItem.create({
      channel,
      sourceKey: randomUUID(),
      kind: 'job',
      firstSeenAt: t0,
      lastSeenAt: t0,
      latestVersionId: null,
    });
    const version = await db.orm.public.RawItemVersion.create({
      rawItemId: item.id,
      contentHash: randomUUID(),
      payload: {},
      firstBatchId: batch.id,
      firstSeenAt: t0,
      lastSeenAt: t0,
    });
    const normalized = await db.orm.public.NormalizedVersion.create({
      rawVersionId: version.id,
      normalizerVersion: 1,
      status: 'valid',
      reason: null,
      record: {},
      jobKey: randomUUID(),
    });
    await db.orm.public.NormalizedJobSource.create({
      jobId,
      rawItemId: item.id,
      normalizedVersionId: normalized.id,
      linkedAt: t0,
    });
    const extraction = await db.orm.public.JobExtraction.create({
      jobId,
      inputHash: randomUUID(),
      schemaVersion: EXTRACTION_SCHEMA_VERSION,
      promptHash: 'p',
      decisionModel: 'd',
      extractionModel: 'e',
      data: fixtureDocument() as never,
      needsReview: false,
      worldwide: false,
      regionCodes: [],
      countryCodes: [],
      cityIds: [],
      techTags: [],
      mainStackTags: [],
      requiredTags: [],
      niceTags: [],
      costUsd: '0',
    } as never);
    await db.orm.public.NormalizedJob.where({ id: jobId }).updateAll({
      currentExtractionId: extraction.id,
    });
    return jobId;
  }

  /** Everything changed 10 minutes ago, and no line is open. */
  const settle = () =>
    run(
      [
        `DELETE FROM match_requests`,
        ...['normalized_jobs', 'profiles', 'users', 'job_facts'].map(
          (t) => `UPDATE ${t} SET "updatedAt" = now() - interval '10 minutes'`,
        ),
        `UPDATE profiles SET "searchesVersion" = "matchVersion"`,
      ],
      true,
    );

  /** A profile and a job decided for it, both settled. */
  async function decided() {
    const p = await profile();
    const jobId = await job();
    await engine().matchJob(jobId);
    await settle();
    return { p, jobId };
  }

  /** An input of the job changed and no trigger noticed. */
  const changeUnseen = (jobId: string) =>
    run(
      [
        `UPDATE normalized_jobs SET "factsInputVersion" = "factsInputVersion" + 1 WHERE id = '${jobId}'`,
      ],
      true,
    );

  const request = (kind: string, target: string | null) =>
    run([
      `SELECT request_match('${kind}', ${target ? `'${target}'` : 'NULL'}, 'test', 0, false)`,
    ]);

  const rows = async (text: string) =>
    db.query(
      db.raw
        .sql(Object.assign([text], { raw: [text] }))
        .returnsRow({ v: 'pg/text@1' })
        .build(),
    );

  beforeAll(async () => {
    const target = new URL(url!);
    if (
      target.hostname !== '127.0.0.1' ||
      target.pathname !== '/processor_test'
    )
      throw new Error('Use a disposable localhost processor_test database');
    db = createDatabaseClient(config);
    await run([
      `TRUNCATE processing_attempts, job_extractions, cities, region_countries, tech_tags, regions, countries, role_kinds, seniorities, arrangements, contract_types, engagements, junk_flags CASCADE`,
    ]);
    await db.transaction((tx) =>
      processorListsSeed.run(tx, {} as SeedEnvironmentVariables),
    );
    await run([
      `INSERT INTO iso_languages (code, label) VALUES ('en', 'English') ON CONFLICT (code) DO NOTHING`,
    ]);
  }, 120_000);
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await run([
      `TRUNCATE match_requests, webhook_deliveries, webhooks, job_matches, job_fact_conflicts, job_facts, profile_skills, profiles, job_extractions, normalized_job_sources, normalized_jobs, normalized_versions, raw_item_versions, raw_items, collection_batches, search_segment_runs CASCADE`,
    ]);
  });

  describe('stale check', () => {
    const stale = async () => (await check.run({ recompute: 0 })).stale;

    it('is clean on a decided job', async () => {
      await decided();
      expect(isClean(await check.run({ recompute: 0 }))).toBe(true);
    });

    it("reports a job made stale behind the triggers' back", async () => {
      const { jobId } = await decided();
      await changeUnseen(jobId);
      expect(await stale()).toEqual([{ jobId, test: 'facts_inputs' }]);
    });

    it.each([
      ['facts_missing', `DELETE FROM job_facts`],
      [
        'facts_extraction',
        `UPDATE job_facts SET "extractionId" = gen_random_uuid()`,
      ],
      ['facts_version', `UPDATE job_facts SET "factsVersion" = 0`],
      ['decision', `DELETE FROM job_matches`],
      ['decision', `UPDATE job_matches SET "matcherVersion" = 0`],
      ['decision', `UPDATE profiles SET "matchVersion" = "matchVersion" + 1`],
      [
        'decision',
        `UPDATE users SET "eligibilityVersion" = "eligibilityVersion" + 1`,
      ],
    ])('names %s after %s', async (test, statement) => {
      const { jobId } = await decided();
      await run([statement], true);
      expect(await stale()).toEqual([{ jobId, test }]);
    });

    it.each(['job', 'all'])(
      'is quiet for the same job with an open %s line',
      async (kind) => {
        const { jobId } = await decided();
        await changeUnseen(jobId);
        await request(kind, kind === 'job' ? jobId : null);
        expect(await stale()).toEqual([]);
      },
    );

    /** Every line that is there failed. */
    const failLines = () =>
      run([
        `UPDATE match_requests SET "failedAt" = now(), "lastError" = 'boom'`,
      ]);

    it('is quiet for a stale job with a failed line, and reports the line once', async () => {
      const { jobId } = await decided();
      await changeUnseen(jobId);
      await request('job', jobId);
      await failLines();
      const report = await check.run({ recompute: 0 });
      expect(report).toMatchObject({
        stale: [],
        failed: [{ kind: 'job', target: jobId, lastError: 'boom' }],
        waiting: [],
      });
      expect(isClean(report)).toBe(false);
    });

    it('is quiet for a stale decision with a failed profile line, and reports the line once', async () => {
      const { p } = await decided();
      await run([`DELETE FROM job_matches`]);
      await request('profile', p.id);
      await failLines();
      expect(await check.run({ recompute: 0 })).toMatchObject({
        stale: [],
        failed: [{ kind: 'profile', target: p.id, lastError: 'boom' }],
        waiting: [],
      });
    });

    it('is quiet for searches behind with a failed line, and reports the line once', async () => {
      const { p } = await decided();
      await run([`UPDATE profiles SET "searchesVersion" = NULL`], true);
      await request('searches', p.id);
      await failLines();
      expect(await check.run({ recompute: 0 })).toMatchObject({
        searchesBehind: [],
        failed: [{ kind: 'searches', target: p.id, lastError: 'boom' }],
        waiting: [],
      });
    });

    it('is quiet for a change in the last 5 minutes', async () => {
      const { jobId } = await decided();
      await changeUnseen(jobId);
      await run([`UPDATE normalized_jobs SET "updatedAt" = now()`], true);
      expect(await stale()).toEqual([]);
    });

    it.each(['profiles', 'users'])(
      'is quiet for a stale decision whose %s row changed in the last 5 minutes',
      async (table) => {
        await decided();
        await run(
          [
            `DELETE FROM job_matches`,
            `UPDATE ${table} SET "updatedAt" = now()`,
          ],
          true,
        );
        expect(await stale()).toEqual([]);
      },
    );

    it('is quiet when an open profile line covers the stale decision', async () => {
      const { p } = await decided();
      await run([`DELETE FROM job_matches`]);
      await request('profile', p.id);
      expect(await stale()).toEqual([]);
    });

    it("reports another profile's stale decision, and stale facts, beside a profile line", async () => {
      const { p, jobId } = await decided();
      const other = await profile();
      await settle();
      await request('profile', p.id);
      expect(await stale()).toEqual([{ jobId, test: 'decision' }]);
      await request('profile', other.id);
      expect(await stale()).toEqual([]);
      await changeUnseen(jobId);
      expect(await stale()).toEqual([{ jobId, test: 'facts_inputs' }]);
    });

    it.each([
      `status = 'merged', "mergedIntoId" = id`,
      `"processingStatus" = 'archived'`,
    ])('reports leftover matches of a job with %s', async (change) => {
      const { jobId } = await decided();
      await run([`UPDATE normalized_jobs SET ${change}`], true);
      expect(await stale()).toEqual([{ jobId, test: 'leftover_matches' }]);
      await run([`UPDATE normalized_jobs SET "updatedAt" = now()`], true);
      expect(await stale()).toEqual([]);
    });

    it('reports searches behind with no open line', async () => {
      const { p } = await decided();
      await run([`UPDATE profiles SET "searchesVersion" = NULL`], true);
      const behind = async () =>
        (await check.run({ recompute: 0 })).searchesBehind;
      expect(await behind()).toEqual([p.id]);
      await request('searches', p.id);
      expect(await behind()).toEqual([]);
    });
  });

  describe('waiting lines', () => {
    const waiting = async () => (await check.run({ recompute: 0 })).waiting;

    /** One line for a decided job, asked for 16 minutes ago, then `set`. */
    async function lineWith(set: string) {
      const { jobId } = await decided();
      await request('job', jobId);
      await run([
        `UPDATE match_requests SET "updatedAt" = now() - interval '16 minutes'`,
        ...(set ? [`UPDATE match_requests SET ${set}`] : []),
      ]);
      return jobId;
    }

    it('reports a line ready for 16 minutes, and is not clean', async () => {
      const jobId = await lineWith('');
      const report = await check.run({ recompute: 0 });
      expect(report.waiting).toEqual([{ kind: 'job', target: jobId }]);
      expect(isClean(report)).toBe(false);
    });

    it.each([
      [
        'asked for 14 minutes ago',
        `"updatedAt" = now() - interval '14 minutes'`,
      ],
      ['at priority 1', `priority = 1`],
      ['leased', `"claimedUntil" = now() + interval '5 minutes'`],
      ['to retry later', `"notBefore" = now() + interval '5 minutes'`],
      [
        'whose retry came due 14 minutes ago',
        `"notBefore" = now() - interval '14 minutes'`,
      ],
      ['that failed', `"failedAt" = now()`],
    ])('leaves out a line %s', async (_, set) => {
      await lineWith(set);
      expect(await waiting()).toEqual([]);
    });

    it('reports a line whose lease ran out 16 minutes ago', async () => {
      const jobId = await lineWith(
        `"claimedUntil" = now() - interval '16 minutes'`,
      );
      expect(await waiting()).toEqual([{ kind: 'job', target: jobId }]);
    });

    it('leaves out a role whose post is processing', async () => {
      const jobId = await lineWith('');
      const postId = await job();
      const post = (status: string) =>
        run(
          [
            `UPDATE normalized_jobs SET kind = 'post_role', "roleKey" = 'r', "parentJobId" = '${postId}' WHERE id = '${jobId}'`,
            `UPDATE normalized_jobs SET "processingStatus" = '${status}' WHERE id = '${postId}'`,
          ],
          true,
        );
      const ofRole = async () =>
        (await waiting()).filter((l) => l.target === jobId);
      await post('processing');
      expect(await ofRole()).toEqual([]);
      await post('processed');
      expect(await ofRole()).toHaveLength(1);
    });
  });

  describe('recompute', () => {
    it('is clean on decided jobs', async () => {
      await decided();
      expect(await check.run({ recompute: 10 })).toMatchObject({
        recomputed: 1,
        differences: [],
      });
    });

    it('takes at most n jobs', async () => {
      await decided();
      const second = await job();
      await engine().matchJob(second);
      await settle();
      expect((await check.run({ recompute: 1 })).recomputed).toBe(1);
      expect((await check.run({ recompute: 10 })).recomputed).toBe(2);
    });

    it('the sample leaves out stale jobs, and an empty sample is not clean', async () => {
      const { jobId } = await decided();
      await changeUnseen(jobId);
      // An open line explains it, so nothing else is found.
      await request('job', jobId);
      const report = await check.run({ recompute: 10 });
      expect(report).toMatchObject({ stale: [], sampled: 0, recomputed: 0 });
      expect(isClean(report)).toBe(false);
    });

    it('the sample leaves out a role with a waiting force line', async () => {
      const { jobId } = await decided();
      const sampled = async () =>
        (await check.run({ recompute: 10 })).recomputed;
      await request('job', jobId);
      expect(await sampled()).toBe(1);
      await run([
        `SELECT request_match('job', '${jobId}', 'post_changed', 0, true)`,
      ]);
      expect(await sampled()).toBe(0);
      await run([
        `UPDATE match_requests SET "updatedAt" = now() - interval '2 days'`,
      ]);
      expect(await sampled()).toBe(0);
    });

    it('the sample leaves out a job with a failed line', async () => {
      const { jobId } = await decided();
      await request('job', jobId);
      await run([`UPDATE match_requests SET "failedAt" = now()`]);
      expect((await check.run({ recompute: 10 })).sampled).toBe(0);
    });

    it('reports a stored outcome changed by hand', async () => {
      const { p, jobId } = await decided();
      await run([
        `UPDATE job_matches SET outcome = CASE outcome WHEN 'rejected' THEN 'qualified' ELSE 'rejected' END`,
      ]);
      expect((await check.run({ recompute: 10 })).differences).toEqual([
        { jobId, profileId: p.id, kind: 'decision', fields: ['outcome'] },
      ]);
    });

    describe('with pay converted from EUR to USD', () => {
      const setRates = (perUsd: number) =>
        run([
          `INSERT INTO exchange_rates (currency, "perUsd", "fetchedAt") VALUES ('EUR', ${perUsd}, now()), ('USD', 1, now())
            ON CONFLICT (currency) DO UPDATE SET "perUsd" = EXCLUDED."perUsd", "fetchedAt" = now()`,
        ]);

      /** Decided at 2 USD per EUR: the fixture's 90,000 EUR passes a minimum of 100,000 USD. */
      async function decidedOnPay() {
        const p = await profile();
        await run([
          `UPDATE profiles SET "salaryMin" = 100000, "salaryCurrency" = 'USD', "salaryPeriod" = 'year'`,
        ]);
        const jobId = await job();
        await setRates(0.5);
        await engine().matchJob(jobId);
        await settle();
        return { p, jobId };
      }

      afterEach(() => run([`DELETE FROM exchange_rates`]));

      it('a moved rate is an exchange rates difference, and clean', async () => {
        const { p, jobId } = await decidedOnPay();
        await setRates(2);
        const report = await check.run({ recompute: 10 });
        expect(report.differences).toEqual([
          {
            jobId,
            profileId: p.id,
            kind: 'rates',
            fields: expect.arrayContaining(['rule:salary']),
          },
        ]);
        expect(isClean(report)).toBe(true);
      });

      it('a changed minimum that no trigger saw is a wrong decision', async () => {
        const { p, jobId } = await decidedOnPay();
        await run([`UPDATE profiles SET "salaryMin" = 900000`], true);
        const report = await check.run({ recompute: 10 });
        expect(report.stale).toEqual([]);
        expect(report.differences).toMatchObject([
          { jobId, profileId: p.id, kind: 'decision' },
        ]);
        expect(isClean(report)).toBe(false);
      });
    });

    it("reports a stored factsHash changed by hand together with its row's", async () => {
      const { jobId } = await decided();
      await run([
        `UPDATE job_facts SET "factsHash" = 'x'`,
        `UPDATE job_matches SET "factsHash" = 'x'`,
      ]);
      expect((await check.run({ recompute: 10 })).differences).toEqual([
        { jobId, profileId: null, kind: 'facts', fields: ['factsHash'] },
      ]);
    });

    describe('with a city added after the facts were saved', () => {
      const addBerlin = async (firstSeenAt = 'now()') => {
        const id = randomUUID();
        await run([
          `INSERT INTO cities (id, name, "nameKey", "countryCode", aliases, status, occurrences, "firstSeenAt")
            VALUES ('${id}', 'Berlin', 'berlin', 'DE', '{}', 'proposed', 1, ${firstSeenAt})`,
        ]);
        return id;
      };

      /** Listed in Berlin, a city nobody knew when the job was decided. */
      async function decidedInBerlin() {
        const p = await profile();
        const jobId = await job();
        const places = [{ rawItemId: 'r1', countryCode: 'DE', city: 'Berlin' }];
        await run(
          [`UPDATE normalized_jobs SET places = '${JSON.stringify(places)}'`],
          true,
        );
        await engine().matchJob(jobId);
        await settle();
        return { p, jobId };
      }

      const newCity = (jobId: string) => ({
        jobId,
        profileId: null,
        kind: 'new_city',
        fields: ['factsHash'],
      });

      afterEach(() => run([`DELETE FROM cities`]));

      it('it is a new city, and clean', async () => {
        const { jobId } = await decidedInBerlin();
        await addBerlin();
        const report = await check.run({ recompute: 10 });
        expect(report).toMatchObject({
          recomputed: 1,
          differences: [newCity(jobId)],
        });
        expect(isClean(report)).toBe(true);
      });

      it('a wrong decision on such a job is still reported', async () => {
        const { p, jobId } = await decidedInBerlin();
        await addBerlin();
        await run([
          `UPDATE job_matches SET outcome = CASE outcome WHEN 'rejected' THEN 'qualified' ELSE 'rejected' END`,
        ]);
        const report = await check.run({ recompute: 10 });
        expect(report.differences).toEqual([
          newCity(jobId),
          { jobId, profileId: p.id, kind: 'decision', fields: ['outcome'] },
        ]);
        expect(isClean(report)).toBe(false);
      });

      it('a facts difference no new city explains stays a facts difference', async () => {
        const { jobId } = await decidedInBerlin();
        // Known before the facts were saved, so they should have named it.
        await addBerlin(`now() - interval '1 day'`);
        const report = await check.run({ recompute: 10 });
        expect(report.differences).toEqual([
          { jobId, profileId: null, kind: 'facts', fields: ['factsHash'] },
        ]);
        expect(isClean(report)).toBe(false);
      });

      it('the decision leaves the city out too, not only the facts', async () => {
        const { p, jobId } = await decidedInBerlin();
        const before = new Date();
        const id = await addBerlin(`now() + interval '1 second'`);
        // On site in Germany, for a profile that wants Berlin: only the city list says that
        // Berlin is in Germany.
        const onsite = {
          arrangements: ['onsite'],
          places: [{ kind: 'country', code: 'DE' }],
          scope: { kind: 'unstated', places: [], quote: '' },
        };
        await run([
          `UPDATE cities SET status = 'approved', "approvedAt" = now()`,
          `UPDATE job_extractions SET data = jsonb_set(data, '{openings,0}', data #> '{openings,0}' || '${JSON.stringify(onsite)}'::jsonb)`,
          `UPDATE profiles SET locations = '{"remote":[],"hybrid":[],"onsite":[{"kind":"city","id":"${id}"}]}' WHERE id = '${p.id}'`,
        ]);
        const location = async (citiesSeenBy?: Date) => {
          const matcher = createMatcher(
            { db } as DatabaseService,
            () => new Date(),
            citiesSeenBy,
          );
          const fresh = await matcher.preview(jobId);
          return fresh?.rows[0].checks.find((c) => c.rule === 'location')
            ?.outcome;
        };
        expect(await location()).toBe('pass');
        expect(await location(before)).toBe('unknown');
      });
    });

    it('reports a job whose extraction can no longer be read', async () => {
      const { jobId } = await decided();
      await run([`UPDATE job_extractions SET data = '{}'::jsonb`]);
      expect(await check.run({ recompute: 10 })).toMatchObject({
        recomputed: 0,
        differences: [
          { jobId, profileId: null, kind: 'facts', fields: ['not_computed'] },
        ],
      });
    });
  });

  it('writes nothing', async () => {
    const { jobId } = await decided();
    await run([`UPDATE job_matches SET "locationRank" = 1`]);
    await request('job', jobId);
    const state = () =>
      rows(
        ['job_matches', 'job_facts', 'match_requests']
          .map(
            (t) =>
              `SELECT '${t} ' || count(*) || ' ' || max("updatedAt")::text AS v FROM ${t}`,
          )
          .join(' UNION ALL '),
      );
    const before = await state();
    expect((await check.run({ recompute: 10 })).differences).toHaveLength(1);
    expect(await state()).toEqual(before);
  });

  describe('its transaction', () => {
    const write = async (database: DatabaseService) =>
      await database.db.query(
        database.db.raw.sql`DELETE FROM match_requests RETURNING id`
          .returnsRow({ id: 'pg/uuid@1' })
          .build(),
      );
    const flip = `UPDATE job_matches SET outcome = CASE outcome WHEN 'rejected' THEN 'qualified' ELSE 'rejected' END, "decidedAt" = now()`;

    it('refuses a write', async () => {
      await expect(inReadOnlyTransaction(db, write)).rejects.toThrow(
        /read-only/,
      );
    });

    it('leaves the connection writable after it ends or fails halfway', async () => {
      const single = createDatabaseClient(config);
      const state = async () => {
        const [row] = await single.query(
          single.raw.sql`SELECT pg_backend_pid()::text AS pid,
              current_setting('default_transaction_read_only') AS ro`
            .returnsRow({ pid: 'pg/text@1', ro: 'pg/text@1' })
            .build(),
        );
        return row;
      };
      try {
        const before = await state();
        expect(before.ro).toBe('off');
        await checkMatches(single, { recompute: 5 });
        // The same connection (pid) as the check used, writable.
        expect(await state()).toEqual(before);
        await expect(inReadOnlyTransaction(single, write)).rejects.toThrow();
        expect(await state()).toEqual(before);
      } finally {
        await single.close();
      }
    });

    it('sees a decision the engine saved during the run', async () => {
      await decided();
      await run([flip]);
      const report = await inReadOnlyTransaction(db, (database, now) => {
        const real = createMatcher(database, () => now);
        return new MatchCheckService(
          new PrismaMatchCheckRepository(
            database,
            new PrismaMatcherRepository(
              database,
              new PrismaRatesRepository(database),
            ),
          ),
          () => ({
            preview: async (id) => {
              await engine().matchJob(id, { force: true });
              return real.preview(id);
            },
          }),
        ).run({ recompute: 5 });
      });
      expect(report).toMatchObject({ recomputed: 1, differences: [] });
    });

    it('counts a change made during the run as recent', async () => {
      const { jobId } = await decided();
      const report = await inReadOnlyTransaction(db, async (database, now) => {
        await run([
          `UPDATE normalized_jobs SET location = 'Paris, France', "updatedAt" = now() WHERE id = '${jobId}'`,
          `DELETE FROM match_requests`,
        ]);
        return createMatchCheck(database, now).run({ recompute: 5 });
      });
      expect(report).toMatchObject({ stale: [], recomputed: 0 });
    });

    it('is quiet for a listing that expires during the run', async () => {
      const { jobId } = await decided();
      await run([
        `UPDATE normalized_jobs SET "expiresAt" = clock_timestamp() + interval '1 second'`,
      ]);
      const [preview, report] = await inReadOnlyTransaction(
        db,
        async (database, now) => {
          await new Promise((resolve) => setTimeout(resolve, 1200));
          const open = await createMatcher(database, () => now).preview(jobId);
          // Matched once more by hand, its facts now say closed.
          await engine().matchJob(jobId, { force: true });
          return [
            open,
            await createMatchCheck(database, now).run({ recompute: 5 }),
          ] as const;
        },
      );
      expect(preview).not.toBeNull();
      expect(report).toMatchObject({
        stale: [],
        recomputed: 0,
        differences: [],
      });
    });
  });
});
