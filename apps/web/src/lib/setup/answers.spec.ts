// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  aboutSchema,
  eligibilitySchema,
  jobSchema,
  parseDraft,
  parseNewProfileDraft,
  termsSchema,
  type AboutAnswers,
  type EligibilityAnswers,
  type JobAnswers,
  type TermsAnswers,
} from './answers';

const BERLIN = '8f9c1a52-3b1e-4c7a-9d2e-1f0a2b3c4d5e';
const searchable = (code: string) => code !== 'saas';
const job = jobSchema(searchable);

/** Every issue path of a failed parse, dotted. */
function paths(schema: z.ZodType, value: unknown): string[] {
  const r = schema.safeParse(value);
  return r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
}

const about: AboutAnswers = {
  name: 'Ada Lovelace',
  phone: null,
  linkedin: null,
  links: [{ kind: 'github', value: 'https://github.com/ada' }],
};

const eligibility: EligibilityAnswers = {
  residenceCountry: 'DE',
  acceptsSponsorship: true,
  authorizations: [{ kind: 'citizenship', place: 'DE' }],
  noneConfirmed: false,
};

const jobAnswers: JobAnswers = {
  position: 'backend_engineer',
  yearsOfExperience: 6,
  seniorities: ['senior'],
  techs: [
    { code: 'typescript', main: true },
    { code: 'saas', main: false },
  ],
  languages: [{ lang: 'en', level: 'fluent' }],
  acceptsOtherPostingLanguages: false,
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
  acceptsAnyCurrency: true,
  acceptedCurrencies: [],
};

describe('aboutSchema', () => {
  it('accepts a valid answer and trims the name', () => {
    const r = aboutSchema.parse({ ...about, name: '  Ada  ' });
    expect(r.name).toBe('Ada');
  });

  it('refuses an empty name', () => {
    expect(paths(aboutSchema, { ...about, name: '   ' })).toEqual(['name']);
  });

  it('refuses a name over 200 chars', () => {
    expect(paths(aboutSchema, { ...about, name: 'a'.repeat(201) })).toEqual([
      'name',
    ]);
  });

  it('refuses a link that is not http(s)', () => {
    expect(
      paths(aboutSchema, {
        ...about,
        links: [{ kind: 'website', value: 'javascript:alert(1)' }],
      }),
    ).toEqual(['links.0.value']);
    expect(
      paths(aboutSchema, {
        ...about,
        links: [{ kind: 'website', value: 'not a url' }],
      }),
    ).toEqual(['links.0.value']);
  });

  it('refuses a duplicate link', () => {
    expect(
      paths(aboutSchema, {
        ...about,
        links: [about.links[0], about.links[0]],
      }),
    ).toEqual(['links.1.value']);
  });

  it('allows the same URL under two kinds', () => {
    expect(
      paths(aboutSchema, {
        ...about,
        links: [
          { kind: 'portfolio', value: 'https://ada.dev' },
          { kind: 'website', value: 'https://ada.dev' },
        ],
      }),
    ).toEqual([]);
  });
});

describe('eligibilitySchema', () => {
  it('accepts a valid answer', () => {
    expect(paths(eligibilitySchema, eligibility)).toEqual([]);
  });

  it('empty authorizations without noneConfirmed is refused', () => {
    expect(
      paths(eligibilitySchema, { ...eligibility, authorizations: [] }),
    ).toEqual(['noneConfirmed']);
  });

  it('empty authorizations with noneConfirmed is accepted', () => {
    expect(
      paths(eligibilitySchema, {
        ...eligibility,
        authorizations: [],
        noneConfirmed: true,
      }),
    ).toEqual([]);
  });

  it('refuses a duplicate authorization', () => {
    expect(
      paths(eligibilitySchema, {
        ...eligibility,
        authorizations: [
          eligibility.authorizations[0],
          eligibility.authorizations[0],
        ],
      }),
    ).toEqual(['authorizations.1']);
  });

  it('refuses an unknown authorization kind', () => {
    expect(
      paths(eligibilitySchema, {
        ...eligibility,
        authorizations: [{ kind: 'visa', place: 'DE' }],
      }),
    ).toEqual(['authorizations.0.kind']);
  });
});

