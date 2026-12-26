import type { StoredMatch } from '../repositories/matcher.repository';
import { verdictOf } from '../rules/decide';
import { restsOn, type Check, type RuleName } from '../rules/types';
import {
  compareDecision,
  compareJob,
  isExpected,
  type Difference,
} from './compare';

const check = (
  rule: RuleName,
  outcome: Check['outcome'],
  over: Partial<Check> = {},
): Check =>
  ({
    rule,
    outcome,
    jobValue: null,
    profileValue: null,
    reason: 'r',
    ...restsOn(null),
    ...over,
  }) as Check;

/** A salary check that converted a job's pay to the profile's USD, as `checkSalary` writes it. */
const salary = (
  outcome: Check['outcome'],
  over: {
    from?: string;
    profile?: Record<string, unknown>;
    converted?: number;
  } = {},
) =>
  check('salary', outcome, {
    jobValue: {
      min: 60_000,
      max: 60_000,
      currency: over.from ?? 'EUR',
      period: 'year',
    },
    profileValue: {
      min: 50_000,
      max: null,
      currency: 'USD',
      period: 'year',
      ...over.profile,
    },
    detail: {
      average: 60_000,
      // The rates moved: another amount for each outcome.
      converted: over.converted ?? (outcome === 'pass' ? 66_000 : 40_000),
    },
  });

/** A row whose outcome follows from its checks, as `decide` writes it. */
function match(
  checks: Check[] = [check('position', 'pass'), salary('pass')],
  over: Partial<StoredMatch> = {},
): StoredMatch {
  return {
    profileId: 'p1',
    userId: 'u1',
    jobId: 'j1',
    extractionId: 'e1',
    factsHash: 'h1',
    profileVersion: 1,
    eligibilityVersion: 0,
    ...verdictOf(checks),
    stackMissing: 0,
    locationTier: 1,
    locationRank: 2,
    checks,
    fitSources: null,
    placePostedAt: null,
    placeFirstSeenAt: null,
    ...over,
  };
}

describe('compareDecision', () => {
  it('finds nothing between equal rows', () => {
    expect(compareDecision(match(), match())).toBeNull();
  });

  it.each([
    ['outcome', { outcome: 'review' }],
    ['unverified', { unverified: true }],
    ['review', { review: { rule: 'stack', field: 'techStack' } }],
    ['locationTier', { locationTier: 3 }],
    ['locationRank', { locationRank: 1 }],
    ['stackMissing', { stackMissing: 2 }],
  ] as [string, Partial<StoredMatch>][])('compares %s', (field, over) => {
    expect(compareDecision(match(undefined, over), match())).toEqual({
      jobId: 'j1',
      profileId: 'p1',
      kind: 'decision',
      fields: [field],
    });
  });

  it("compares each rule's outcome, and a rule only one side has", () => {
    const stored = match([
      check('position', 'unknown'),
      check('stack', 'pass'),
    ]);
    const fresh = match([check('position', 'pass'), check('postAge', 'pass')]);
    expect(compareDecision(stored, fresh)?.fields).toEqual([
      'rule:position',
      'rule:stack',
      'rule:postAge',
    ]);
  });

  it('ignores reasons, versions and place times', () => {
    const fresh = match([
      check('position', 'pass', { reason: 'other', detail: 1 }),
      salary('pass'),
    ]);
    fresh.placePostedAt = new Date();
    fresh.placeFirstSeenAt = new Date();
    fresh.profileVersion = 9;
    expect(compareDecision(match(), fresh)).toBeNull();
  });

  describe('exchange rates', () => {
    const passes = match();
    const fails = match([check('position', 'pass'), salary('fail')]);

    it('are the cause when only the salary rule and what follows from it differ', () => {
      expect(compareDecision(passes, fails)).toEqual({
        jobId: 'j1',
        profileId: 'p1',
        kind: 'rates',
        fields: ['outcome', 'rule:salary'],
      });
    });

    it('are the cause when one side had no rate to convert with', () => {
      const unconverted = salary('unknown');
      delete (unconverted as { detail?: unknown }).detail;
      expect(
        compareDecision(match([unconverted]), match([salary('fail')]))?.kind,
      ).toBe('rates');
    });

    it.each([
      ['the facts differ', { ...passes, factsHash: 'h2' }, fails],
      [
        'the stored outcome does not follow from the stored rules',
        { ...passes, outcome: 'review' as const },
        fails,
      ],
      ['another field differs', { ...passes, locationTier: 3 as const }, fails],
      [
        'another rule differs',
        match([check('position', 'unknown'), salary('pass')]),
        fails,
      ],
      [
        'nothing was converted',
        match([salary('pass', { from: 'USD' })]),
        match([salary('fail', { from: 'USD' })]),
      ],
      [
        "the profile's minimum changed",
        match([salary('pass')]),
        match([salary('fail', { profile: { min: 150_000 } })]),
      ],
      [
        "the profile's currency changed",
        match([salary('pass', { profile: { currency: 'EUR' } })]),
        match([salary('fail')]),
      ],
      [
        "the job's salary changed",
        match([salary('pass', { from: 'GBP' })]),
        match([salary('fail')]),
      ],
      [
        'the converted pay is the same',
        match([salary('pass', { converted: 45_000 })]),
        match([salary('fail', { converted: 45_000 })]),
      ],
    ])('are not the cause when %s', (_name, stored, fresh) => {
      expect(compareDecision(stored, fresh)?.kind).toBe('decision');
    });
  });
});

