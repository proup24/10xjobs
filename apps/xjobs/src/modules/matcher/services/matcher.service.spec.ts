import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlaceVocabularyRepository } from 'src/modules/facts/places/place-vocabulary.repository';
import type { PlaceVocabulary } from 'src/modules/facts/places/resolver';
import type { ListingRow } from 'src/modules/facts/rules/listing';
import { FactsService } from 'src/modules/facts/services/facts.service';
import { MemoryFactsRepository } from 'src/modules/facts/testing/memory-facts.repository';
import { fixtureDocument } from 'src/modules/processor/schema/fixture.testing';
import { Channel } from 'src/common/enums';
import type { PlaceEntry } from 'src/modules/ingest/normalize/merge';
import { MATCHER_VERSION } from '../config/matcher.config';
import { exampleProfile, tierIdx } from '../rules/fixtures.testing';
import { MemoryMatcherRepository } from '../testing/memory-matcher.repository';
import { MatcherService } from './matcher.service';

const vocab: PlaceVocabulary = {
  regions: new Set(),
  countries: new Set(),
  cities: new Map(),
  countryNames: new Map(),
  cityCountries: new Map(),
  cityNames: new Map(),
  regionCountries: new Map(),
};

class StubVocabulary extends PlaceVocabularyRepository {
  signature = 's1';
  citiesSignature(): Promise<string> {
    return Promise.resolve(this.signature);
  }
  load(): Promise<PlaceVocabulary> {
    return Promise.resolve(vocab);
  }
}

const listing = (p: Partial<ListingRow> = {}): ListingRow => ({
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
  ...p,
});

const NOW = new Date('2026-11-12T12:00:00Z');
/** The matcher clock's start. */
const START = 1_000_000;
const DAY = 86_400_000;

function setup(
  over: {
    schemaVersion?: number;
    listing?: ListingRow;
    extraction?: unknown;
    places?: PlaceEntry[];
  } = {},
) {
  const repo = new MemoryMatcherRepository();
  const factsRepo = new MemoryFactsRepository();
  repo.candidates.set('job-1', {
    extractionId: 'ext-1',
    inputVersion: 0,
    kind: 'job',
    post: null,
    places: over.places ?? null,
  });
  factsRepo.inputs.set('job-1', {
    extractionId: 'ext-1',
    extraction: over.extraction ?? fixtureDocument(),
    schemaVersion: over.schemaVersion ?? 3,
    extractedAt: NOW,
    jobUpdatedAt: NOW,
    inputVersion: 0,
    descriptionText: null,
    listing: over.listing ?? listing(),
  });
  repo.profiles = [
    exampleProfile(),
    { ...exampleProfile(), id: 'profile-2', userId: 'user-2' },
  ];
  // A role job of a post, decided like a listing plus the post checks.
  repo.candidates.set('role-1', {
    extractionId: 'ext-r',
    inputVersion: 0,
    kind: 'post_role',
    post: {
      postId: 'post-1',
      extractionId: 'ext-p',
      verdictConfidence: 'sure',
      authors: [{ key: 'profile:jane-doe', name: 'Jane Doe' }],
      postedAt: new Date(START - 2 * DAY),
    },
    places: null,
  });
  factsRepo.inputs.set('role-1', {
    extractionId: 'ext-r',
    extraction: fixtureDocument(),
    schemaVersion: 3,
    extractedAt: NOW,
    jobUpdatedAt: NOW,
    inputVersion: 0,
    descriptionText: null,
    listing: listing(),
  });
  // The matcher's repository reads the facts the facts' repository stored.
  const saveFacts = factsRepo.save.bind(factsRepo);
  factsRepo.save = async (row) => {
    const saved = await saveFacts(row);
    if (saved) repo.factsHashes.set(row.jobId, row.factsHash);
    return saved;
  };
  const vocabulary = new StubVocabulary();
  const facts = new FactsService(factsRepo, vocabulary, () => NOW);
  let now = START;
  const service = new MatcherService(repo, facts, vocabulary, () => now);
  const input = factsRepo.inputs.get('job-1');
  if (!input) throw new Error('no inputs');
  return {
    repo,
    factsRepo,
    input,
    service,
    vocabulary,
    advance: (ms: number) => (now += ms),
  };
}

