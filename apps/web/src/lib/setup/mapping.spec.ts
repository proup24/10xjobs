// @vitest-environment node
import { isSearchableTech } from '@xjobs/database/enums';
import { describe, expect, it } from 'vitest';
import {
  jobSchema,
  termsSchema,
  type JobAnswers,
  type TermsAnswers,
} from './answers';
import {
  fromProfile,
  jobColumns,
  jobSkills,
  termsColumns,
  toProfileWrite,
  type ProfileRow,
  type SkillRow,
} from './mapping';

const BERLIN = '8f9c1a52-3b1e-4c7a-9d2e-1f0a2b3c4d5e';

const job: JobAnswers = {
  position: 'frontend_engineer',
  yearsOfExperience: 6,
  seniorities: ['senior', 'staff'],
  techs: [
    { code: 'typescript', main: true },
    { code: 'saas', main: false },
  ],
  languages: [
    { lang: 'en', level: 'fluent' },
    { lang: 'de', level: 'native' },
  ],
  acceptsOtherPostingLanguages: true,
};

const terms: TermsAnswers = {
  places: [
    {
      place: { kind: 'region', code: 'EU' },
      hybrid: true,
      onsite: false,
    },
    {
      place: { kind: 'city', id: BERLIN },
      hybrid: true,
      onsite: true,
    },
  ],
  remoteAlsoOk: [],
  timezoneCurrent: 60,
  timezoneMin: -120,
  timezoneMax: 240,
  contractTypes: ['permanent'],
  engagements: ['employee'],
  noticePeriodDays: 30,
  salary: { min: 90000, max: null, currency: 'EUR', period: 'year' },
  acceptsAnyCurrency: false,
  acceptedCurrencies: ['EUR', 'USD'],
};

/** A stored profile row built from a write, as the database returns it. */
function storedRow(over: Partial<ProfileRow> = {}): ProfileRow {
  const { profile } = toProfileWrite(job, terms);
  return {
    ...profile,
    id: 'p1',
    userId: 'u1',
    state: 'draft',
    publishedAt: null,
    postSearch: false,
    indeedSearch: false,
    boardSearch: true,
    boardSearchOnAt: '2026-11-08T00:00:00Z',
    postSearchOnAt: null,
    indeedSearchOnAt: null,
    matchVersion: 0,
    searchesVersion: null,
    prefilterCheckedVersion: null,
    resumeFilename: null,
    resumeKey: null,
    resumeSha256: null,
    resumeSizeBytes: null,
    resumeUploadedAt: null,
    createdAt: '2026-11-08T00:00:00Z',
    updatedAt: '2026-11-08T00:00:00Z',
    ...over,
  };
}

function storedSkills(): SkillRow[] {
  return toProfileWrite(job, terms).skills.map((s, i) => ({
    ...s,
    id: `s${i}`,
    userId: 'u1',
    profileId: 'p1',
    createdAt: '2026-11-08T00:00:00Z',
    updatedAt: '2026-11-08T00:00:00Z',
  }));
}

function skill(over: Partial<SkillRow>): SkillRow {
  return {
    id: 's',
    userId: 'u1',
    profileId: 'p1',
    technology: 'typescript',
    isMain: false,
    createdAt: '2026-11-08T00:00:00Z',
    updatedAt: '2026-11-08T00:00:00Z',
    ...over,
  };
}

describe('jobColumns', () => {
  it('jobColumns carries acceptsOtherPostingLanguages', () => {
    expect(jobColumns(job).acceptsOtherPostingLanguages).toBe(true);
    expect(
      jobColumns({ ...job, acceptsOtherPostingLanguages: false })
        .acceptsOtherPostingLanguages,
    ).toBe(false);
  });
});