describe('jobSchema', () => {
  it('accepts a valid answer', () => {
    expect(paths(job, jobAnswers)).toEqual([]);
  });

  it.each([-1, 61, 2.5])('refuses %d years of experience', (years) => {
    expect(paths(job, { ...jobAnswers, yearsOfExperience: years })).toEqual([
      'yearsOfExperience',
    ]);
  });

  it('needs at least one seniority', () => {
    expect(paths(job, { ...jobAnswers, seniorities: [] })).toEqual([
      'seniorities',
    ]);
  });

  it('needs one main-stack tech', () => {
    const r = job.safeParse({
      ...jobAnswers,
      techs: [{ code: 'typescript', main: false }],
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
      ['techs', 'Mark at least one main-stack technology'],
    ]);
  });

  it('reads an old draft tech with a rating as not main', () => {
    const draft = parseDraft({
      version: 1,
      job: { ...jobAnswers, techs: [{ code: 'react', rating: 4 }] },
    });
    expect(draft?.job?.techs).toEqual([{ code: 'react', main: false }]);
    const r = job.safeParse(draft?.job);
    expect(r.error?.issues.map((i) => i.message)).toEqual([
      'Mark at least one main-stack technology',
    ]);
  });

  it('reads a tech with no main flag as not main', () => {
    const r = job.safeParse({
      ...jobAnswers,
      techs: [{ code: 'typescript' }],
    });
    expect(r.success).toBe(false);
  });

  it('needs one tech we can search for', () => {
    const r = job.safeParse({
      ...jobAnswers,
      techs: [{ code: 'saas', main: true }],
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
      ['techs', 'Add at least one tech we can search for'],
    ]);
  });

  it('refuses the same tech twice', () => {
    expect(
      paths(job, {
        ...jobAnswers,
        techs: [jobAnswers.techs[0], { ...jobAnswers.techs[0] }],
      }),
    ).toEqual(['techs.1.code']);
  });

  it('needs at least one language', () => {
    expect(paths(job, { ...jobAnswers, languages: [] })).toEqual(['languages']);
  });

  it('refuses the same language twice', () => {
    expect(
      paths(job, {
        ...jobAnswers,
        languages: [
          { lang: 'en', level: 'fluent' },
          { lang: 'en', level: 'native' },
        ],
      }),
    ).toEqual(['languages.1.lang']);
  });
});

