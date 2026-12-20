import {
  BadRequestException,
  Logger,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Engagement, Seniority, isLinkedinJobBoard } from 'src/common/enums';
import {
  ELIGIBILITY_REQUIRED,
  PROFILE_PUBLISHED,
  ProfilesService,
  RESUMES_BUCKET,
  labelsFor,
  toProfileView,
  toQuerySearchInput,
} from './profiles.service';
import type { CodePlace } from '../rules/work-places';
import { allPlaces } from './place-labels';
import {
  QUERY_SEARCH_RECIPE_VERSION,
  QuerySearchService,
  SKILLS_REQUIRED,
} from 'src/modules/queries';
import { FakeQuerySearchRepository } from 'src/modules/queries/testing/fakes';
import { MemoryStorageService } from 'src/modules/storage/testing';
import { FakeProfilesRepository, FakeUsersRepository } from '../testing/fakes';
import { UsersService } from './users.service';
import { Channel } from 'src/common/enums';
import { SEARCH_SWITCHES } from 'src/modules/queries';
import type { PostsBudgetDay, PostsBudgetService } from 'src/modules/segments';
import type { ProfileInput, SkillInput } from '../types';

const profileInput: ProfileInput = {
  position: 'backend_engineer',
  languages: [{ lang: 'en', level: 'fluent' }],
  locations: {
    remote: [],
    hybrid: [],
    onsite: [],
  },
  yearsOfExperience: 6,
  timezoneCurrent: 60,
  timezoneMin: -240,
  timezoneMax: 240,
  engagements: [Engagement.employee],
  seniorities: [Seniority.senior],
  contractTypes: ['full_time'],
  salary: { min: 4000, max: null, currency: 'EUR', period: 'month' },
  acceptsAnyCurrency: false,
  acceptedCurrencies: ['EUR'],
  noticePeriodDays: 30,
};

const skill = (
  technology: SkillInput['technology'],
  isMain = true,
): SkillInput => ({ technology, isMain });

const NEXT_DAY = new Date('2026-11-28T00:00:00.000Z');

function fakeBudget(reached = false) {
  const today = vi.fn(
    async (): Promise<PostsBudgetDay> => ({
      dayStart: new Date('2026-11-27T00:00:00.000Z'),
      nextDayStart: NEXT_DAY,
      limitUsd: 3,
      spentMicroUsd: reached ? 3_000_000 : 0,
      reached,
    }),
  );
  return { today, service: { today } as unknown as PostsBudgetService };
}

