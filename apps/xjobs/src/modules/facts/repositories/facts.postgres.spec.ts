import { randomUUID } from 'node:crypto';
import {
  createDatabaseClient,
  type DatabaseClient,
  processorListsSeed,
} from '@xjobs/database';
import type { DatabaseService } from 'src/database';
import type { SeedEnvironmentVariables } from 'src/config';
import { fixtureDocument } from 'src/modules/processor/schema/fixture.testing';
import { combineFacts } from '../rules/combine';
import { listingFacts } from '../rules/listing';
import { FactsService, hashFacts } from '../services/facts.service';
import { PrismaPlaceVocabularyRepository } from '../places/place-vocabulary.repository';
import { PrismaVocabRepository } from 'src/modules/processor/repositories/vocab.repository';
import { FACTS_VERSION } from '../config/facts.config';
import { PrismaFactsRepository, type SavedFacts } from './facts.repository';
import { bumpCountryJobs } from './country-jobs';
import { STALE_FACTS } from 'src/modules/matcher/repositories/staleness.sql';

/**
 * Needs PROCESSOR_TEST_DATABASE_URL: a disposable `processor_test` database on
 * 127.0.0.1, migrated to the current contract. Truncates its tables.
 */
const url = process.env.PROCESSOR_TEST_DATABASE_URL;
const t0 = new Date('2026-11-01T08:00:00Z');