describe('MatcherService', () => {
  it('matchJob reports an unreadable extraction, writing nothing', async () => {
    const { repo, factsRepo, service } = setup({
      extraction: { version: 3, junk: true },
    });
    expect(await service.matchJob('job-1')).toEqual({
      status: 'unreadable',
    });
    expect(factsRepo.saves).toBe(0);
    expect(repo.rows).toEqual([]);
  });

  it('reports not_matchable without upserting', async () => {
    const { repo, service } = setup();
    expect(await service.matchJob('missing')).toEqual({
      status: 'not_matchable',
    });
    expect(repo.upserts).toHaveLength(0);
  });

  describe('inputs that change during a run', () => {
    it('matchJob starts again when a save is outdated', async () => {
      const { repo, service } = setup();
      const candidates = vi.spyOn(repo, 'loadCandidate');
      const profiles = vi.spyOn(repo, 'listPublishedProfiles');
      repo.outdatedSaves = 2;
      expect(await service.matchJob('job-1')).toMatchObject({
        status: 'matched',
        profiles: 2,
      });
      expect(candidates).toHaveBeenCalledTimes(3);
      expect(profiles).toHaveBeenCalledTimes(3);
      expect(repo.rows).toHaveLength(2);
    });

    it('matchJob gives up after 3 restarts', async () => {
      const { repo, service } = setup();
      const candidates = vi.spyOn(repo, 'loadCandidate');
      repo.outdatedSaves = Infinity;
      await expect(service.matchJob('job-1')).rejects.toThrow(
        'inputs changed during every run',
      );
      expect(candidates).toHaveBeenCalledTimes(4);
      expect(repo.rows).toEqual([]);
    });

    it('starts again when the facts are outdated', async () => {
      const { repo, factsRepo, service } = setup();
      const candidates = vi.spyOn(repo, 'loadCandidate');
      vi.spyOn(factsRepo, 'save').mockResolvedValueOnce(false);
      expect(await service.matchJob('job-1')).toMatchObject({ profiles: 2 });
      expect(candidates).toHaveBeenCalledTimes(2);
      expect(repo.upserts).toHaveLength(1);
    });

    it('starts again when the job changed between the candidate and the facts', async () => {
      const { repo, factsRepo, service } = setup();
      const candidate = repo.candidates.get('job-1')!;
      const input = factsRepo.inputs.get('job-1')!;
      const load = vi
        .spyOn(repo, 'loadCandidate')
        .mockImplementationOnce(() => {
          // The first run holds the old places; everything it reads next is new.
          input.inputVersion = 1;
          repo.candidates.set('job-1', { ...candidate, inputVersion: 1 });
          return Promise.resolve(candidate);
        });
      expect(await service.matchJob('job-1')).toMatchObject({ profiles: 2 });
      expect(load).toHaveBeenCalledTimes(2);
      expect(repo.upserts).toHaveLength(1);
    });

    it('starts again, facts included, when another run stored other facts', async () => {
      const { repo, factsRepo, service } = setup();
      const { listPublishedProfiles } = repo;
      vi.spyOn(repo, 'listPublishedProfiles').mockImplementationOnce((opts) => {
        repo.factsHashes.set('job-1', 'other');
        return listPublishedProfiles.call(repo, opts);
      });
      expect(await service.matchJob('job-1')).toMatchObject({ profiles: 2 });
      expect(factsRepo.saves).toBe(2);
      expect(repo.upserts).toHaveLength(2);
      expect(repo.rows).toHaveLength(2);
    });

    it('a job deleted during the run is not matchable', async () => {
      const { repo, factsRepo, service } = setup();
      vi.spyOn(factsRepo, 'save').mockImplementationOnce(() => {
        repo.candidates.delete('job-1');
        return Promise.resolve(false);
      });
      expect(await service.matchJob('job-1')).toEqual({
        status: 'not_matchable',
      });
    });

    it('saves with the inputs it read, the author keys sorted', async () => {
      const { repo, factsRepo, service } = setup();
      const upsert = vi.spyOn(repo, 'upsertMatches');
      repo.candidates.get('role-1')!.post!.authors = [
        { key: 'profile:sam-lee', name: 'Sam Lee' },
        { key: 'company:acme', name: 'Acme' },
      ];
      await service.matchJob('role-1');
      await service.matchJob('job-1');
      const hashOf = (jobId: string) => factsRepo.rows.get(jobId)!.factsHash;
      expect(upsert.mock.calls.map(([jobId, , read]) => [jobId, read])).toEqual(
        [
          [
            'role-1',
            {
              inputVersion: 0,
              extractionId: 'ext-r',
              factsHash: hashOf('role-1'),
              post: {
                postId: 'post-1',
                extractionId: 'ext-p',
                authorKeys: ['company:acme', 'profile:sam-lee'],
              },
            },
          ],
          [
            'job-1',
            {
              inputVersion: 0,
              extractionId: 'ext-1',
              factsHash: hashOf('job-1'),
              post: null,
            },
          ],
        ],
      );
    });
  });

  it('builds facts before deciding', async () => {
    const { repo, factsRepo, service } = setup();
    await service.matchJob('job-1');
    const built = factsRepo.rows.get('job-1');
    expect(built?.extractionId).toBe('ext-1');
    const rows = await repo.matchesForJob('job-1');
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.factsHash === built?.factsHash)).toBe(true);
  });

  it('skips a job whose extraction is v2', async () => {
    const { repo, factsRepo, service } = setup({ schemaVersion: 2 });
    expect(await service.matchJob('job-1')).toEqual({
      status: 'not_matchable',
    });
    expect(factsRepo.rows.has('job-1')).toBe(false);
    expect(repo.upserts).toHaveLength(0);
  });

  it('keeps rows of an expired job', async () => {
    const { repo, factsRepo, input, service } = setup();
    await service.matchJob('job-1');
    const before = await repo.matchesForJob('job-1');
    repo.upserts.length = 0;
    input.listing.expiresAt = new Date(NOW.getTime() - 1);
    expect(await service.matchJob('job-1', { force: true })).toEqual({
      status: 'closed',
    });
    expect(factsRepo.rows.get('job-1')?.closed).toBe(true);
    expect(repo.upserts).toEqual([]);
    expect(await repo.matchesForJob('job-1')).toEqual(before);
  });

  it('decides every stale profile and stores extractionId, factsHash and version', async () => {
    const { repo, service } = setup();
    const out = await service.matchJob('job-1');
    expect(out.status).toBe('matched');
    const rows = await repo.matchesForJob('job-1');
    expect(rows.map((r) => r.profileId).sort()).toEqual([
      'profile-1',
      'profile-2',
    ]);
    expect(rows.every((r) => r.extractionId === 'ext-1')).toBe(true);
    expect(repo.rows.every((r) => r.matcherVersion === MATCHER_VERSION)).toBe(
      true,
    );
  });

  it('skips current profiles unless forced', async () => {
    const { repo, service } = setup();
    await service.matchJob('job-1');
    const again = await service.matchJob('job-1');
    expect(again).toEqual({
      status: 'matched',
      profiles: 0,
      qualified: 0,
      deliveryIds: [],
      emailIds: [],
    });
    const forced = await service.matchJob('job-1', { force: true });
    expect(forced).toMatchObject({ status: 'matched', profiles: 2 });
    expect(repo.upserts).toHaveLength(2);
  });

  it('decides again when the facts change', async () => {
    const { input, service } = setup();
    await service.matchJob('job-1');
    const doc = fixtureDocument();
    doc.seniority.value = 'junior';
    input.extraction = doc;
    expect(await service.matchJob('job-1')).toMatchObject({
      status: 'matched',
      profiles: 2,
    });
  });

  it("records the profile's matchVersion and the user's eligibility version it read", async () => {
    const { repo, service } = setup();
    repo.profiles[0] = {
      ...exampleProfile(),
      matchVersion: 7,
      eligibilityVersion: 4,
    };
    await service.matchJob('job-1');
    const [row] = (await repo.matchesForJob('job-1')).filter(
      (r) => r.profileId === 'profile-1',
    );
    expect(row).toMatchObject({ profileVersion: 7, eligibilityVersion: 4 });
  });

  it('decides again only the profile that was edited', async () => {
    const { repo, service } = setup();
    await service.matchJob('job-1');
    const edited = exampleProfile();
    edited.matchVersion += 1;
    repo.profiles[0] = edited;
    expect(await service.matchJob('job-1')).toMatchObject({ profiles: 1 });
    expect(await service.matchJob('job-1')).toMatchObject({ profiles: 0 });
  });

  it('decides again the profiles of a user whose eligibility changed', async () => {
    const { repo, service } = setup();
    await service.matchJob('job-1');
    repo.profiles[1] = {
      ...exampleProfile(),
      id: 'profile-2',
      userId: 'user-2',
      eligibilityVersion: 1,
    };
    expect(await service.matchJob('job-1')).toMatchObject({ profiles: 1 });
    expect(await service.matchJob('job-1')).toMatchObject({ profiles: 0 });
  });

  it('counts qualified rows', async () => {
    const { repo, service } = setup();
    const out = await service.matchJob('job-1');
    const stored = await repo.matchesForJob('job-1');
    expect(out).toEqual({
      status: 'matched',
      profiles: 2,
      qualified: stored.filter((r) => r.outcome === 'qualified').length,
      deliveryIds: [],
      emailIds: [],
    });
  });

  describe('a job posted in several places', () => {
    const US = '00000000-0000-4000-8000-0000000000e1';
    const CA = '00000000-0000-4000-8000-0000000000e2';
    const entry = (
      rawItemId: string,
      countryCode: string,
      postedAt: string,
    ): PlaceEntry => ({
      rawItemId,
      channel: Channel.LINKEDIN_JOB_BOARD,
      location: null,
      city: null,
      state: null,
      countryCode,
      regionCode: null,
      geoId: null,
      applyUrl: null,
      postingUrl: `https://www.linkedin.com/jobs/view/${countryCode}`,
      closed: false,
      postedAt,
      firstSeenAt: postedAt,
    });
    const places = [
      entry(US, 'US', '2026-11-01T10:00:00.000Z'),
      entry(CA, 'CA', '2026-11-12T10:00:00.000Z'),
    ];
    /** A remote opening with no scope: the listing's places become its scope. */
    const extraction = () => {
      const doc = fixtureDocument();
      doc.openings[0].scope = { kind: 'unstated', places: [], quote: '' };
      doc.openings[0].timezones = [];
      return doc;
    };

    // The listing's places resolve only to approved countries.
    afterEach(() => vocab.countries.clear());

    function placesSetup() {
      vocab.countries.add('US');
      vocab.countries.add('CA');
      const s = setup({
        extraction: extraction(),
        listing: listing({ places }),
        places,
      });
      s.repo.context = { ...s.repo.context, places: tierIdx };
      const base = {
        ...exampleProfile(),
        position: 'backend',
        acceptsOtherPostingLanguages: true,
      };
      s.repo.profiles = [
        {
          ...base,
          workPlaces: ['CA'],
          skills: [
            { technology: 'nodejs', isMain: true },
            { technology: 'sql', isMain: false },
          ],
        },
        {
          ...base,
          id: 'profile-2',
          userId: 'user-2',
          workPlaces: ['US', 'CA'],
          skills: [
            { technology: 'nodejs', isMain: true },
            { technology: 'sql', isMain: false },
          ],
        },
      ];
      return s;
    }

    it("stores, per profile, the fitting places' times on a qualified row", async () => {
      const { repo, service } = placesSetup();
      await service.matchJob('job-1');
      const rows = await repo.matchesForJob('job-1');
      expect(rows.map((r) => r.outcome)).toEqual(['qualified', 'qualified']);
      expect(rows.find((r) => r.profileId === 'profile-1')).toMatchObject({
        fitSources: [CA],
        placePostedAt: new Date('2026-11-12T10:00:00.000Z'),
        placeFirstSeenAt: new Date('2026-11-12T10:00:00.000Z'),
      });
      // Every place fits a US and Canada profile: the job's own times apply.
      expect(rows.find((r) => r.profileId === 'profile-2')).toMatchObject({
        fitSources: null,
        placePostedAt: null,
        placeFirstSeenAt: null,
      });
    });

    it('a rejected row stores none', async () => {
      const { repo, service } = placesSetup();
      repo.profiles = repo.profiles.map((p) => ({
        ...p,
        position: 'data_scientist',
      }));
      await service.matchJob('job-1');
      const rows = await repo.matchesForJob('job-1');
      expect(rows.map((r) => r.outcome)).toEqual(['rejected', 'rejected']);
      for (const r of rows)
        expect(r).toMatchObject({
          fitSources: null,
          placePostedAt: null,
          placeFirstSeenAt: null,
        });
    });
  });

  describe('preview', () => {
    it('saves nothing and returns one row per published profile, also when the stored rows are current', async () => {
      const { repo, factsRepo, service } = setup();
      await service.matchJob('job-1');
      const stored = await repo.matchesForJob('job-1');
      const saves = factsRepo.saves;
      repo.upserts.length = 0;
      const preview = await service.preview('job-1');
      expect(preview?.rows.map((r) => r.profileId)).toEqual([
        'profile-1',
        'profile-2',
      ]);
      expect(factsRepo.saves).toBe(saves);
      expect(repo.upserts).toEqual([]);
      expect(await repo.matchesForJob('job-1')).toEqual(stored);
    });

    it.each(['job-1', 'role-1'])(
      'equals what a forced matchJob stores (%s)',
      async (jobId) => {
        const { repo, factsRepo, service } = setup();
        const preview = await service.preview(jobId);
        expect(factsRepo.saves).toBe(0);
        expect(repo.upserts).toEqual([]);
        await service.matchJob(jobId, { force: true });
        expect(preview?.rows).toEqual(repo.upserts[0]);
        expect(preview?.factsHash).toBe(factsRepo.rows.get(jobId)?.factsHash);
      },
    );

    it('is null for a closed job', async () => {
      const { repo, factsRepo, input, service } = setup();
      input.listing.expiresAt = new Date(NOW.getTime() - 1);
      expect(await service.preview('job-1')).toBeNull();
      expect(factsRepo.saves).toBe(0);
      expect(repo.upserts).toEqual([]);
    });

    it('is null for a job that is not matchable', async () => {
      const { service } = setup({ schemaVersion: 2 });
      expect(await service.preview('job-1')).toBeNull();
      expect(await service.preview('missing')).toBeNull();
    });
  });

  it('returns the delivery ids the repository reports', async () => {
    const { repo, service } = setup();
    repo.deliveryIds = ['d1'];
    repo.emailIds = ['e1'];
    expect(await service.matchJob('job-1')).toMatchObject({
      deliveryIds: ['d1'],
      emailIds: ['e1'],
    });
  });

  it('caches the context for ten minutes', async () => {
    const { repo, service, advance } = setup();
    repo.context.rates = new Map([['USD', 1]]);
    await service.matchJob('job-1', { force: true });
    advance(9 * 60_000);
    await service.matchJob('job-1', { force: true });
    expect(repo.contextLoads).toBe(1);
    advance(2 * 60_000);
    await service.matchJob('job-1', { force: true });
    expect(repo.contextLoads).toBe(2);
  });

  it('reads the context again as soon as the cities changed', async () => {
    const { repo, service, vocabulary } = setup();
    repo.context.rates = new Map([['USD', 1]]);
    await service.matchJob('job-1', { force: true });
    vocabulary.signature = 's2';
    await service.matchJob('job-1', { force: true });
    expect(repo.contextLoads).toBe(2);
    await service.matchJob('job-1', { force: true });
    expect(repo.contextLoads).toBe(2);
  });

  it('a changed technology tag is read at once', async () => {
    const { repo, service } = setup();
    repo.context.rates = new Map([['USD', 1]]);
    await service.matchJob('job-1', { force: true });
    repo.tags = 't2';
    await service.matchJob('job-1', { force: true });
    expect(repo.contextLoads).toBe(2);
    await service.matchJob('job-1', { force: true });
    expect(repo.contextLoads).toBe(2);
  });

  it('a city changed while the context loads is read by the next job', async () => {
    const { repo, service, vocabulary } = setup();
    repo.context.rates = new Map([['USD', 1]]);
    const load = vi.spyOn(repo, 'loadContext').mockImplementationOnce(() => {
      vocabulary.signature = 's2';
      return Promise.resolve(repo.context);
    });
    await service.matchJob('job-1', { force: true });
    await service.matchJob('job-1', { force: true });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not cache a context without rates, so the next job loads them fresh', async () => {
    const { repo, service } = setup();
    await service.matchJob('job-1', { force: true });
    await service.matchJob('job-1', { force: true });
    expect(repo.contextLoads).toBe(2);
    repo.context.rates = new Map([['USD', 1]]);
    await service.matchJob('job-1', { force: true });
    await service.matchJob('job-1', { force: true });
    expect(repo.contextLoads).toBe(3);
  });

  describe('post role jobs', () => {
    it('decides a post role for a profile with post search off', async () => {
      const { repo, service } = setup();
      expect(await service.matchJob('role-1')).toMatchObject({
        status: 'matched',
        profiles: 2,
      });
      expect(
        (await repo.matchesForJob('role-1')).map((r) => r.profileId).sort(),
      ).toEqual(['profile-1', 'profile-2']);
      expect(await service.matchJob('role-1', { force: true })).toMatchObject({
        profiles: 2,
      });
      expect(await service.matchJob('job-1')).toMatchObject({ profiles: 2 });
    });

    it('a role carries thirteen checks; a listing ten', async () => {
      const { repo, service } = setup();
      await service.matchJob('role-1');
      await service.matchJob('job-1');
      const [role] = await repo.matchesForJob('role-1');
      const [listingRow] = await repo.matchesForJob('job-1');
      expect(role.checks).toHaveLength(13);
      expect(role.checks.slice(10).map((c) => c.rule)).toEqual([
        'hiringVerdict',
        'blockedAuthor',
        'postAge',
      ]);
      expect(listingRow.checks).toHaveLength(10);
    });

    it('ageDays is computed from the matcher clock', async () => {
      const { repo, service, advance } = setup();
      repo.profiles = [exampleProfile()];
      const ageOf = async () =>
        (await repo.matchesForJob('role-1'))[0].checks.find(
          (c) => c.rule === 'postAge',
        );
      await service.matchJob('role-1');
      expect(await ageOf()).toMatchObject({ outcome: 'pass', jobValue: 2 });
      // postedAt + 31 days.
      advance(29 * DAY);
      await service.matchJob('role-1', { force: true });
      expect(await ageOf()).toMatchObject({ outcome: 'fail', jobValue: 31 });
      const [row] = await repo.matchesForJob('role-1');
      expect(row.outcome).toBe('rejected');
    });

    it('a role with no date has an unknown postAge', async () => {
      const { repo, service } = setup();
      repo.profiles = [exampleProfile()];
      const candidate = repo.candidates.get('role-1');
      if (!candidate?.post) throw new Error('no role');
      candidate.post.postedAt = null;
      await service.matchJob('role-1');
      const [row] = await repo.matchesForJob('role-1');
      expect(row.checks.find((c) => c.rule === 'postAge')).toMatchObject({
        outcome: 'unknown',
        jobValue: null,
      });
    });

    it("a blocked author rejects the role for that profile's user", async () => {
      const { repo, service } = setup();
      repo.profiles = [
        {
          ...exampleProfile(),
          blockedAuthors: ['profile:jane-doe'],
        },
      ];
      await service.matchJob('role-1');
      const [row] = await repo.matchesForJob('role-1');
      expect(row.outcome).toBe('rejected');
      expect(row.checks.find((c) => c.rule === 'blockedAuthor')?.outcome).toBe(
        'fail',
      );
    });
  });
});