describe('termsSchema', () => {
  const row = (over: Partial<TermsAnswers['places'][number]>) => ({
    place: { kind: 'country', code: 'DE' } as const,
    hybrid: true,
    onsite: false,
    ...over,
  });

  it('accepts a valid answer', () => {
    expect(paths(termsSchema, terms)).toEqual([]);
  });

  it('accepts no salary', () => {
    expect(paths(termsSchema, { ...terms, salary: null })).toEqual([]);
  });

  it('accepts no places at all and no OK-too places', () => {
    expect(paths(termsSchema, { ...terms, places: [] })).toEqual([]);
  });

  it('refuses a Worldwide or repeated OK-too place', () => {
    expect(
      paths(termsSchema, {
        ...terms,
        remoteAlsoOk: [
          { kind: 'region', code: 'GLOBAL' },
          { kind: 'country', code: 'US' },
          { kind: 'country', code: 'US' },
        ],
      }),
    ).toEqual(['remoteAlsoOk.0', 'remoteAlsoOk.2']);
  });

  it('refuses a city as an OK-too place', () => {
    const r = termsSchema.safeParse({
      ...terms,
      remoteAlsoOk: [
        { kind: 'city', id: '0b8f5c1e-1d2a-4c3b-9e4f-5a6b7c8d9e0f' },
      ],
    });
    expect(r.success).toBe(false);
  });

  it('needs at least one arrangement per row', () => {
    expect(
      paths(termsSchema, {
        ...terms,
        places: [row({ hybrid: false, onsite: false })],
      }),
    ).toEqual(['places.0']);
  });

  it('refuses the same place twice (city ids in any case)', () => {
    expect(
      paths(termsSchema, {
        ...terms,
        places: [
          row({ place: { kind: 'city', id: BERLIN } }),
          row({ place: { kind: 'city', id: BERLIN.toUpperCase() } }),
        ],
      }),
    ).toEqual(['places.1.place']);
  });

  it('refuses GLOBAL', () => {
    expect(
      paths(termsSchema, {
        ...terms,
        places: [row({ place: { kind: 'region', code: 'GLOBAL' } })],
      }),
    ).toEqual(['places.0.place']);
  });

  it('GLOBAL asks for regions instead', () => {
    const r = termsSchema.safeParse({
      ...terms,
      places: [row({ place: { kind: 'region', code: 'GLOBAL' } })],
    });
    expect(r.error?.issues.map((i) => i.message)).toEqual([
      'Pick the regions you want instead',
    ]);
  });

  it('refuses a worldwide place', () => {
    expect(
      paths(termsSchema, {
        ...terms,
        places: [row({ place: { kind: 'worldwide' } as never })],
      }),
    ).not.toEqual([]);
  });

  it('refuses a malformed city id', () => {
    expect(
      paths(termsSchema, {
        ...terms,
        places: [row({ place: { kind: 'city', id: 'berlin' } })],
      }),
    ).toEqual(['places.0.place.id']);
  });

  it('refuses more than 20 places in one arrangement', () => {
    const places = Array.from({ length: 21 }, (_, i) =>
      row({ place: { kind: 'country', code: `C${i}` } }),
    );
    expect(paths(termsSchema, { ...terms, places })).toEqual(['places']);
    expect(
      paths(termsSchema, { ...terms, places: places.slice(0, 20) }),
    ).toEqual([]);
  });

  it('refuses a range that ends before it starts', () => {
    expect(
      paths(termsSchema, { ...terms, timezoneMin: 120, timezoneMax: 60 }),
    ).toEqual(['timezoneMax']);
  });

  it('refuses an offset outside -720..840', () => {
    expect(paths(termsSchema, { ...terms, timezoneMax: 900 })).toEqual([
      'timezoneMax',
    ]);
  });

  it.each(['timezoneCurrent', 'timezoneMin', 'timezoneMax'] as const)(
    'refuses a %s that is not an offered offset',
    (field) => {
      expect(
        paths(termsSchema, {
          ...terms,
          timezoneMin: -180,
          timezoneMax: 240,
          [field]: 150,
        }),
      ).toEqual([field]);
    },
  );

  it('needs a contract type and an engagement', () => {
    expect(
      paths(termsSchema, { ...terms, contractTypes: [], engagements: [] }),
    ).toEqual(['contractTypes', 'engagements']);
  });

  it('refuses a notice period that is not an option', () => {
    expect(paths(termsSchema, { ...terms, noticePeriodDays: 45 })).toEqual([
      'noticePeriodDays',
    ]);
  });

  it.each([
    [
      'a zero amount',
      { min: 0, max: null, currency: 'EUR', period: 'year' },
      'salary.min',
    ],
    [
      'a fractional amount',
      { min: 10.5, max: null, currency: 'EUR', period: 'year' },
      'salary.min',
    ],
    [
      'a bad currency',
      { min: 10, max: null, currency: 'euro', period: 'year' },
      'salary.currency',
    ],
    [
      'a bad period',
      { min: 10, max: null, currency: 'EUR', period: 'week' },
      'salary.period',
    ],
    [
      'neither amount',
      { min: null, max: null, currency: 'EUR', period: 'year' },
      'salary.min',
    ],
    [
      'a maximum below the minimum',
      { min: 100000, max: 90000, currency: 'EUR', period: 'year' },
      'salary.max',
    ],
  ])('refuses a salary with %s', (_, salary, path) => {
    expect(paths(termsSchema, { ...terms, salary })).toEqual([path]);
  });

  it('refuses any currency with a list', () => {
    expect(
      paths(termsSchema, { ...terms, acceptedCurrencies: ['EUR'] }),
    ).toEqual(['acceptedCurrencies']);
  });

  it('refuses specific currencies with an empty list', () => {
    expect(paths(termsSchema, { ...terms, acceptsAnyCurrency: false })).toEqual(
      ['acceptedCurrencies'],
    );
    expect(
      paths(termsSchema, {
        ...terms,
        acceptsAnyCurrency: false,
        acceptedCurrencies: ['EUR', 'USD'],
      }),
    ).toEqual([]);
  });
});

