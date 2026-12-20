import { describe, expect, it } from 'vitest';
import { fixtureDocument } from '../schema/fixture.testing';
import type { GoldenCase, GoldenRequirement } from './golden';
import { BARS, callStats, reportFileName, scoreCase, summarize } from './score';

const reviewed = <T>(value: T) => ({ value, reviewed: true });

const req = (
  text: string,
  code: string,
  kind: GoldenRequirement['kind'],
  group: string | null = null,
): GoldenRequirement => ({
  text,
  code,
  kind,
  domain: null,
  years: null,
  group,
});

/** A case whose golden values equal `fixtureDocument()`. */
function matchingCase(id = 'c1'): GoldenCase {
  return {
    id,
    input: {
      title: 'Backend Engineer',
      description: 'Remote in EMEA',
    },
    expected: {
      roleKind: 'backend',
      seniority: 'senior',
      yearsRequired: { min: 5, max: null },
      contractMonths: null,
      openings: [
        {
          arrangements: ['remote'],
          places: [],
          scope: { kind: 'stated', places: [{ kind: 'region', code: 'EMEA' }] },
        },
      ],
      companyLocation: [],
      requirements: [
        req('Node', 'nodejs', 'main'),
        req('SQL', 'sql', 'must'),
        req('Rust', 'rust', 'nice'),
      ],
      groups: [],
      requiredLanguages: [{ lang: 'en', level: 'fluent' }],
      sponsorship: 'unstated',
      salary: { min: 80000, max: 100000, currency: 'EUR', period: 'year' },
      junkFlags: [],
    },
    drafted: {
      arrangement: reviewed('remote'),
      contractType: reviewed('full_time'),
      isSoftwareEngineeringRole: reviewed(true),
    },
  };
}

describe('scoreCase', () => {
  it('scores a matching document as fully correct', () => {
    const scores = scoreCase(fixtureDocument(), matchingCase());
    for (const [name, s] of Object.entries(scores.facts))
      expect(s, name).toMatchObject({ correct: s!.total });
    expect(Object.keys(scores.facts).length).toBeGreaterThanOrEqual(12);
  });

  it('engagement is not scored', () => {
    const c = matchingCase();
    // An old case file may still carry a reviewed engagement label.
    (c.drafted as Record<string, unknown>).engagement = reviewed('contractor');
    const scores = scoreCase(fixtureDocument(), c);
    expect(scores.facts).not.toHaveProperty('engagement');
    expect(summarize([scores]).facts).not.toHaveProperty('engagement');
  });

  it('ignores a drafted value that is not reviewed', () => {
    const c = matchingCase();
    c.drafted.arrangement = { value: 'onsite', reviewed: false };
    const scores = scoreCase(fixtureDocument(), c);
    expect(scores.facts.arrangement).toBeUndefined();
  });

  it('keeps the answer next to each unreviewed draft, to confirm or review it', () => {
    const c = matchingCase();
    c.drafted.arrangement = { value: 'unstated', reviewed: false };
    c.drafted.contractType = { value: 'full_time', reviewed: false };
    c.drafted.requirements = { value: null, reviewed: false };
    const doc = fixtureDocument();
    doc.arrangement.value = null;
    doc.contractType.quote = 'Full-time';
    const { drafts } = scoreCase(doc, c);
    // null and 'unstated' read alike, as in scoring.
    expect(drafts.arrangement).toMatchObject({
      label: 'unstated',
      agrees: true,
    });
    expect(drafts.contractType).toEqual({
      label: 'full_time',
      got: 'full_time',
      quote: 'Full-time',
      confidence: 'sure',
      agrees: true,
    });
    expect(drafts.isSoftwareEngineeringRole).toBeUndefined();
    expect(drafts.requirements).toMatchObject({ agrees: null });
    expect(drafts.requirements?.got).toEqual([
      { text: 'Node', code: 'nodejs', kind: 'main', domain: null, years: null },
      { text: 'SQL', code: 'sql', kind: 'must', domain: null, years: null },
      { text: 'Rust', code: 'rust', kind: 'nice', domain: null, years: null },
    ]);
  });

  it('marks a draft the answer disagrees with', () => {
    const c = matchingCase();
    c.drafted.isSoftwareEngineeringRole = { value: false, reviewed: false };
    expect(
      scoreCase(fixtureDocument(), c).drafts.isSoftwareEngineeringRole,
    ).toMatchObject({ label: false, got: true, agrees: false });
  });

  it('flags a sure fact the golden value contradicts', () => {
    const doc = fixtureDocument();
    doc.seniority.value = 'junior';
    const scores = scoreCase(doc, matchingCase());
    expect(scores.facts.seniority).toMatchObject({
      correct: 0,
      total: 1,
      confidence: 'sure',
    });
  });

  it('scores yearsRequired as a range', () => {
    const doc = fixtureDocument();
    doc.yearsRequired.value = { min: 5, max: 8 };
    expect(scoreCase(doc, matchingCase()).facts.yearsRequired).toMatchObject({
      correct: 0,
    });
  });

  it('keeps the golden value, the answer and its quote to read a miss', () => {
    const doc = fixtureDocument();
    doc.seniority.value = 'junior';
    doc.seniority.quote = 'Junior developer';
    expect(scoreCase(doc, matchingCase()).facts.seniority).toMatchObject({
      want: 'senior',
      got: 'junior',
      quote: 'Junior developer',
    });
  });

  it('lists opening places as compared, and required codes missed or added', () => {
    const doc = fixtureDocument();
    doc.openings[0].scope = { kind: 'anywhere', places: [], quote: '' };
    doc.techStack.value!.requirements = doc.techStack.value!.requirements.map(
      (r) =>
        r.technology.code === 'sql'
          ? { ...r, technology: { code: 'go', text: 'Go' } }
          : r,
    );
    const scores = scoreCase(doc, matchingCase());
    expect(scores.facts.openingPlaces).toMatchObject({
      want: ['region:EMEA'],
      got: ['worldwide'],
    });
    expect(scores.required).toEqual({ missing: ['sql'], extra: ['go'] });
  });

  it('has no required diff without golden requirements', () => {
    const c = matchingCase();
    delete c.expected.requirements;
    expect(scoreCase(fixtureDocument(), c).required).toBeNull();
  });
});