describe.skipIf(!url)('facts repository in PostgreSQL', () => {
  let db: DatabaseClient;
  let repo: PrismaFactsRepository;

  async function sql(statement: TemplateStringsArray): Promise<void> {
    await db.execute(db.raw.sql(statement).affectedCount().build());
  }

  async function job(
    over: { countryCode?: string; contractType?: string } = {},
  ) {
    const row = await db.orm.public.NormalizedJob.create({
      jobKey: randomUUID(),
      kind: 'job',
      status: 'active',
      mergedIntoId: null,
      title: 'Backend Engineer',
      companyName: 'Acme',
      location: 'Paris, France',
      contractType: over.contractType ?? 'Full-time',
      experienceLevel: 'Mid-Senior level',
      salaryText: null,
      salaryMin: 50000,
      salaryMax: 60000,
      salaryCurrency: 'EUR',
      salaryPeriod: 'YEAR',
      salaryProvidedByEmployer: true,
      workplaceType: 'onsite',
      countryCode: over.countryCode ?? 'FR',
      descriptionText: 'We build things.',
      postingUrl: `https://example.com/${randomUUID()}`,
      closed: false,
      fieldSources: {},
      firstSeenAt: t0,
      lastSeenAt: t0,
      processingStatus: 'processed',
      processingReason: null,
      processingRequestedAt: t0,
      normalizerVersion: 1,
    });
    const ex = await db.orm.public.JobExtraction.create({
      jobId: row.id,
      inputHash: randomUUID(),
      schemaVersion: 3,
      promptHash: 'p',
      decisionModel: 'd',
      extractionModel: 'e',
      data: fixtureDocument() as never,
      needsReview: false,
      arrangement: null,
      seniority: null,
      roleKind: null,
      contractType: null,
      engagement: null,
      isSoftwareEngineeringRole: null,
      worldwide: false,
      regionCodes: [],
      countryCodes: [],
      cityIds: [],
      techTags: [],
      mainStackTags: [],
      requiredTags: [],
      niceTags: [],
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      costUsd: '0',
    });
    await db.orm.public.NormalizedJob.where({ id: row.id }).updateAll({
      currentExtractionId: ex.id,
    });
    return { jobId: row.id, extractionId: ex.id };
  }

  function saved(
    j: { jobId: string; extractionId: string },
    conflictFields: Array<'arrangement' | 'salary'> = [],
  ): SavedFacts {
    const vocab = {
      regions: new Set(['EMEA']),
      countries: new Set(['FR']),
      cities: new Map(),
      countryNames: new Map(),
      cityCountries: new Map(),
      cityNames: new Map(),
      regionCountries: new Map([['EMEA', new Set(['FR'])]]),
    };
    const { facts } = combineFacts({
      extraction: fixtureDocument(),
      listing: listingFacts(
        {
          workplaceType: null,
          countryCode: null,
          regionCode: null,
          city: null,
          geoId: null,
          location: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          salaryPeriod: null,
          salaryProvidedByEmployer: null,
          experienceLevel: null,
          contractType: null,
          expiresAt: null,
          places: null,
        },
        vocab,
      ),
      vocab,
      now: t0,
      descriptionText: null,
    });
    return {
      ...j,
      builtAt: t0,
      inputVersion: 0,
      factsVersion: FACTS_VERSION,
      factsHash: hashFacts(facts),
      facts,
      closed: false,
      conflicts: conflictFields.map((field) => ({
        field,
        listingValue: 'a',
        descriptionValue: 'b',
        quote: 'q',
        winner: 'description' as const,
      })),
    };
  }

  /** The job's facts row and conflicts as stored. */
  async function stored(jobId: string) {
    return {
      facts: await db.orm.public.JobFacts.where({ jobId }).first(),
      conflicts: await db.orm.public.JobFactConflict.where({ jobId }).all(),
    };
  }

  async function counters(): Promise<
    Map<string, { version: number; updatedAt: Date }>
  > {
    const rows = await db.orm.public.NormalizedJob.all();
    return new Map(
      rows.map((r) => [
        r.id,
        { version: r.factsInputVersion, updatedAt: r.updatedAt },
      ]),
    );
  }

  /** Runs the bump: the jobs whose counter rose by one, and how many it says it raised. */
  async function bump(countryCode: string) {
    const before = await counters();
    const count = await db.transaction((tx) =>
      bumpCountryJobs(tx, countryCode),
    );
    const after = await counters();
    const raised: string[] = [];
    for (const [id, row] of after) {
      const old = before.get(id)!;
      expect(row.updatedAt).toEqual(old.updatedAt);
      if (row.version === old.version) continue;
      expect(row.version).toBe(old.version + 1);
      raised.push(id);
    }
    return { count, raised: raised.sort() };
  }

  beforeAll(async () => {
    const target = new URL(url!);
    if (
      target.hostname !== '127.0.0.1' ||
      target.pathname !== '/processor_test'
    )
      throw new Error('Use a disposable localhost processor_test database');
    db = createDatabaseClient({
      url: url!,
      connectionTimeoutMs: 3000,
      idleTimeoutMs: 1000,
      slowQueryMs: 60000,
      logQueries: false,
    });
    repo = new PrismaFactsRepository({ db } as DatabaseService);
    await sql`TRUNCATE processing_attempts, job_extractions, cities, region_countries, tech_tags, regions, countries, role_kinds, seniorities, arrangements, contract_types, engagements, junk_flags CASCADE`;
    await db.transaction((tx) =>
      processorListsSeed.run(tx, {} as SeedEnvironmentVariables),
    );
  }, 120_000);
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    await sql`TRUNCATE job_fact_conflicts, job_facts, job_matches, processing_attempts, job_extractions, normalized_job_sources, normalized_jobs CASCADE`;
  });

  it('loadInputs selects the listing columns, including contractType', async () => {
    const j = await job();
    const inputs = await repo.loadInputs(j.jobId);
    expect(inputs).toMatchObject({
      extractionId: j.extractionId,
      schemaVersion: 3,
      descriptionText: 'We build things.',
      listing: {
        workplaceType: 'onsite',
        countryCode: 'FR',
        contractType: 'Full-time',
        salaryMin: 50000,
        salaryProvidedByEmployer: true,
      },
    });
    const [{ updatedAt }] = await db.query(
      db.raw
        .sql`SELECT "updatedAt" FROM normalized_jobs WHERE id = ${j.jobId}::uuid`
        .returnsRow({ updatedAt: 'pg/timestamptz-date@1' })
        .build(),
    );
    expect(inputs?.jobUpdatedAt).toEqual(updatedAt);
    const [{ createdAt }] = await db.query(
      db.raw
        .sql`SELECT "createdAt" FROM job_extractions WHERE id = ${j.extractionId}::uuid`
        .returnsRow({ createdAt: 'pg/timestamptz-date@1' })
        .build(),
    );
    expect(inputs?.extractedAt).toEqual(createdAt);
  });

  it('loadInputs reads the places list, null when the row has none', async () => {
    const j = await job();
    expect((await repo.loadInputs(j.jobId))?.listing.places).toBeNull();
    const places = [
      { rawItemId: 'r1', countryCode: 'FR', location: 'Paris, France' },
      { rawItemId: 'r2', countryCode: 'DE', location: 'Berlin, Germany' },
    ];
    await db.execute(
      db.raw
        .sql`UPDATE normalized_jobs SET places = ${JSON.stringify(places)}::jsonb WHERE id = ${j.jobId}::uuid`
        .affectedCount()
        .build(),
    );
    expect((await repo.loadInputs(j.jobId))?.listing.places).toEqual(places);
  });

  it('bumpCountryJobs also raises a job one of whose places is in the country', async () => {
    const listed = await job({ countryCode: 'DE' });
    const elsewhere = await job({ countryCode: 'DE' });
    for (const j of [listed, elsewhere]) await repo.save(saved(j));
    const setPlaces = (j: { jobId: string }, codes: string[]) =>
      db.execute(
        db.raw
          .sql`UPDATE normalized_jobs SET places = ${JSON.stringify(codes.map((countryCode, i) => ({ rawItemId: `r${i}`, countryCode })))}::jsonb WHERE id = ${j.jobId}::uuid`
          .affectedCount()
          .build(),
      );
    await setPlaces(listed, ['DE', 'FR']);
    await setPlaces(elsewhere, ['DE', 'US']);
    expect(await bump('FR')).toEqual({
      count: 1,
      raised: [listed.jobId],
    });
  });

  it('save stores the given builtAt, not the time of the save', async () => {
    const j = await job();
    const builtAt = new Date('2026-10-01T10:00:00.123Z');
    await repo.save({ ...saved(j), builtAt });
    const [row] = await db.query(
      db.raw
        .sql`SELECT "builtAt" FROM job_facts WHERE "jobId" = ${j.jobId}::uuid`
        .returnsRow({ builtAt: 'pg/timestamptz-date@1' })
        .build(),
    );
    expect(row.builtAt).toEqual(builtAt);
  });

  it('loadInputs returns null without a current extraction', async () => {
    const j = await job();
    await db.execute(
      db.raw
        .sql`UPDATE normalized_jobs SET "currentExtractionId" = NULL WHERE id = ${j.jobId}::uuid`
        .affectedCount()
        .build(),
    );
    expect(await repo.loadInputs(j.jobId)).toBeNull();
  });

  it('loads and saves the input version', async () => {
    const j = await job();
    const storedVersion = async () => {
      const [row] = await db.query(
        db.raw
          .sql`SELECT "inputVersion" FROM job_facts WHERE "jobId" = ${j.jobId}::uuid`
          .returnsRow({ inputVersion: 'pg/int4@1' })
          .build(),
      );
      return row.inputVersion;
    };
    expect((await repo.loadInputs(j.jobId))?.inputVersion).toBe(0);
    await repo.save(saved(j));
    expect(await storedVersion()).toBe(0);
    await sql`UPDATE normalized_jobs SET location = 'Lyon, France'`;
    const inputs = await repo.loadInputs(j.jobId);
    expect(inputs?.inputVersion).toBe(1);
    await repo.save({ ...saved(j), inputVersion: inputs!.inputVersion });
    expect(await storedVersion()).toBe(1);
  });

  it('a change between load and save is refused, and the facts stay stale', async () => {
    const j = await job();
    const stale = async () => {
      const [row] = await db.query(
        db.raw.sql`SELECT ${STALE_FACTS(db.raw)} AS stale
          FROM normalized_jobs j LEFT JOIN job_facts f ON f."jobId" = j.id
          WHERE j.id = ${j.jobId}::uuid`
          .returnsRow({ stale: 'pg/bool@1' })
          .build(),
      );
      return row.stale;
    };
    const save = async () => {
      const inputs = await repo.loadInputs(j.jobId);
      return () =>
        repo.save({ ...saved(j), inputVersion: inputs!.inputVersion });
    };
    const first = await save();
    expect(await first()).toBe(true);
    expect(await stale()).toBe(false);

    const late = await save();
    // An ingest write lands between the load and the save.
    await sql`UPDATE normalized_jobs SET location = 'Lyon, France'`;
    expect(await late()).toBe(false);
    expect(await stale()).toBe(true);
  });

  it('save refuses facts read before an input changed', async () => {
    const j = await job();
    await repo.save(saved(j, ['arrangement']));
    const before = await stored(j.jobId);
    const inputs = await repo.loadInputs(j.jobId);
    await sql`UPDATE normalized_jobs SET city = 'Lyon'`;
    expect(
      await repo.save({
        ...saved(j, ['salary']),
        factsHash: 'late',
        inputVersion: inputs!.inputVersion,
      }),
    ).toBe(false);
    expect(await stored(j.jobId)).toEqual(before);
  });

  it('save refuses facts of an older extraction', async () => {
    const j = await job();
    await repo.save(saved(j, ['arrangement']));
    const before = await stored(j.jobId);
    // Another job's extraction stands in for the newer one.
    const { extractionId } = await job();
    await db.orm.public.NormalizedJob.where({ id: j.jobId }).updateAll({
      currentExtractionId: extractionId,
    });
    expect(
      await repo.save({ ...saved(j, ['salary']), factsHash: 'late' }),
    ).toBe(false);
    expect(await stored(j.jobId)).toEqual(before);
  });

  it('save returns false for a deleted job', async () => {
    const j = await job();
    await sql`UPDATE normalized_jobs SET "currentExtractionId" = NULL`;
    await sql`DELETE FROM job_extractions`;
    await sql`DELETE FROM normalized_jobs`;
    expect(await repo.save(saved(j))).toBe(false);
    expect(await stored(j.jobId)).toEqual({ facts: null, conflicts: [] });
  });

  it('save then current round-trips', async () => {
    const j = await job();
    expect(await repo.current(j.jobId)).toBeNull();
    const row = saved(j);
    await repo.save(row);
    expect(await repo.current(j.jobId)).toEqual({
      factsHash: row.factsHash,
      factsVersion: FACTS_VERSION,
    });
  });

  it('conflicts are replaced, not appended', async () => {
    const j = await job();
    await repo.save(saved(j, ['arrangement', 'salary']));
    await repo.save(saved(j, ['salary']));
    const rows = await db.orm.public.JobFactConflict.where({
      jobId: j.jobId,
    }).all();
    expect(rows.map((r) => r.field)).toEqual(['salary']);
  });

  it('bumpCountryJobs also raises a job whose country appears only in its description places', async () => {
    const city = await job({ countryCode: 'DE' });
    const country = await job({ countryCode: 'DE' });
    const elsewhere = await job({ countryCode: 'DE' });
    for (const j of [city, country, elsewhere]) await repo.save(saved(j));
    const places = async (
      j: { jobId: string },
      list: Record<string, unknown>[],
    ) =>
      db.execute(
        db.raw.sql`UPDATE job_facts SET facts = jsonb_set(facts, '{openings}',
            jsonb_build_array(jsonb_set(facts->'openings'->0, '{places}', ${JSON.stringify(list)}::jsonb)))
          WHERE "jobId" = ${j.jobId}::uuid`
          .affectedCount()
          .build(),
      );
    await places(city, [
      { kind: 'city', name: 'Lyon', countryCode: 'FR', cityId: null },
    ]);
    await places(country, [{ kind: 'country', code: 'FR' }]);
    await places(elsewhere, [
      { kind: 'city', name: 'Berlin', countryCode: 'DE', cityId: null },
      { kind: 'region', code: 'EMEA' },
    ]);
    expect(await bump('FR')).toEqual({
      count: 2,
      raised: [city.jobId, country.jobId].sort(),
    });
  });

  it('bumpCountryJobs also raises a job whose country appears only in its hiring scope or company places', async () => {
    const scoped = await job({ countryCode: 'DE' });
    const company = await job({ countryCode: 'DE' });
    const elsewhere = await job({ countryCode: 'DE' });
    for (const j of [scoped, company, elsewhere]) await repo.save(saved(j));
    const set = async (j: { jobId: string }, path: string, value: unknown) =>
      db.execute(
        db.raw
          .sql`UPDATE job_facts SET facts = jsonb_set(facts, ${path}::text[], ${JSON.stringify(value)}::jsonb)
          WHERE "jobId" = ${j.jobId}::uuid`
          .affectedCount()
          .build(),
      );
    await set(scoped, '{openings,0,scope}', {
      kind: 'stated',
      places: [{ kind: 'city', name: 'Lyon', countryCode: 'FR', cityId: null }],
      quote: 'Remote (Lyon)',
    });
    await set(company, '{companyLocation}', {
      places: [{ kind: 'country', code: 'FR' }],
      quote: 'HQ in France',
    });
    await set(elsewhere, '{openings,0,scope}', {
      kind: 'stated',
      places: [{ kind: 'country', code: 'DE' }],
      quote: 'Remote (DE)',
    });
    expect(await bump('FR')).toEqual({
      count: 2,
      raised: [scoped.jobId, company.jobId].sort(),
    });
  });

  it('bumpCountryJobs raises the country only', async () => {
    const fr = await job({ countryCode: 'FR' });
    const de = await job({ countryCode: 'DE' });
    await repo.save(saved(fr));
    await repo.save(saved(de));
    expect(await bump('FR')).toEqual({
      count: 1,
      raised: [fr.jobId],
    });
  });

  describe('a changed city list', () => {
    const database = () => ({ db }) as DatabaseService;
    const vocab = () => new PrismaVocabRepository(database());
    const places = () => new PrismaPlaceVocabularyRepository(database());

    beforeEach(async () => {
      await sql`TRUNCATE cities CASCADE`;
    });

    /** Builds a job listed in a French city and in Germany, with one facts service throughout. */
    async function listedIn(city: string) {
      const { jobId } = await job();
      const listed = [
        { rawItemId: 'r1', countryCode: 'FR', city },
        { rawItemId: 'r2', countryCode: 'DE', city: null },
      ];
      await db.execute(
        db.raw
          .sql`UPDATE normalized_jobs SET places = ${JSON.stringify(listed)}::jsonb WHERE id = ${jobId}::uuid`
          .affectedCount()
          .build(),
      );
      const service = new FactsService(repo, places(), () => t0);
      return async () => {
        const built = await service.build(jobId);
        if (built.status !== 'built') throw new Error(built.status);
        return built.facts.listingPlaces;
      };
    }

    const propose = async (name: string) =>
      (await vocab().upsertCities([{ name, countryCode: 'FR' }])).get(
        `${name}|FR`,
      )!;

    it('a spelling added to a city is read by the next build', async () => {
      const lyon = await propose('Lyon');
      await vocab().approveCity(lyon);
      const build = await listedIn('Lugdunum');
      expect(JSON.stringify(await build())).not.toContain(lyon);
      expect(await vocab().aliasCity(lyon, 'Lugdunum')).toEqual({
        changed: true,
        affectedJobs: 1,
      });
      expect(JSON.stringify(await build())).toContain(lyon);
    });

    it('a city proposed after the first build is read by the next one', async () => {
      const build = await listedIn('Lyon');
      await build();
      const lyon = await propose('Lyon');
      expect(JSON.stringify(await build())).toContain(lyon);
    });

    it('the signature moves with every change that can move a place, and with no other', async () => {
      const signature = () => places().citiesSignature();
      const seen = [await signature()];
      const lyon = await propose('Lyon');
      seen.push(await signature());
      await propose('Lyon');
      await sql`UPDATE cities SET occurrences = occurrences + 1, "approvedAt" = now(), "geonamesId" = 1`;
      expect(await signature()).toBe(seen.at(-1));

      await vocab().approveCity(lyon);
      seen.push(await signature());
      await vocab().aliasCity(lyon, 'Lugdunum');
      seen.push(await signature());
      // The same letters, split otherwise.
      await sql`UPDATE cities SET aliases = ARRAY['Lug,dunum']`;
      seen.push(await signature());
      await sql`UPDATE cities SET aliases = ARRAY['Lug', 'dunum']`;
      seen.push(await signature());
      await sql`UPDATE cities SET name = 'Lyons'`;
      seen.push(await signature());
      const paris = await propose('Paris');
      seen.push(await signature());
      // One removed and another added: as many cities as before.
      await vocab().rejectCity(paris);
      await propose('Nice');
      seen.push(await signature());
      expect(new Set(seen).size).toBe(seen.length);
    });
  });
});