it.each<[Difference['kind'], boolean]>([
  ['facts', false],
  ['decision', false],
  ['rates', true],
  ['new_city', true],
])('a %s difference is expected: %s', (kind, expected) => {
  expect(isExpected({ jobId: 'j1', profileId: null, kind, fields: [] })).toBe(
    expected,
  );
});

describe('compareJob', () => {
  const stored = {
    factsHash: 'h1',
    factsSavedAt: new Date('2026-12-20T08:00:00Z'),
    closed: false,
    published: ['p1'],
    rows: [match()],
  };
  const fresh = { factsHash: 'h1', rows: [match()] };

  it('finds nothing on an equal job', () => {
    expect(compareJob('j1', stored, fresh)).toEqual([]);
  });

  it('reports other facts once, beside the decisions', () => {
    expect(compareJob('j1', stored, { ...fresh, factsHash: 'h2' })).toEqual([
      { jobId: 'j1', profileId: null, kind: 'facts', fields: ['factsHash'] },
    ]);
  });

  it('reports a job that cannot be computed', () => {
    expect(compareJob('j1', stored, null)).toEqual([
      { jobId: 'j1', profileId: null, kind: 'facts', fields: ['not_computed'] },
    ]);
  });

  it('reports a row missing on either side, for published profiles only', () => {
    const at = (profileId: string) => match(undefined, { profileId });
    expect(
      compareJob(
        'j1',
        {
          ...stored,
          published: ['p1', 'p2'],
          rows: [at('p1'), at('p2'), at('draft')],
        },
        { factsHash: 'h1', rows: [at('p1'), at('p3')] },
      ),
    ).toEqual([
      {
        jobId: 'j1',
        profileId: 'p3',
        kind: 'decision',
        fields: ['stored_row_missing'],
      },
      {
        jobId: 'j1',
        profileId: 'p2',
        kind: 'decision',
        fields: ['computed_row_missing'],
      },
    ]);
  });

  it('reports stored facts that say closed where computing finds the job open', () => {
    expect(
      compareJob('j1', { ...stored, closed: true, rows: [] }, fresh),
    ).toEqual([
      { jobId: 'j1', profileId: null, kind: 'facts', fields: ['closed'] },
    ]);
  });

  it('compares no rows of a job whose stored facts are closed: they are kept as they were', () => {
    expect(
      compareJob(
        'j1',
        { ...stored, closed: true, rows: [] },
        { ...fresh, factsHash: 'h2' },
      ),
    ).toEqual([
      { jobId: 'j1', profileId: null, kind: 'facts', fields: ['factsHash'] },
    ]);
  });
});