describe('openingPlaces confidence', () => {
  it('is unsure when there are no openings', () => {
    const doc = fixtureDocument();
    doc.openings = [];
    const c = matchingCase();
    c.expected.openings = [];
    expect(scoreCase(doc, c).facts.openingPlaces?.confidence).toBe('unsure');
  });

  it('is sure when every opening is sure', () => {
    expect(
      scoreCase(fixtureDocument(), matchingCase()).facts.openingPlaces
        ?.confidence,
    ).toBe('sure');
  });
});

describe('location inference facts', () => {
  /** A document whose one opening is India, hinted by a pay clue. */
  function hintedDoc() {
    const doc = fixtureDocument();
    doc.openings[0].scope = {
      kind: 'hinted',
      places: [{ kind: 'country', code: 'IN' }],
      quote: '12-18 LPA',
    };
    doc.openings[0].quote = '12-18 LPA';
    return doc;
  }
  const opening = (kind: 'stated' | 'hinted', places = ['IN']) => ({
    arrangements: ['remote'],
    places: [],
    scope: {
      kind,
      places: places.map((code) => ({ kind: 'country' as const, code })),
    },
  });

  it('scores a hinted opening against a hinted label as right', () => {
    const c = matchingCase();
    c.expected.openings = [opening('hinted')];
    expect(scoreCase(hintedDoc(), c).facts.openingScope).toMatchObject({
      correct: 1,
      want: ['hinted:country:IN'],
      got: ['hinted:country:IN'],
      quote: '12-18 LPA',
    });
  });

  it('scores a hinted opening against a stated label as wrong', () => {
    const c = matchingCase();
    c.expected.openings = [opening('stated')];
    expect(scoreCase(hintedDoc(), c).facts.openingScope).toMatchObject({
      correct: 0,
      want: ['stated:country:IN'],
      got: ['hinted:country:IN'],
    });
  });

  it('compares the scope places too', () => {
    const c = matchingCase();
    c.expected.openings = [opening('hinted', ['PK'])];
    expect(scoreCase(hintedDoc(), c).facts.openingScope?.correct).toBe(0);
  });

  it('compares opening scopes as a multiset', () => {
    const doc = hintedDoc();
    doc.openings.push({
      ...doc.openings[0],
      scope: { ...doc.openings[0].scope, kind: 'stated' },
    });
    const c = matchingCase();
    c.expected.openings = [opening('stated'), opening('hinted')];
    expect(scoreCase(doc, c).facts.openingScope?.correct).toBe(1);
    c.expected.openings = [opening('stated'), opening('stated')];
    expect(scoreCase(doc, c).facts.openingScope?.correct).toBe(0);
  });

  it('counts office and scope places alike in openingPlaces, company places not', () => {
    const doc = fixtureDocument();
    doc.openings[0] = {
      ...doc.openings[0],
      arrangements: ['hybrid', 'remote'],
      places: [
        { kind: 'city', name: 'Paris', countryCode: 'FR', cityId: null },
      ],
      scope: { kind: 'unstated', places: [], quote: '' },
    };
    doc.companyLocation = {
      places: [{ kind: 'country', code: 'US' }],
      quote: 'offices in the US',
    };
    const c = matchingCase();
    // A label with Paris as a stated scope still has the same places.
    c.expected.openings = [
      {
        arrangements: ['hybrid', 'remote'],
        places: [],
        scope: {
          kind: 'stated',
          places: [{ kind: 'city', name: 'Paris', countryCode: 'FR' }],
        },
      },
    ];
    const scores = scoreCase(doc, c);
    expect(scores.facts.openingPlaces).toMatchObject({
      correct: 1,
      want: ['country:FR'],
      got: ['country:FR'],
    });
    expect(scores.facts.openingScope?.correct).toBe(0);
    expect(scores.facts.companyLocation).toMatchObject({
      correct: 0,
      want: [],
      got: ['country:US'],
    });
  });

  it('scores companyLocation only when the label sets it', () => {
    const c = matchingCase();
    delete c.expected.companyLocation;
    expect(
      scoreCase(fixtureDocument(), c).facts.companyLocation,
    ).toBeUndefined();
    c.expected.companyLocation = [];
    expect(scoreCase(fixtureDocument(), c).facts.companyLocation?.correct).toBe(
      1,
    );
  });

  it('scores opening time zones only when a golden opening has them', () => {
    const doc = fixtureDocument();
    doc.openings[0].timezones = [{ fromUtc: 4, toUtc: 4, label: 'GST' }];
    const c = matchingCase();
    expect(scoreCase(doc, c).facts.openingTimezones).toBeUndefined();
    c.expected.openings = [
      {
        ...c.expected.openings![0],
        timezones: [{ fromUtc: 4, toUtc: 4 }],
      },
    ];
    expect(scoreCase(doc, c).facts.openingTimezones).toMatchObject({
      correct: 1,
      want: ['4..4'],
      got: ['4..4'],
    });
    doc.openings[0].timezones = [];
    expect(scoreCase(doc, c).facts.openingTimezones?.correct).toBe(0);
  });

  it('scores work authorization requirements as kind:place', () => {
    const doc = fixtureDocument();
    doc.workAuthorization.value = {
      requirements: [{ kind: 'work-permit', place: 'US' }],
      sponsorship: 'unstated',
    };
    const c = matchingCase();
    expect(scoreCase(doc, c).facts.workAuthorization).toBeUndefined();
    c.expected.workAuthorization = [{ kind: 'work-permit', place: 'US' }];
    expect(scoreCase(doc, c).facts.workAuthorization).toMatchObject({
      correct: 1,
      want: ['work-permit:US'],
      got: ['work-permit:US'],
      confidence: 'sure',
    });
    c.expected.workAuthorization = [];
    expect(scoreCase(doc, c).facts.workAuthorization?.correct).toBe(0);
  });

  it('reports the new facts without counting them toward sureContradicted', () => {
    const doc = fixtureDocument();
    doc.workAuthorization.value = {
      requirements: [{ kind: 'work-permit', place: 'US' }],
      sponsorship: 'unstated',
    };
    const c = matchingCase();
    c.expected.openings = [
      {
        arrangements: ['remote'],
        places: [],
        // An unstated scope contradicts the document's stated one.
        scope: { kind: 'unstated', places: [] },
        timezones: [{ fromUtc: 4, toUtc: 4 }],
      },
      // The second opening keeps openingPlaces right, so only the reported facts miss.
      {
        arrangements: ['remote'],
        places: [{ kind: 'region', code: 'EMEA' }],
        scope: { kind: 'unstated', places: [] },
      },
    ];
    c.expected.companyLocation = [{ kind: 'country', code: 'GB' }];
    c.expected.workAuthorization = [];
    const scores = scoreCase(doc, c);
    for (const name of [
      'openingScope',
      'companyLocation',
      'openingTimezones',
      'workAuthorization',
    ] as const)
      expect(scores.facts[name], name).toMatchObject({
        correct: 0,
        confidence: 'sure',
      });
    const report = summarize([scores]);
    expect(report.facts.openingScope).toEqual({ scored: 1, accuracy: 0 });
    expect(report.facts.companyLocation).toEqual({ scored: 1, accuracy: 0 });
    expect(report.facts.openingTimezones).toEqual({ scored: 1, accuracy: 0 });
    expect(report.facts.workAuthorization).toEqual({ scored: 1, accuracy: 0 });
    expect(report.sureContradicted).toBe(0);
    expect(report.casesWithSureContradiction).toBe(0);
    expect(report.bars.sureContradicted).toBe(true);
  });

  it('ignores a derived work authorization requirement', () => {
    const doc = fixtureDocument();
    doc.workAuthorization.value = {
      requirements: [
        { kind: 'work-permit', place: 'IN', derived: 'no-sponsorship' },
      ] as never,
      sponsorship: 'no',
    };
    const c = matchingCase();
    c.expected.workAuthorization = [];
    expect(scoreCase(doc, c).facts.workAuthorization?.correct).toBe(1);
  });
});