describe('toProfileWrite', () => {
  it('writes exactly the create_profile_from_setup keys', () => {
    const { profile } = toProfileWrite(job, terms);
    expect(Object.keys(profile).sort()).toEqual(
      [
        'position',
        'yearsOfExperience',
        'timezoneCurrent',
        'timezoneMin',
        'timezoneMax',
        'engagements',
        'seniorities',
        'noticePeriodDays',
        'contractTypes',
        'locations',
        'remoteAlsoOk',
        'languages',
        'acceptsOtherPostingLanguages',
        'salaryMin',
        'salaryMax',
        'salaryCurrency',
        'salaryPeriod',
        'acceptsAnyCurrency',
        'acceptedCurrencies',
      ].sort(),
    );
    expect(profile).toMatchObject({
      position: 'frontend_engineer',
      yearsOfExperience: 6,
      seniorities: ['senior', 'staff'],
      languages: job.languages,
      timezoneCurrent: 60,
      timezoneMin: -120,
      timezoneMax: 240,
      contractTypes: ['permanent'],
      engagements: ['employee'],
      noticePeriodDays: 30,
      salaryMin: 90000,
      salaryMax: null,
      salaryCurrency: 'EUR',
      salaryPeriod: 'year',
      acceptsAnyCurrency: false,
      acceptedCurrencies: ['EUR', 'USD'],
    });
  });

  it('writes each tech with its main-stack mark', () => {
    expect(toProfileWrite(job, terms).skills).toEqual([
      { technology: 'typescript', isMain: true },
      { technology: 'saas', isMain: false },
    ]);
  });

  it('builds locations by arrangement in the place JSON the database accepts', () => {
    expect(toProfileWrite(job, terms).profile.locations).toEqual({
      remote: [],
      hybrid: [
        { kind: 'region', code: 'EU' },
        { kind: 'city', id: BERLIN },
      ],
      onsite: [{ kind: 'city', id: BERLIN }],
    });
  });

  it('termsColumns writes salaryMax', () => {
    expect(
      termsColumns({
        ...terms,
        salary: { min: 100000, max: 150000, currency: 'EUR', period: 'year' },
      }),
    ).toMatchObject({ salaryMin: 100000, salaryMax: 150000 });
  });

  it('writes the four salary keys as null without a salary', () => {
    expect(
      toProfileWrite(job, { ...terms, salary: null }).profile,
    ).toMatchObject({
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
    });
  });

  it('is the two halves together', () => {
    expect(toProfileWrite(job, terms)).toEqual({
      profile: { ...jobColumns(job), ...termsColumns(terms) },
      skills: jobSkills(job),
    });
  });
});

