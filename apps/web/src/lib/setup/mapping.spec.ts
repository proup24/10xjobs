// @vitest-environment node
import { isSearchableTech, SkillDomain } from '@xjobs/database/enums';
import { describe, expect, it } from 'vitest';
import {
  jobSchema,
  termsSchema,
  type JobAnswers,
  type TermsAnswers,
} from './answers';
import {
  DEFAULT_IMPORTANCE,
  domainFor,
  fromProfile,
  jobColumns,
  jobSkills,
  masteryToRating,
  ratingToMastery,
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
    { code: 'typescript', rating: 5 },
    { code: 'saas', rating: 2 },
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
  salary: { min: 90000, currency: 'EUR', period: 'year' },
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
    domain: 'backend',
    mastery: 6,
    importance: 5,
    createdAt: '2026-11-08T00:00:00Z',
    updatedAt: '2026-11-08T00:00:00Z',
    ...over,
  };
}

describe('domainFor', () => {
  it.each([
    ['backend_engineer', SkillDomain.backend],
    ['frontend_engineer', SkillDomain.frontend],
    ['fullstack_engineer', SkillDomain.fullstack],
    ['mobile_engineer', SkillDomain.mobile],
    ['devops_engineer', SkillDomain.devops],
    ['site_reliability_engineer', SkillDomain.devops],
    ['platform_engineer', SkillDomain.devops],
    ['cloud_engineer', SkillDomain.devops],
    ['data_engineer', SkillDomain.data],
    ['ml_engineer', SkillDomain.ml],
    ['ai_engineer', SkillDomain.ml],
    ['security_engineer', SkillDomain.security],
    ['qa_engineer', SkillDomain.qa],
    ['embedded_engineer', SkillDomain.backend],
    ['brand_new_code', SkillDomain.backend],
  ])('%s → %s', (position, domain) => {
    expect(domainFor(position)).toBe(domain);
  });
});

describe('rating ↔ mastery', () => {
  it('stores rating × 2', () => {
    expect([1, 2, 3, 4, 5].map((r) => ratingToMastery(r as 1))).toEqual([
      2, 4, 6, 8, 10,
    ]);
  });

  it.each([
    [0, 1],
    [1, 1],
    [2, 1],
    [3, 2],
    [7, 4],
    [8, 4],
    [10, 5],
  ])('reads mastery %i as rating %i', (mastery, rating) => {
    expect(masteryToRating(mastery)).toBe(rating);
  });
});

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
      salaryCurrency: 'EUR',
      salaryPeriod: 'year',
      acceptsAnyCurrency: false,
      acceptedCurrencies: ['EUR', 'USD'],
    });
  });

  it('gives the position domain and the default importance to every skill', () => {
    expect(toProfileWrite(job, terms).skills).toEqual([
      {
        technology: 'typescript',
        domain: 'frontend',
        mastery: 10,
        importance: DEFAULT_IMPORTANCE,
      },
      {
        technology: 'saas',
        domain: 'frontend',
        mastery: 4,
        importance: DEFAULT_IMPORTANCE,
      },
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

  it('gives every tech the default importance', () => {
    const { skills } = toProfileWrite(job, terms);
    expect(skills.length).toBeGreaterThan(0);
    for (const s of skills) expect(s.importance).toBe(DEFAULT_IMPORTANCE);
  });

  it('writes the three salary keys as null without a salary', () => {
    expect(
      toProfileWrite(job, { ...terms, salary: null }).profile,
    ).toMatchObject({
      salaryMin: null,
      salaryCurrency: null,
      salaryPeriod: null,
    });
  });

  it('refuses an unrated tech', () => {
    expect(() =>
      toProfileWrite({ ...job, techs: [{ code: 'go', rating: null }] }, terms),
    ).toThrow();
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

  it('reads values setup never writes: mastery 7, importance 8, notice 45', () => {
    const r = fromProfile(storedRow({ noticePeriodDays: 45 }), [
      skill({ technology: 'typescript', mastery: 7, importance: 8 }),
    ]);
    expect(r.job.techs).toEqual([{ code: 'typescript', rating: 4 }]);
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
      [skill({ technology: 'typescript', mastery: 7, importance: 8 })],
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

  it('reads one rating per tech, with no star', () => {
    const r = fromProfile(storedRow(), [
      skill({ technology: 'rust', mastery: 6, importance: 9 }),
      skill({ technology: 'go', mastery: 8, importance: 10 }),
    ]);
    expect(r.job.techs).toEqual([
      { code: 'rust', rating: 3 },
      { code: 'go', rating: 4 },
    ]);
  });

  it('merges a tech stored under two domains into one row', () => {
    const r = fromProfile(storedRow(), [
      skill({ technology: 'typescript', domain: 'backend', mastery: 6 }),
      skill({
        technology: 'typescript',
        domain: 'frontend',
        mastery: 9,
        importance: 7,
      }),
    ]);
    expect(r.job.techs).toEqual([{ code: 'typescript', rating: 5 }]);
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