describe('scoreCase main stack by text', () => {
  const uncodedCase = (text: string) => {
    const c = matchingCase();
    c.expected.requirements = [
      {
        text,
        code: null,
        kind: 'main',
        domain: null,
        years: null,
        group: null,
      },
    ];
    return c;
  };
  const withReading = (
    code: string | null,
    text: string,
    kind: 'main' | 'must',
  ) => {
    const doc = fixtureDocument();
    doc.techStack.value!.requirements = [
      {
        ...doc.techStack.value!.requirements[0],
        technology: { code, text },
        kind,
      },
    ];
    return doc;
  };

  it('matches an uncoded main by trimmed, case-insensitive text', () => {
    const doc = withReading(null, ' twilio flex ', 'main');
    expect(
      scoreCase(doc, uncodedCase('Twilio Flex')).facts.mainStack,
    ).toMatchObject({
      correct: 1,
      total: 1,
      want: ['twilio flex'],
      got: ['twilio flex'],
    });
  });

  it('does not match when the reading lists the text as must', () => {
    const doc = withReading(null, 'Twilio Flex', 'must');
    expect(
      scoreCase(doc, uncodedCase('Twilio Flex')).facts.mainStack,
    ).toMatchObject({
      correct: 0,
      total: 1,
    });
  });

  it('never matches a text key to a code', () => {
    const doc = withReading('react', 'React', 'main');
    expect(scoreCase(doc, uncodedCase('React')).facts.mainStack).toMatchObject({
      correct: 0,
      total: 1,
    });
  });

  it('still scores a coded main by code', () => {
    expect(
      scoreCase(fixtureDocument(), matchingCase()).facts.mainStack,
    ).toMatchObject({
      correct: 1,
      total: 1,
      want: ['nodejs'],
    });
  });
});