describe('parseDraft', () => {
  it('reads a salary saved before the range as a minimum only', () => {
    const { max: _, ...oldSalary } = terms.salary!;
    expect(
      parseDraft({ version: 1, terms: { ...terms, salary: oldSalary } })?.terms
        ?.salary,
    ).toEqual({ ...oldSalary, max: null });
  });

  it('reads a draft saved with remote rows: the flag goes, remote-only rows too', () => {
    const old = {
      ...terms,
      places: [
        {
          place: { kind: 'country', code: 'DE' },
          remote: true,
          hybrid: true,
          onsite: false,
        },
        {
          place: { kind: 'country', code: 'FR' },
          remote: true,
          hybrid: false,
          onsite: false,
        },
      ],
      remoteAlsoOk: undefined,
    };
    const draft = parseDraft({ version: 1, terms: old });
    expect(draft?.terms?.places).toEqual([
      { place: { kind: 'country', code: 'DE' }, hybrid: true, onsite: false },
    ]);
    expect(draft?.terms?.remoteAlsoOk).toEqual([]);
  });

  it('an old draft without the key still parses, as false', () => {
    const { acceptsOtherPostingLanguages: _, ...old } = jobAnswers;
    expect(
      parseDraft({ version: 1, job: old })?.job?.acceptsOtherPostingLanguages,
    ).toBe(false);
  });

  it('reads a version 1 draft', () => {
    expect(parseDraft({ version: 1, job: jobAnswers, terms })).toEqual({
      version: 1,
      job: jobAnswers,
      terms,
    });
    expect(parseDraft({ version: 1 })).toEqual({ version: 1 });
  });

  it('is null for another version', () => {
    expect(parseDraft({ version: 2 })).toBeNull();
  });

  it.each([null, undefined, 'x', 42, [], {}])('is null for %j', (json) => {
    expect(parseDraft(json)).toBeNull();
  });

  it('parseDraft drops worldwide rows', () => {
    const emea = {
      place: { kind: 'region', code: 'EMEA' },
      hybrid: true,
      onsite: false,
    };
    const worldwide = { ...emea, place: { kind: 'worldwide' } };
    expect(
      parseDraft({
        version: 1,
        terms: { ...terms, places: [worldwide, emea] },
      })?.terms?.places,
    ).toEqual([emea]);
  });

  it('keeps the job answers when worldwide was the only place', () => {
    const worldwide = {
      place: { kind: 'worldwide' },
      hybrid: true,
      onsite: false,
    };
    expect(
      parseDraft({
        version: 1,
        job: jobAnswers,
        terms: { ...terms, places: [worldwide] },
      }),
    ).toEqual({ version: 1, job: jobAnswers });
  });

  it('ignores a stored starred key on a tech', () => {
    const r = parseDraft({
      version: 1,
      job: {
        ...jobAnswers,
        techs: [{ code: 'typescript', main: true, starred: true }],
      },
    });
    expect(r?.job?.techs).toEqual([{ code: 'typescript', main: true }]);
  });

  it('is null when an answer has the wrong shape', () => {
    expect(
      parseDraft({ version: 1, job: { ...jobAnswers, techs: 'typescript' } }),
    ).toBeNull();
  });
});

describe('parseNewProfileDraft', () => {
  const ids = { newProfileId: BERLIN, copyFrom: null };

  it('reads a salary saved before the range as a minimum only', () => {
    const { max: _, ...oldSalary } = terms.salary!;
    expect(
      parseNewProfileDraft({
        version: 2,
        ...ids,
        terms: { ...terms, salary: oldSalary },
      })?.terms?.salary,
    ).toEqual({ ...oldSalary, max: null });
  });

  it('reads a version 2 draft', () => {
    expect(
      parseNewProfileDraft({ version: 2, ...ids, job: jobAnswers, terms }),
    ).toEqual({ version: 2, ...ids, job: jobAnswers, terms });
    expect(parseNewProfileDraft({ version: 2, ...ids })).toEqual({
      version: 2,
      ...ids,
    });
    expect(
      parseNewProfileDraft({
        version: 2,
        newProfileId: BERLIN,
        copyFrom: BERLIN,
      }),
    ).toMatchObject({ copyFrom: BERLIN });
  });

  it('is null for a version 1 draft, and parseDraft is null for version 2', () => {
    expect(parseNewProfileDraft({ version: 1, job: jobAnswers })).toBeNull();
    expect(parseDraft({ version: 2, ...ids })).toBeNull();
  });

  it('is null for a bad uuid or a missing id', () => {
    expect(
      parseNewProfileDraft({
        version: 2,
        newProfileId: 'nope',
        copyFrom: null,
      }),
    ).toBeNull();
    expect(
      parseNewProfileDraft({ version: 2, newProfileId: BERLIN, copyFrom: 'x' }),
    ).toBeNull();
    expect(parseNewProfileDraft({ version: 2, copyFrom: null })).toBeNull();
  });

  it('drops worldwide rows', () => {
    const emea = {
      place: { kind: 'region', code: 'EMEA' },
      hybrid: true,
      onsite: false,
    };
    const worldwide = { ...emea, place: { kind: 'worldwide' } };
    expect(
      parseNewProfileDraft({
        version: 2,
        ...ids,
        terms: { ...terms, places: [worldwide, emea] },
      })?.terms?.places,
    ).toEqual([emea]);
  });

  it('keeps the job answers when worldwide was the only place', () => {
    const worldwide = {
      place: { kind: 'worldwide' },
      hybrid: true,
      onsite: false,
    };
    expect(
      parseNewProfileDraft({
        version: 2,
        ...ids,
        job: jobAnswers,
        terms: { ...terms, places: [worldwide] },
      }),
    ).toEqual({ version: 2, ...ids, job: jobAnswers });
  });

  it('an old draft without the key still parses, as false', () => {
    const { acceptsOtherPostingLanguages: _, ...old } = jobAnswers;
    expect(
      parseNewProfileDraft({ version: 2, ...ids, job: old })?.job
        ?.acceptsOtherPostingLanguages,
    ).toBe(false);
  });

  it('is null when an answer has the wrong shape', () => {
    expect(
      parseNewProfileDraft({
        version: 2,
        ...ids,
        job: { ...jobAnswers, techs: 'x' },
      }),
    ).toBeNull();
  });
});