describe('ProfilesService', () => {
  let budget = fakeBudget();
  let userRows: FakeUsersRepository;
  let profiles: FakeProfilesRepository;
  let querySearches: FakeQuerySearchRepository;
  let storage: MemoryStorageService;
  let service: ProfilesService;
  let userId: string;
  let otherUserId: string;

  beforeEach(async () => {
    budget = fakeBudget();
    userRows = new FakeUsersRepository();
    const users = new UsersService(userRows);
    profiles = new FakeProfilesRepository();
    querySearches = new FakeQuerySearchRepository();
    storage = new MemoryStorageService();
    service = new ProfilesService(
      users,
      profiles,
      new QuerySearchService(querySearches),
      storage,
      budget.service,
    );
    // The real publish makes the profile row the swap locks; mirror it here.
    const publish = profiles.publish.bind(profiles);
    vi.spyOn(profiles, 'publish').mockImplementation(async (...args) => {
      const row = await publish(...args);
      if (row) querySearches.published.add((row as { id: string }).id);
      return row;
    });
    // The swap reads the stored search switches from the same row.
    const setSwitch = profiles.setSwitch.bind(profiles);
    vi.spyOn(profiles, 'setSwitch').mockImplementation(async (...args) => {
      const row = await setSwitch(...args);
      if (row)
        querySearches.switches.set(row.id, {
          boardSearch: row.boardSearch,
          postSearch: row.postSearch,
          indeedSearch: row.indeedSearch,
        });
      return row;
    });
    userId = userRows.add('A').id;
    otherUserId = userRows.add('B').id;
    for (const id of [userId, otherUserId])
      userRows.setEligibility(id, {
        residenceCountry: 'MA',
        acceptsSponsorship: false,
      });
  });

  /** Seeds a draft, as the web app's direct insert does. */
  const create = (techStack = [skill('nodejs')]) =>
    profiles.add(userId, profileInput, techStack);

  it('passes the whole seniority set to query search', async () => {
    const { id } = await profiles.add(
      userId,
      { ...profileInput, seniorities: [Seniority.senior, Seniority.staff] },
      [skill('nodejs')],
    );
    const profile = (await profiles.findById(userId, id))!;
    const input = toQuerySearchInput(
      profile,
      await profiles.placeLabels([
        ...allPlaces(toProfileView(profile).locations),
        { kind: 'country', code: 'MA' },
      ]),
    );
    expect(input.seniorities).toEqual([Seniority.senior, Seniority.staff]);
  });

  it('passes the skills to query search as technology and main-stack mark', async () => {
    const profile = await profiles.add(userId, profileInput, [
      skill('nodejs'),
      skill('go', false),
    ]);
    const input = toQuerySearchInput(
      profile,
      await profiles.placeLabels([
        ...allPlaces(toProfileView(profile).locations),
        { kind: 'country', code: 'MA' },
      ]),
    );
    expect(input.skills).toEqual([
      { technology: 'nodejs', isMain: true },
      { technology: 'go', isMain: false },
    ]);
  });

  it('passes the spoken languages to query search as lowercased codes', async () => {
    const profile = await profiles.add(
      userId,
      {
        ...profileInput,
        languages: [
          { lang: 'fr', level: 'fluent' },
          { lang: 'EN', level: 'fluent' },
          { lang: 'fr', level: 'working' },
        ],
      },
      [skill('nodejs')],
    );
    const input = toQuerySearchInput(profile, {
      regions: new Map([['MENA', 'Middle East and North Africa']]),
      countries: new Map([['MA', 'Morocco']]),
      cities: new Map(),
    });
    expect(input.languages).toEqual(['fr', 'en']);
  });

  it('passes the places to query search as their label texts', async () => {
    const profile = await profiles.add(
      userId,
      {
        ...profileInput,
        remoteAlsoOk: [{ kind: 'region', code: 'MENA' }],
        locations: {
          remote: [],
          hybrid: [],
          onsite: [{ kind: 'country', code: 'MA' }],
        },
      },
      [skill('nodejs')],
    );
    const input = toQuerySearchInput(profile, {
      regions: new Map([['MENA', 'Middle East and North Africa']]),
      countries: new Map([['MA', 'Morocco']]),
      cities: new Map(),
    });
    expect(input.locations).toEqual({
      remote: ['Morocco', 'Middle East and North Africa'],
      hybrid: [],
      onsite: ['Morocco'],
    });
  });

  it('toQuerySearchInput maps countries and cities per arrangement', async () => {
    const profile = await profiles.add(
      userId,
      {
        ...profileInput,
        remoteAlsoOk: [
          { kind: 'country', code: 'MA' },
          { kind: 'region', code: 'EMEA' },
        ],
        locations: {
          remote: [],
          hybrid: [],
          onsite: [{ kind: 'city', id: 'c1' }],
        },
      },
      [skill('nodejs')],
    );
    const input = toQuerySearchInput(profile, {
      regions: new Map([['EMEA', 'EMEA']]),
      countries: new Map([['MA', 'Morocco']]),
      cities: new Map([['c1', { name: 'Casablanca', countryCode: 'MA' }]]),
    });
    expect(input.placeCountries).toEqual({
      remote: [{ countryCode: 'MA', city: null }],
      hybrid: [],
      onsite: [{ countryCode: 'MA', city: 'Casablanca' }],
    });
  });

  describe('remote places from where the user can work', () => {
    const owner = {
      residenceCountry: 'MA',
      authorizations: [],
    };
    const alsoOk: CodePlace[] = [
      'EMEA',
      'EUROPE',
      'EEA',
      'LATAM',
      'AFRICA',
      'MIDDLE_EAST',
      'UK',
      'EU',
      'NORTH_AFRICA',
      'MENA',
    ]
      .map((code): CodePlace => ({ kind: 'region', code }))
      .concat([
        { kind: 'country', code: 'US' },
        { kind: 'country', code: 'CA' },
      ]);
    const labels = {
      regions: new Map(
        alsoOk
          .filter((p) => p.kind === 'region')
          .map((p) => [p.code, `${p.code} label`] as [string, string]),
      ),
      countries: new Map([
        ['MA', 'Morocco'],
        ['US', 'United States'],
        ['CA', 'Canada'],
      ]),
      cities: new Map(),
    };

    it("searches the owner's residence first, then the also-OK places", async () => {
      const profile = await profiles.add(
        userId,
        { ...profileInput, remoteAlsoOk: alsoOk },
        [skill('nodejs')],
      );
      profile.user = owner;
      const input = toQuerySearchInput(profile, labels);
      expect(input.locations.remote).toHaveLength(13);
      expect(input.locations.remote[0]).toBe('Morocco');
      const countries = input.placeCountries?.remote.map((c) => c.countryCode);
      expect(countries).toEqual(expect.arrayContaining(['MA', 'US', 'CA']));
    });

    it('searches only the residence when nothing else is OK', async () => {
      const profile = await profiles.add(
        userId,
        { ...profileInput, remoteAlsoOk: [] },
        [skill('nodejs')],
      );
      profile.user = owner;
      expect(toQuerySearchInput(profile, labels).locations.remote).toEqual([
        'Morocco',
      ]);
    });

    it('adds the places the user can work, as a region when it is one', async () => {
      const profile = await profiles.add(
        userId,
        { ...profileInput, remoteAlsoOk: [] },
        [skill('nodejs')],
      );
      profile.user = {
        residenceCountry: 'MA',
        authorizations: [
          { kind: 'work-permit', place: 'EU' },
          { kind: 'clearance', place: 'US' },
        ],
      };
      const input = toQuerySearchInput(profile, labels);
      expect(input.locations.remote).toEqual(['Morocco', 'EU label']);
    });

    it('labelsFor loads the labels of the work places', async () => {
      profiles.labels = labels;
      const profile = await profiles.add(
        userId,
        { ...profileInput, remoteAlsoOk: [] },
        [skill('nodejs')],
      );
      profile.user = {
        residenceCountry: 'MA',
        authorizations: [{ kind: 'work-permit', place: 'EU' }],
      };
      const loaded = await labelsFor(profiles, profile);
      expect(loaded.countries.get('MA')).toBe('Morocco');
      expect(loaded.regions.get('EU')).toBe('EU label');
    });

    it('shows remoteAlsoOk on the profile view', async () => {
      const profile = await profiles.add(
        userId,
        { ...profileInput, remoteAlsoOk: alsoOk },
        [skill('nodejs')],
      );
      expect(toProfileView(profile).remoteAlsoOk).toEqual(alsoOk);
    });
  });

  it('carries the markets given', async () => {
    const profile = await create();
    const markets = [
      {
        site: 'us',
        countryCode: 'US',
        mainRemote: true,
        remoteLocation: 'Remote',
      },
    ];
    const input = toQuerySearchInput(
      profile,
      {
        regions: new Map([['MENA', 'MENA']]),
        countries: new Map([['MA', 'Morocco']]),
        cities: new Map(),
      },
      markets,
    );
    expect(input.indeedMarkets).toEqual(markets);
  });

  it('returns each skill as its technology and main-stack mark, main first, then technology', async () => {
    const view = toProfileView(
      await create([
        skill('rust', false),
        skill('nestjs'),
        skill('go', false),
        skill('aws'),
      ]),
    );
    expect(view.techStack).toEqual([
      { technology: 'aws', isMain: true },
      { technology: 'nestjs', isMain: true },
      { technology: 'go', isMain: false },
      { technology: 'rust', isMain: false },
    ]);
  });

  it('returns places, languages, contract types and salary in the API shape', async () => {
    const view = toProfileView(await create());
    expect(view).toMatchObject({
      locations: profileInput.locations,
      languages: profileInput.languages,
      contractTypes: ['full_time'],
      salary: { min: 4000, max: null, currency: 'EUR', period: 'month' },
    });
    for (const hidden of [
      'salaryMin',
      'salaryMax',
      'salaryCurrency',
      'salaryPeriod',
    ])
      expect(view).not.toHaveProperty(hidden);
  });

  it("maps a maximum-only profile to { min: null, max: 150000, currency: 'EUR', period: 'year' }", async () => {
    const stored = await create();
    const view = toProfileView({
      ...stored,
      salaryMin: null,
      salaryMax: 150000,
      salaryCurrency: 'EUR',
      salaryPeriod: 'year',
    });
    expect(view.salary).toEqual({
      min: null,
      max: 150000,
      currency: 'EUR',
      period: 'year',
    });
  });

  it('maps a minimum-only profile with max: null', async () => {
    const stored = await create();
    const view = toProfileView({
      ...stored,
      salaryMin: 4000,
      salaryMax: null,
      salaryCurrency: 'EUR',
      salaryPeriod: 'month',
    });
    expect(view.salary).toEqual({
      min: 4000,
      max: null,
      currency: 'EUR',
      period: 'month',
    });
  });

  it('views hide the storage key and sort equal marks by technology', async () => {
    const stored = await create([skill('rust'), skill('go'), skill('java')]);
    const view = toProfileView({
      ...stored,
      resumeKey: 'u/p/secret.pdf',
      resumeFilename: 'cv.pdf',
      resumeSizeBytes: 10,
      resumeSha256: 'abc',
      resumeUploadedAt: new Date(0),
    });
    expect(view).not.toHaveProperty('resumeKey');
    expect(view.resume).toEqual({
      filename: 'cv.pdf',
      sizeBytes: 10,
      sha256: 'abc',
      uploadedAt: new Date(0),
    });
    expect(view.techStack.map((s) => s.technology)).toEqual([
      'go',
      'java',
      'rust',
    ]);
  });

  describe('publishing', () => {
    const stack = [skill('nodejs'), skill('go')];

    it.each([
      [null, false],
      ['MA', null],
      [null, null],
    ])(
      'refuses to publish with residence %s and sponsorship %s, writing nothing',
      async (residenceCountry, acceptsSponsorship) => {
        const { id } = await create(stack);
        userRows.setEligibility(userId, {
          residenceCountry,
          acceptsSponsorship,
        });
        const publish = vi.spyOn(profiles, 'publish');
        const error = await service.publish(userId, id).catch((e) => e);
        expect(error).toBeInstanceOf(ConflictException);
        expect(error.getResponse()).toEqual({
          message: ELIGIBILITY_REQUIRED,
          code: 'ELIGIBILITY_REQUIRED',
        });
        expect(ELIGIBILITY_REQUIRED).toBe(
          'set your country of residence and answer the visa sponsorship question before publishing',
        );
        expect(publish).not.toHaveBeenCalled();
        expect(querySearches.links).toHaveLength(0);
        expect((await profiles.findById(userId, id))?.state).toBe('draft');
      },
    );

    it('publishes once eligibility is set, even when sponsorship is false', async () => {
      const { id } = await create(stack);
      userRows.setEligibility(userId, {
        residenceCountry: 'MA',
        acceptsSponsorship: false,
      });
      await expect(service.publish(userId, id)).resolves.toMatchObject({
        state: 'published',
      });
    });

    it('publish records the version it attached for', async () => {
      const { id } = await create(stack);
      const profile = (await profiles.findById(userId, id))!;
      profile.matchVersion = 4;
      await service.publish(userId, id);
      expect((await profiles.findById(userId, id))?.searchesVersion).toBe(4);
    });

    it('publishes once, attaching its query search builders', async () => {
      const { id } = await create(stack);
      const first = await service.publish(userId, id);
      expect(first.state).toBe('published');
      expect(first.publishedAt).toBeInstanceOf(Date);
      expect(first.querySearches.created).toBeGreaterThan(0);
      expect(querySearches.links.every((link) => link.profileId === id)).toBe(
        true,
      );
      const error = await service.publish(userId, id).catch((e) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect(error.getResponse()).toEqual({
        message: PROFILE_PUBLISHED,
        code: 'PROFILE_PUBLISHED',
      });
      expect(querySearches.links).toHaveLength(first.querySearches.created);
    });

    it('404s publish when the user row is gone, like a missing profile', async () => {
      const { id } = await create(stack);
      userRows.rows = userRows.rows.filter((row) => row.id !== userId);
      const error = await service.publish(userId, id).catch((e) => e);
      expect(error).toBeInstanceOf(NotFoundException);
      expect(error.message).toBe('Profile not found');
      const missing = await service
        .publish(otherUserId, 'missing')
        .catch((e) => e);
      expect(missing.getResponse()).toEqual(error.getResponse());
    });

    it('404s publish when the user row disappears after the profile lookup', async () => {
      const { id } = await create(stack);
      vi.spyOn(userRows, 'eligibility').mockResolvedValue(null);
      const error = await service.publish(userId, id).catch((e) => e);
      expect(error).toBeInstanceOf(NotFoundException);
      expect(error.message).toBe('Profile not found');
    });

    it('publishes one profile without touching the other', async () => {
      const a = await create(stack);
      const b = await create(stack);
      await service.publish(userId, a.id);
      expect((await profiles.findById(userId, b.id))?.state).toBe('draft');
    });

    it('shares builders between profiles with the same recipes', async () => {
      const a = await create(stack);
      const b = await create(stack);
      await service.publish(userId, a.id);
      const second = await service.publish(userId, b.id);
      expect(second.querySearches.created).toBe(0);
      expect(
        querySearches.rows.every((row) => row.associatedProfiles === 2),
      ).toBe(true);
    });

    it('refuses to publish a profile with no main skill, leaving it a draft', async () => {
      const { id } = await create([skill('go', false)]);
      await expect(service.publish(userId, id)).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.publish(userId, id)).rejects.toThrow(
        SKILLS_REQUIRED,
      );
      expect((await profiles.findById(userId, id))?.state).toBe('draft');
      expect(querySearches.rows).toHaveLength(0);
    });

    it('stays a draft when generating query search builders fails', async () => {
      const { id } = await create(stack);
      vi.spyOn(querySearches, 'attach').mockRejectedValue(new Error('boom'));
      await expect(service.publish(userId, id)).rejects.toThrow('boom');
      expect((await profiles.findById(userId, id))?.state).toBe('draft');
    });
  });

  describe('deleting a published profile', () => {
    const stack = [skill('nodejs')];

    it('deletePublished releases searches and deletes', async () => {
      const { id } = await create(stack);
      await service.publish(userId, id);
      expect(querySearches.links.length).toBeGreaterThan(0);
      await expect(service.deletePublished(userId, id)).resolves.toEqual({
        id,
      });
      expect(querySearches.links).toHaveLength(0);
      expect(querySearches.published.has(id)).toBe(false);
      // A repeat finds nothing to release: a 404, not a 500.
      await expect(service.deletePublished(userId, id)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    const pdf = Buffer.from('%PDF-1.7');
    const putResume = (owner: string, profileId: string, name: string) =>
      storage.put(RESUMES_BUCKET, `${owner}/${profileId}/${name}.pdf`, pdf);

    it("deletePublished removes the profile's resume files before deleting", async () => {
      const { id } = await create(stack);
      await service.publish(userId, id);
      const other = await create(stack);
      await putResume(userId, id, 'live');
      await putResume(userId, id, 'old');
      await putResume(userId, other.id, 'kept');
      const release = vi.spyOn(querySearches, 'releaseAndDelete');
      const removal = vi.spyOn(storage, 'deletePrefix');
      await expect(service.deletePublished(userId, id)).resolves.toEqual({
        id,
      });
      expect(removal).toHaveBeenCalledWith(RESUMES_BUCKET, `${userId}/${id}`);
      expect(removal.mock.invocationCallOrder[0]).toBeLessThan(
        release.mock.invocationCallOrder[0],
      );
      expect(storage.keys(RESUMES_BUCKET)).toEqual([
        `${userId}/${other.id}/kept.pdf`,
      ]);
      expect(querySearches.published.has(id)).toBe(false);
    });

    it('a storage failure keeps the profile', async () => {
      const { id } = await create(stack);
      await service.publish(userId, id);
      await putResume(userId, id, 'live');
      const release = vi.spyOn(querySearches, 'releaseAndDelete');
      storage.failNextDelete = true;
      const error = await service.deletePublished(userId, id).catch((e) => e);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(release).not.toHaveBeenCalled();
      expect((await profiles.findById(userId, id))?.state).toBe('published');
      expect(querySearches.published.has(id)).toBe(true);
      expect(storage.keys(RESUMES_BUCKET)).toEqual([
        `${userId}/${id}/live.pdf`,
      ]);
    });

    it('a retry with an empty folder still deletes', async () => {
      const { id } = await create(stack);
      await service.publish(userId, id);
      storage.failNextDelete = true;
      await expect(service.deletePublished(userId, id)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      await expect(service.deletePublished(userId, id)).resolves.toEqual({
        id,
      });
      expect(querySearches.published.has(id)).toBe(false);
    });

    it("a draft or another user's profile leaves the files alone", async () => {
      const { id } = await create(stack);
      await putResume(userId, id, 'draft');
      await service.deletePublished(userId, id).catch(() => undefined);
      await service.deletePublished(otherUserId, id).catch(() => undefined);
      expect(storage.keys(RESUMES_BUCKET)).toEqual([
        `${userId}/${id}/draft.pdf`,
      ]);
    });

    it('refuses a draft with PROFILE_NOT_PUBLISHED', async () => {
      const { id } = await create(stack);
      const error = await service.deletePublished(userId, id).catch((e) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect(error.getResponse()).toEqual({
        message: 'This profile is not published',
        code: 'PROFILE_NOT_PUBLISHED',
      });
    });

    it("404s another user's profile", async () => {
      const { id } = await create(stack);
      await service.publish(userId, id);
      await expect(
        service.deletePublished(otherUserId, id),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(querySearches.published.has(id)).toBe(true);
    });
  });

  describe('regenerating to the current recipe', () => {
    /** Turns every builder into one from an older recipe, as after a version bump. */
    const ageBuilders = () => {
      for (const row of querySearches.rows) {
        row.version = QUERY_SEARCH_RECIPE_VERSION - 1;
        row.hash = `old-${row.hash}`;
      }
    };
    const linkedVersions = (profileId: string) =>
      querySearches.links
        .filter((link) => link.profileId === profileId)
        .map(
          (link) =>
            querySearches.rows.find((row) => row.id === link.queryId)?.version,
        );

    it('moves published profiles to current builders and retires the old ones', async () => {
      const { id } = await create();
      await service.publish(userId, id);
      ageBuilders();
      const old = querySearches.rows.length;

      const result = await service.regeneratePublished();

      expect(result).toEqual({
        profiles: 1,
        failed: 0,
        skipped: 0,
        retired: old,
        switchesOn: { board: 1, posts: 0, indeed: 0 },
      });
      expect(new Set(linkedVersions(id))).toEqual(
        new Set([QUERY_SEARCH_RECIPE_VERSION]),
      );
      const outdated = querySearches.rows.filter(
        (row) => row.version < QUERY_SEARCH_RECIPE_VERSION,
      );
      expect(outdated).toHaveLength(old);
      expect(outdated.every((row) => row.isDeleted && !row.isActive)).toBe(
        true,
      );
    });

    it('changes nothing when run again', async () => {
      const { id } = await create();
      await service.publish(userId, id);
      ageBuilders();
      await service.regeneratePublished();
      const rows = querySearches.rows.length;
      const links = querySearches.links.length;

      expect(await service.regeneratePublished()).toEqual({
        profiles: 1,
        failed: 0,
        skipped: 0,
        retired: 0,
        switchesOn: { board: 1, posts: 0, indeed: 0 },
      });
      expect(querySearches.rows).toHaveLength(rows);
      expect(querySearches.links).toHaveLength(links);
    });

    it('leaves drafts alone', async () => {
      const { id } = await create();
      expect(await service.regeneratePublished()).toEqual({
        profiles: 0,
        failed: 0,
        skipped: 0,
        retired: 0,
        switchesOn: { board: 0, posts: 0, indeed: 0 },
      });
      expect(linkedVersions(id)).toEqual([]);
    });

    it('never retires an old builder something still uses', async () => {
      const { id } = await create();
      await service.publish(userId, id);
      ageBuilders();
      const kept = querySearches.rows[0];
      // A link the regeneration does not own, e.g. a profile mid-deletion.
      querySearches.links.push({ profileId: 'elsewhere', queryId: kept.id });
      kept.associatedProfiles += 1;

      await service.regeneratePublished();

      expect(kept).toMatchObject({ isActive: true, isDeleted: false });
    });
  });

  describe('search switches', () => {
    const ownerInput: ProfileInput = {
      ...profileInput,
      position: 'fullstack_engineer',
      languages: [
        { lang: 'en', level: 'fluent' },
        { lang: 'fr', level: 'fluent' },
      ],
      locations: {
        remote: [],
        hybrid: [{ kind: 'country', code: 'MA' }],
        onsite: [{ kind: 'country', code: 'MA' }],
      },
      remoteAlsoOk: [{ kind: 'region', code: 'EMEA' }],
    };
    const ownerSkills = [
      'typescript',
      'nodejs',
      'react',
      'react_native',
      'nextjs',
      'nestjs',
      'aws',
      'postgresql',
    ].map((t) => ({ technology: t, isMain: true }));
    const createOwner = () => profiles.add(userId, ownerInput, ownerSkills);
    const linkedPosts = (id: string) =>
      querySearches.links.filter(
        (link) =>
          link.profileId === id &&
          querySearches.rows.find((row) => row.id === link.queryId)?.channel ===
            Channel.LINKEDIN_POSTS,
      );

    /** Turns post search on in the database, as a hidden switch already on. */
    const switchOnPosts = async (id: string) => {
      const row = (await profiles.findById(userId, id))!;
      row.postSearch = true;
      querySearches.switches.set(id, {
        boardSearch: row.boardSearch,
        postSearch: true,
        indeedSearch: false,
      });
    };
    const flags = async (id: string) => {
      const row = (await profiles.findById(userId, id))!;
      return {
        boardSearch: row.boardSearch,
        postSearch: row.postSearch,
        indeedSearch: row.indeedSearch,
      };
    };
    const linkedBoard = (id: string) =>
      querySearches.links.filter((link) => {
        const channel = querySearches.rows.find(
          (row) => row.id === link.queryId,
        )?.channel;
        return (
          link.profileId === id && !!channel && isLinkedinJobBoard(channel)
        );
      });
    const BOARD_VIEW = {
      key: 'board',
      enabled: true,
      searches: expect.any(Number),
      pausedUntil: null,
    };

    it('publish attaches post recipes for any user with postSearch on', async () => {
      // No allow-list: the owner is on no list at all.
      const { id } = await createOwner();
      await switchOnPosts(id);
      await service.publish(userId, id);
      expect(linkedPosts(id)).toHaveLength(4);
      expect((await profiles.findById(userId, id))?.searchesVersion).toBe(0);
    });

    it('with the real registry lists board, posts and indeed', async () => {
      const { id } = await createOwner();
      await expect(service.searchSwitches(userId, id)).resolves.toEqual([
        BOARD_VIEW,
        { key: 'posts', enabled: false, searches: 4, pausedUntil: null },
        { key: 'indeed', enabled: false, searches: 0, pausedUntil: null },
      ]);
    });

    describe('with posts hidden (indeed available)', () => {
      let hidden: ProfilesService;
      beforeEach(() => {
        hidden = new ProfilesService(
          new UsersService(userRows),
          profiles,
          new QuerySearchService(querySearches),
          storage,
          budget.service,
          SEARCH_SWITCHES.map((sw) =>
            sw.key === 'posts' ? { ...sw, available: false } : sw,
          ),
        );
      });

      it('regenerate keeps post builders of a hidden switch that is on', async () => {
        const { id } = await createOwner();
        await switchOnPosts(id);
        await hidden.publish(userId, id);
        expect(await hidden.regeneratePublished()).toMatchObject({
          skipped: 0,
          switchesOn: { board: 1, posts: 1, indeed: 0 },
        });
        expect(linkedPosts(id)).toHaveLength(4);
      });

      it('lists only the board and indeed switches', async () => {
        const { id } = await createOwner();
        await expect(hidden.searchSwitches(userId, id)).resolves.toEqual([
          BOARD_VIEW,
          { key: 'indeed', enabled: false, searches: 0, pausedUntil: null },
        ]);
      });

      it('accepts the indeed switch, attaching and detaching its channel', async () => {
        const { id } = await createOwner();
        await hidden.publish(userId, id);
        const attach = vi.spyOn(QuerySearchService.prototype, 'attachSwitch');
        const detach = vi.spyOn(QuerySearchService.prototype, 'detachChannels');
        try {
          await expect(
            hidden.setSearchSwitch(userId, id, 'indeed', true),
          ).resolves.toMatchObject({ key: 'indeed', enabled: true });
          expect(attach).toHaveBeenCalledTimes(1);
          expect(attach.mock.calls[0][1]).toMatchObject({
            key: 'indeed',
            channels: [Channel.INDEED],
          });
          await hidden.setSearchSwitch(userId, id, 'indeed', false);
          expect(detach).toHaveBeenCalledWith(id, [Channel.INDEED]);
          expect((await flags(id)).indeedSearch).toBe(false);
        } finally {
          attach.mockRestore();
          detach.mockRestore();
        }
      });

      it('refuses an unavailable switch without writing', async () => {
        const { id } = await createOwner();
        await hidden.publish(userId, id);
        const attach = vi.spyOn(QuerySearchService.prototype, 'attachSwitch');
        try {
          await expect(
            hidden.setSearchSwitch(userId, id, 'posts', true),
          ).rejects.toThrow(NotFoundException);
          expect(profiles.setSwitch).not.toHaveBeenCalled();
          expect(attach).not.toHaveBeenCalled();
        } finally {
          attach.mockRestore();
        }
        expect(await flags(id)).toEqual({
          boardSearch: true,
          postSearch: false,
          indeedSearch: false,
        });
        expect(linkedPosts(id)).toHaveLength(0);
      });

      it('refuses turning a hidden switch off, keeping its builders', async () => {
        const { id } = await createOwner();
        await switchOnPosts(id);
        await hidden.publish(userId, id);
        const detach = vi.spyOn(QuerySearchService.prototype, 'detachChannels');
        try {
          await expect(
            hidden.setSearchSwitch(userId, id, 'posts', false),
          ).rejects.toThrow(NotFoundException);
          expect(profiles.setSwitch).not.toHaveBeenCalled();
          expect(detach).not.toHaveBeenCalled();
        } finally {
          detach.mockRestore();
        }
        expect((await flags(id)).postSearch).toBe(true);
        expect(linkedPosts(id)).toHaveLength(4);
      });

      it.each(['glassdoor', ''])(
        'refuses the key %j without writing',
        async (key) => {
          const { id } = await createOwner();
          await expect(
            hidden.setSearchSwitch(userId, id, key, true),
          ).rejects.toThrow(NotFoundException);
          expect(profiles.setSwitch).not.toHaveBeenCalled();
        },
      );
    });

    describe('with posts available', () => {
      let open: ProfilesService;
      beforeEach(() => {
        open = new ProfilesService(
          new UsersService(userRows),
          profiles,
          new QuerySearchService(querySearches),
          storage,
          budget.service,
          SEARCH_SWITCHES.map((sw) =>
            sw.key === 'posts' ? { ...sw, available: true } : sw,
          ),
        );
      });

      describe('pausedUntil', () => {
        const postsView = (views: { key: string; pausedUntil: unknown }[]) =>
          views.find((view) => view.key === 'posts')!;
        const turnOn = async (id: string) =>
          profiles.setSwitch(userId, id, 'postSearch', true);

        it('is the next day start while posts is on and the budget is reached', async () => {
          budget = fakeBudget(true);
          open = openWith(budget);
          const { id } = await createOwner();
          await turnOn(id);
          const view = postsView(await open.searchSwitches(userId, id));
          expect(view.pausedUntil).toBe(NEXT_DAY.toISOString());
        });

        it('is null while the budget is not reached', async () => {
          const { id } = await createOwner();
          await turnOn(id);
          const view = postsView(await open.searchSwitches(userId, id));
          expect(view.pausedUntil).toBeNull();
        });

        it('is null and reads no budget while posts is off', async () => {
          budget = fakeBudget(true);
          open = openWith(budget);
          const { id } = await createOwner();
          const view = postsView(await open.searchSwitches(userId, id));
          expect(view.pausedUntil).toBeNull();
          expect(budget.today).not.toHaveBeenCalled();
        });

        it('is null for an available indeed switch that is on', async () => {
          budget = fakeBudget(true);
          const both = new ProfilesService(
            new UsersService(userRows),
            profiles,
            new QuerySearchService(querySearches),
            storage,
            budget.service,
            SEARCH_SWITCHES.map((sw) => ({ ...sw, available: true })),
          );
          const { id } = await createOwner();
          await profiles.setSwitch(userId, id, 'indeedSearch', true);
          const views = await both.searchSwitches(userId, id);
          const indeed = views.find((view) => view.key === 'indeed');
          expect(indeed).toMatchObject({ enabled: true, pausedUntil: null });
          expect(budget.today).not.toHaveBeenCalled();
        });

        it('setSearchSwitch turning posts on while reached returns it', async () => {
          budget = fakeBudget(true);
          open = openWith(budget);
          const { id } = await createOwner();
          await expect(
            open.setSearchSwitch(userId, id, 'posts', true),
          ).resolves.toMatchObject({
            enabled: true,
            pausedUntil: NEXT_DAY.toISOString(),
          });
          expect(budget.today).toHaveBeenCalledTimes(1);
        });

        it('answers null and warns when the budget read fails', async () => {
          const failing = fakeBudget(true);
          failing.today.mockRejectedValue(new Error('db down'));
          open = openWith(failing);
          const warn = vi
            .spyOn(Logger.prototype, 'warn')
            .mockImplementation(() => undefined);
          try {
            const { id } = await createOwner();
            await turnOn(id);
            const view = postsView(await open.searchSwitches(userId, id));
            expect(view.pausedUntil).toBeNull();
            expect(warn).toHaveBeenCalledTimes(1);
          } finally {
            warn.mockRestore();
          }
        });
      });

      const openWith = (b: ReturnType<typeof fakeBudget>) =>
        new ProfilesService(
          new UsersService(userRows),
          profiles,
          new QuerySearchService(querySearches),
          storage,
          b.service,
          SEARCH_SWITCHES.map((sw) =>
            sw.key === 'posts' ? { ...sw, available: true } : sw,
          ),
        );

      it('lists only available switches, in registry order', async () => {
        const { id } = await createOwner();
        await expect(open.searchSwitches(userId, id)).resolves.toEqual([
          BOARD_VIEW,
          { key: 'posts', enabled: false, searches: 4, pausedUntil: null },
          { key: 'indeed', enabled: false, searches: 0, pausedUntil: null },
        ]);
      });

      it('refuses the unknown key glassdoor without writing', async () => {
        const { id } = await createOwner();
        await expect(
          open.setSearchSwitch(userId, id, 'glassdoor', true),
        ).rejects.toThrow(NotFoundException);
        expect(profiles.setSwitch).not.toHaveBeenCalled();
      });

      it("another user's profile is not found on both methods", async () => {
        const { id } = await createOwner();
        const missing = 'profile-missing';
        for (const profileId of [id, missing]) {
          await expect(
            open.searchSwitches(otherUserId, profileId),
          ).rejects.toThrow(new NotFoundException('Profile not found'));
          await expect(
            open.setSearchSwitch(otherUserId, profileId, 'posts', true),
          ).rejects.toThrow(new NotFoundException('Profile not found'));
        }
        expect(profiles.setSwitch).not.toHaveBeenCalled();
        expect((await flags(id)).postSearch).toBe(false);
      });

      it('any user may change an available switch', async () => {
        const { id } = await profiles.add(otherUserId, ownerInput, ownerSkills);
        await expect(
          open.setSearchSwitch(otherUserId, id, 'posts', true),
        ).resolves.toEqual({
          key: 'posts',
          enabled: true,
          searches: 4,
          pausedUntil: null,
        });
        expect((await profiles.findById(otherUserId, id))?.postSearch).toBe(
          true,
        );
      });

      it('only stores the flag on a draft', async () => {
        const { id } = await createOwner();
        await open.setSearchSwitch(userId, id, 'posts', true);
        expect((await flags(id)).postSearch).toBe(true);
        expect(querySearches.links).toHaveLength(0);
        await open.publish(userId, id);
        expect(linkedPosts(id)).toHaveLength(4);
      });

      it('attaches on, detaches off on a published profile', async () => {
        const { id } = await createOwner();
        await open.publish(userId, id);
        expect(linkedPosts(id)).toHaveLength(0);
        await expect(
          open.setSearchSwitch(userId, id, 'posts', true),
        ).resolves.toEqual({
          key: 'posts',
          enabled: true,
          searches: 4,
          pausedUntil: null,
        });
        expect(linkedPosts(id)).toHaveLength(4);
        const before = querySearches.links.length;
        await expect(
          open.setSearchSwitch(userId, id, 'posts', false),
        ).resolves.toEqual({
          key: 'posts',
          enabled: false,
          searches: 4,
          pausedUntil: null,
        });
        expect(linkedPosts(id)).toHaveLength(0);
        expect(querySearches.links.length).toBe(before - 4);
        expect(
          querySearches.links.filter((link) => link.profileId === id).length,
        ).toBeGreaterThan(0);
      });

      it('puts the flag back when attach fails', async () => {
        const { id } = await createOwner();
        await open.publish(userId, id);
        const spy = vi
          .spyOn(QuerySearchService.prototype, 'attachSwitch')
          .mockRejectedValueOnce(new Error('attach failed'));
        try {
          await expect(
            open.setSearchSwitch(userId, id, 'posts', true),
          ).rejects.toThrow('attach failed');
        } finally {
          spy.mockRestore();
        }
        expect((await flags(id)).postSearch).toBe(false);
        expect(querySearches.switches.get(id)?.postSearch).toBe(false);
        expect(linkedPosts(id)).toHaveLength(0);
      });

      it('puts the flag back when detach fails', async () => {
        const { id } = await createOwner();
        await open.publish(userId, id);
        await open.setSearchSwitch(userId, id, 'posts', true);
        const spy = vi
          .spyOn(QuerySearchService.prototype, 'detachChannels')
          .mockRejectedValueOnce(new Error('detach failed'));
        try {
          await expect(
            open.setSearchSwitch(userId, id, 'posts', false),
          ).rejects.toThrow('detach failed');
        } finally {
          spy.mockRestore();
        }
        expect((await flags(id)).postSearch).toBe(true);
        expect(linkedPosts(id)).toHaveLength(4);
      });

      const serviceWith = (switches: typeof SEARCH_SWITCHES) =>
        new ProfilesService(
          new UsersService(userRows),
          profiles,
          new QuerySearchService(querySearches),
          storage,
          budget.service,
          switches,
        );

      it('skips detach for a switch with no channel', async () => {
        const noChannel = serviceWith(
          SEARCH_SWITCHES.map((sw) => ({
            ...sw,
            available: true,
            channels: sw.key === 'indeed' ? [] : sw.channels,
          })),
        );
        const { id } = await createOwner();
        await noChannel.publish(userId, id);
        const detach = vi.spyOn(QuerySearchService.prototype, 'detachChannels');
        try {
          await noChannel.setSearchSwitch(userId, id, 'indeed', true);
          await expect(
            noChannel.setSearchSwitch(userId, id, 'indeed', false),
          ).resolves.toEqual({
            key: 'indeed',
            enabled: false,
            searches: 0,
            pausedUntil: null,
          });
          expect(detach).not.toHaveBeenCalled();
        } finally {
          detach.mockRestore();
        }
      });

      it('detaches the Indeed builders when the Indeed switch goes off', async () => {
        const indeedOpen = serviceWith(
          SEARCH_SWITCHES.map((sw) => ({ ...sw, available: true })),
        );
        const { id } = await createOwner();
        await indeedOpen.publish(userId, id);
        const detach = vi.spyOn(QuerySearchService.prototype, 'detachChannels');
        try {
          await indeedOpen.setSearchSwitch(userId, id, 'indeed', true);
          await indeedOpen.setSearchSwitch(userId, id, 'indeed', false);
          expect(detach).toHaveBeenCalledTimes(1);
          expect(detach).toHaveBeenCalledWith(id, [Channel.INDEED]);
        } finally {
          detach.mockRestore();
        }
      });

      it('turning the board off detaches all three board channels', async () => {
        const { id } = await createOwner();
        await open.publish(userId, id);
        await open.setSearchSwitch(userId, id, 'posts', true);
        expect(linkedBoard(id).length).toBeGreaterThan(0);
        const detach = vi.spyOn(QuerySearchService.prototype, 'detachChannels');
        try {
          await expect(
            open.setSearchSwitch(userId, id, 'board', false),
          ).resolves.toMatchObject({ key: 'board', enabled: false });
          expect(detach).toHaveBeenCalledWith(id, [
            Channel.LINKEDIN_JOB_BOARD,
            Channel.LINKEDIN_JOB_BOARD_CHEAP,
            Channel.LINKEDIN_JOB_BOARD_BEBITY,
          ]);
        } finally {
          detach.mockRestore();
        }
        expect(linkedBoard(id)).toHaveLength(0);
        expect(linkedPosts(id)).toHaveLength(4);
        expect((await flags(id)).boardSearch).toBe(false);
      });

      it('turning it on attaches board recipes', async () => {
        const { id } = await createOwner();
        await open.setSearchSwitch(userId, id, 'board', false);
        await open.setSearchSwitch(userId, id, 'posts', true);
        await open.publish(userId, id);
        expect(linkedBoard(id)).toHaveLength(0);
        const view = await open.setSearchSwitch(userId, id, 'board', true);
        expect(view).toMatchObject({ key: 'board', enabled: true });
        expect(linkedBoard(id).length).toBeGreaterThan(0);
        expect(linkedBoard(id)).toHaveLength(view.searches);
        expect(linkedPosts(id)).toHaveLength(4);
      });

      it('searchSwitches lists board first with its search count', async () => {
        const { id } = await createOwner();
        await open.publish(userId, id);
        const [first] = await open.searchSwitches(userId, id);
        expect(first).toEqual({
          key: 'board',
          enabled: true,
          searches: linkedBoard(id).length,
          pausedUntil: null,
        });
        expect(first.searches).toBeGreaterThan(0);
      });

      it('searchSwitches on an incomplete draft lists the board with 0 searches', async () => {
        const { id } = await profiles.add(
          userId,
          {
            ...profileInput,
            locations: { remote: [], hybrid: [], onsite: [] },
            seniorities: [],
          },
          [],
        );
        await expect(open.searchSwitches(userId, id)).resolves.toEqual([
          { key: 'board', enabled: true, searches: 0, pausedUntil: null },
          { key: 'posts', enabled: false, searches: 0, pausedUntil: null },
          { key: 'indeed', enabled: false, searches: 0, pausedUntil: null },
        ]);
      });

      it('publish with the board off attaches no board builders', async () => {
        const { id } = await createOwner();
        await open.setSearchSwitch(userId, id, 'board', false);
        await open.setSearchSwitch(userId, id, 'posts', true);
        await open.publish(userId, id);
        expect(linkedBoard(id)).toHaveLength(0);
        expect(linkedPosts(id)).toHaveLength(4);
        expect((await profiles.findById(userId, id))?.searchesVersion).toBe(0);
      });

      it('reports how many searches the profile would get', async () => {
        const english = await profiles.add(
          userId,
          {
            ...profileInput,
            locations: {
              remote: [],
              hybrid: [],
              onsite: [{ kind: 'country', code: 'MA' }],
            },
          },
          [skill('nodejs')],
        );
        // Remote always searches the residence (Morocco) now: one post search.
        await expect(open.searchSwitches(userId, english.id)).resolves.toEqual([
          BOARD_VIEW,
          { key: 'posts', enabled: false, searches: 1, pausedUntil: null },
          { key: 'indeed', enabled: false, searches: 0, pausedUntil: null },
        ]);
      });
    });
  });
});