describe('summarize', () => {
  it('passes when every bar holds', () => {
    const report = summarize([
      scoreCase(fixtureDocument(), matchingCase('a')),
      scoreCase(fixtureDocument(), matchingCase('b')),
    ]);
    expect(report.facts.arrangement.accuracy).toBe(1);
    expect(report.facts.openingPlaces.accuracy).toBe(1);
    expect(report.facts.mainStack.accuracy).toBe(1);
    expect(report.sureContradicted).toBe(0);
    expect(report.pass).toBe(true);
  });

  it('fails the run on a failing location check while the bars pass', () => {
    const c = {
      ...matchingCase(),
      locationCheck: { requireSure: false },
    };
    // Same places as the document (EMEA), another scope kind: only the check fails.
    c.expected.openings = [
      {
        arrangements: ['remote'],
        places: [],
        scope: { kind: 'hinted', places: [{ kind: 'region', code: 'EMEA' }] },
      },
    ];
    const scores = scoreCase(fixtureDocument(), c);
    expect(scores.location?.pass).toBe(false);
    expect(scores.facts.openingPlaces?.correct).toBe(1);
    const report = summarize([
      scores,
      scoreCase(fixtureDocument(), matchingCase('c2')),
    ]);
    expect(Object.values(report.bars).every(Boolean)).toBe(true);
    expect(report.locationCheck).toMatchObject({ checked: 1, pass: false });
    expect(report.locationCheck.failed).toHaveLength(1);
    expect(report.pass).toBe(false);
  });

  it('fails the run when a marked case misreads its role kind', () => {
    const c = { ...matchingCase(), roleKindCheck: true as const };
    c.expected.roleKind = 'tech_lead';
    const report = summarize([
      scoreCase(fixtureDocument(), c),
      scoreCase(fixtureDocument(), matchingCase('c2')),
    ]);
    expect(report.roleKindCheck.checked).toBe(1);
    expect(report.roleKindCheck.pass).toBe(false);
    expect(report.roleKindCheck.failed[0]).toMatchObject({ want: 'tech_lead' });
    expect(report.pass).toBe(false);
  });

  it('reports have no ingest share', () => {
    const report = summarize([scoreCase(fixtureDocument(), matchingCase())]);
    for (const fact of Object.values(report.facts))
      expect(Object.keys(fact).sort()).toEqual(['accuracy', 'scored']);
  });

  it('counts a sure wrong seniority in sureContradicted and fails', () => {
    const doc = fixtureDocument();
    doc.seniority.value = 'junior';
    const report = summarize([scoreCase(doc, matchingCase())]);
    expect(report.sureContradicted).toBeGreaterThan(0);
    expect(report.pass).toBe(false);
  });

  it('does not pass without reviewed arrangement labels', () => {
    const c = matchingCase();
    delete c.drafted.arrangement;
    const report = summarize([scoreCase(fixtureDocument(), c)]);
    expect(report.facts.arrangement.accuracy).toBeNull();
    expect(report.pass).toBe(false);
  });

  it('averages cost and generator calls per job', () => {
    const report = summarize([
      scoreCase(fixtureDocument(), matchingCase('a'), {
        costUsd: 0.1,
        generatorCalls: 1,
      }),
      scoreCase(fixtureDocument(), matchingCase('b'), {
        costUsd: 0.3,
        generatorCalls: 3,
      }),
    ]);
    expect(report.costPerJob).toBeCloseTo(0.2);
    expect(report.generatorCallsPerJob).toBe(2);
  });

  it('reports only generator metrics, with the bars unchanged', () => {
    const report = summarize([scoreCase(fixtureDocument(), matchingCase())]);
    for (const key of [
      'questions',
      'verdicts',
      'rejectionPrecision',
      'rejections',
      'verifierCallsPerJob',
      'roundsPerJob',
    ])
      expect(report).not.toHaveProperty(key);
    expect(Object.keys(report.facts).length).toBeGreaterThanOrEqual(12);
    expect(BARS).toEqual({
      openingPlaces: 0.95,
      arrangement: 0.97,
      mainStack: 0.9,
      sureContradicted: 0.02,
    });
    expect(Object.keys(report.bars).sort()).toEqual(Object.keys(BARS).sort());
  });

  it('counts generator calls from the attempt rows', () => {
    expect(
      callStats([
        { step: 'generation', costUsd: 0.1 },
        { step: 'generation_retry', costUsd: 0.05 },
        { step: 'generation', costUsd: 0.1 },
      ]),
    ).toEqual({ generatorCalls: 3, costUsd: 0.25 });
  });
});