describe('fromProfile', () => {
  it('round-trips the answers', () => {
    expect(fromProfile(storedRow(), storedSkills())).toEqual({ job, terms });
    expect(
      fromProfile(storedRow(), storedSkills()).job.acceptsOtherPostingLanguages,
    ).toBe(true);
  });

  it('round-trips no salary and any currency', () => {
    const t = {
      ...terms,
      salary: null,
      acceptsAnyCurrency: true,
      acceptedCurrencies: [],
    };
    const { profile } = toProfileWrite(job, t);
    expect(fromProfile(storedRow(profile), storedSkills()).terms).toEqual(t);
  });

  it('reads a maximum-only row as { min: null, max: 150000, ... }', () => {
    const { profile } = toProfileWrite(job, terms);
    expect(
      fromProfile(
        storedRow({ ...profile, salaryMin: null, salaryMax: 150000 }),
        storedSkills(),
      ).terms.salary,
    ).toEqual({ min: null, max: 150000, currency: 'EUR', period: 'year' });
  });

  it('reads values setup never writes: notice 45', () => {
    const r = fromProfile(storedRow({ noticePeriodDays: 45 }), [
      skill({ technology: 'typescript', isMain: true }),
    ]);
    expect(r.job.techs).toEqual([{ code: 'typescript', main: true }]);
    expect(r.terms.noticePeriodDays).toBe(30);
    expect(jobSchema(isSearchableTech).safeParse(r.job).success).toBe(true);
    expect(termsSchema.safeParse(r.terms).success).toBe(true);
  });

  it('snaps stored offsets into the offered list and still saves', () => {
    const r = fromProfile(
      storedRow({
        noticePeriodDays: 45,
        timezoneCurrent: 100,
        timezoneMin: -150,
        timezoneMax: 100,
      }),
      [skill({ technology: 'typescript', isMain: true })],
    );
    expect(r.terms).toMatchObject({
      timezoneCurrent: 120,
      timezoneMin: -180,
      timezoneMax: 120,
    });
    expect(jobSchema(isSearchableTech).safeParse(r.job).success).toBe(true);
    expect(termsSchema.safeParse(r.terms).success).toBe(true);
  });

  it('merges a place listed under several arrangements into one row, in first-seen order', () => {
    const r = fromProfile(
      storedRow({
        locations: {
          remote: [{ kind: 'country', code: 'DE' }],
          hybrid: [
            { kind: 'city', id: BERLIN.toUpperCase() },
            { kind: 'country', code: 'DE' },
          ],
          onsite: [{ kind: 'city', id: BERLIN }],
        },
      }),
      storedSkills(),
    );
    // The stored remote entry is ignored.
    expect(r.terms.places).toEqual([
      {
        place: { kind: 'city', id: BERLIN },
        hybrid: true,
        onsite: true,
      },
      {
        place: { kind: 'country', code: 'DE' },
        hybrid: true,
        onsite: false,
      },
    ]);
  });

  it('skips a stored worldwide entry', () => {
    const r = fromProfile(
      storedRow({
        locations: {
          remote: [{ kind: 'worldwide' }],
          hybrid: [{ kind: 'worldwide' }],
          onsite: [{ kind: 'country', code: 'DE' }],
        },
      }),
      storedSkills(),
    );
    expect(r.terms.places).toEqual([
      {
        place: { kind: 'country', code: 'DE' },
        hybrid: false,
        onsite: true,
      },
    ]);
  });

  it('reads one row per tech with its main-stack mark', () => {
    const r = fromProfile(storedRow(), [
      skill({ technology: 'rust', isMain: false }),
      skill({ technology: 'go', isMain: true }),
    ]);
    expect(r.job.techs).toEqual([
      { code: 'rust', main: false },
      { code: 'go', main: true },
    ]);
  });

  it('drops values the step lists never offer and malformed JSON entries', () => {
    const r = fromProfile(
      storedRow({
        seniorities: ['unstated', 'senior'],
        contractTypes: ['unstated'],
        engagements: ['employee', 'unstated'],
        languages: [
          { lang: 'en', level: 'fluent' },
          { lang: 'en', level: 'native' },
          { lang: 'fr', level: 'basic' },
          'de',
        ],
        locations: {
          remote: [{ kind: 'planet', code: 'MARS' }, { kind: 'worldwide' }],
          hybrid: [],
          onsite: [],
        },
      }),
      storedSkills(),
    );
    expect(r.job.seniorities).toEqual(['senior']);
    expect(r.terms.contractTypes).toEqual([]);
    expect(r.terms.engagements).toEqual(['employee']);
    expect(r.job.languages).toEqual([{ lang: 'en', level: 'fluent' }]);
    expect(r.terms.places).toEqual([]);
  });
});

describe('remote OK-too places', () => {
  const rabat = {
    place: { kind: 'city' as const, id: BERLIN },
    hybrid: true,
    onsite: true,
  };

  it('termsColumns writes locations.remote as [] and the OK-too places', () => {
    const cols = termsColumns({
      ...terms,
      places: [rabat],
      remoteAlsoOk: [{ kind: 'country', code: 'US' }],
    });
    expect(cols.locations).toEqual({
      remote: [],
      hybrid: [{ kind: 'city', id: BERLIN }],
      onsite: [{ kind: 'city', id: BERLIN }],
    });
    expect(cols.remoteAlsoOk).toEqual([{ kind: 'country', code: 'US' }]);
  });

  it('the reader maps remoteAlsoOk back and drops old remote places', () => {
    const r = fromProfile(
      storedRow({
        locations: {
          remote: [{ kind: 'region', code: 'EU' }],
          hybrid: [{ kind: 'city', id: BERLIN }],
          onsite: [],
        },
        remoteAlsoOk: [{ kind: 'country', code: 'US' }],
      }),
      storedSkills(),
    );
    expect(r.terms.remoteAlsoOk).toEqual([{ kind: 'country', code: 'US' }]);
    expect(r.terms.places).toEqual([
      { place: { kind: 'city', id: BERLIN }, hybrid: true, onsite: false },
    ]);
  });
});