describe('requirement scores', () => {
  it('counts a grouped golden option the generator missed against recall only', () => {
    const doc = fixtureDocument();
    doc.techStack.value = {
      requirements: [
        {
          technology: { text: 'Python', code: 'python' },
          kind: 'main',
          importance: 9,
          domain: null,
          years: null,
          quote: '',
          confidence: 'sure',
          group: null,
        },
      ],
      groups: [],
    };
    const c = matchingCase();
    c.expected.requirements = [
      req('Python', 'python', 'main', 'g1'),
      req('Go', 'go', 'main', 'g1'),
    ];
    c.expected.groups = [{ id: 'g1', min: 1 }];
    const r = summarize([scoreCase(doc, c)]).requirements;
    expect(r.requiredRecall).toBe(0.5);
    expect(r.requiredPrecision).toBe(1);
    expect(r.kindAccuracy).toBe(1);
  });

  it('scores nice requirements apart and reads kind', () => {
    const doc = fixtureDocument();
    const c = matchingCase();
    c.expected.requirements = [
      req('Node', 'nodejs', 'main'),
      req('SQL', 'sql', 'nice'),
      req('Rust', 'rust', 'nice'),
    ];
    const r = summarize([scoreCase(doc, c)]).requirements;
    expect(r.requiredRecall).toBe(1);
    expect(r.requiredPrecision).toBe(0.5);
    expect(r.niceRecall).toBe(0.5);
    expect(r.nicePrecision).toBe(1);
    expect(r.kindAccuracy).toBeCloseTo(2 / 3);
  });

  it('skips domain and years until a human labels them', () => {
    const doc = fixtureDocument();
    const c = matchingCase();
    c.expected.requirements = [
      {
        ...req('Node', 'nodejs', 'main'),
        domain: 'backend',
        years: { min: 3, max: null },
      },
    ];
    c.drafted.requirements = { value: null, reviewed: false };
    expect(summarize([scoreCase(doc, c)]).requirements).toMatchObject({
      domainAccuracy: null,
      yearsAccuracy: null,
    });
    c.drafted.requirements = { value: null, reviewed: true };
    expect(summarize([scoreCase(doc, c)]).requirements).toMatchObject({
      domainAccuracy: 0,
      yearsAccuracy: 0,
    });
  });

  it('reads a null domain or years in a reviewed label as not labeled', () => {
    const doc = fixtureDocument();
    const [node, sql] = doc.techStack.value?.requirements ?? [];
    Object.assign(node, { domain: 'backend', years: { min: 2, max: null } });
    Object.assign(sql, { domain: 'data', years: { min: 5, max: null } });
    const c = matchingCase();
    c.drafted.requirements = { value: null, reviewed: true };
    c.expected.requirements = [
      req('Node', 'nodejs', 'main'),
      req('SQL', 'sql', 'must'),
    ];
    expect(summarize([scoreCase(doc, c)]).requirements).toMatchObject({
      domainAccuracy: null,
      yearsAccuracy: null,
    });
  });

  it('still scores a non-null domain or years in a reviewed label', () => {
    const doc = fixtureDocument();
    const [node, sql] = doc.techStack.value?.requirements ?? [];
    Object.assign(node, { domain: 'backend', years: { min: 2, max: null } });
    Object.assign(sql, { domain: 'data', years: { min: 5, max: null } });
    const c = matchingCase();
    c.drafted.requirements = { value: null, reviewed: true };
    c.expected.requirements = [
      req('Node', 'nodejs', 'main'),
      { ...req('SQL', 'sql', 'must'), domain: 'backend' },
      { ...req('Rust', 'rust', 'nice'), years: { min: 1, max: null } },
    ];
    const counts = scoreCase(doc, c).requirements;
    expect(counts).toMatchObject({
      domainRight: 0,
      domainTotal: 1,
      yearsRight: 0,
      yearsTotal: 1,
    });
  });
});

describe('reportFileName', () => {
  it('names the report after the generator model', () => {
    expect(reportFileName('anthropic/claude-opus-5.5')).toBe(
      'last-report.anthropic-claude-opus-5-5.json',
    );
    expect(reportFileName('deepseek/deepseek-v4.1-flash-1017')).toBe(
      'last-report.deepseek-deepseek-v4-1-flash-1017.json',
    );
  });
});
