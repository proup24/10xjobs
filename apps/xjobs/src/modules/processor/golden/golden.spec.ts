import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SEED } from '../vocab/seed-data';
import { convertGoldenCase, GOLDEN_CASES_DIR, loadGolden } from './golden';

const CASES_DIR = GOLDEN_CASES_DIR;
const files = readdirSync(CASES_DIR).filter((f) => f.endsWith('.json'));
const cases = loadGolden();
const text = JSON.stringify(cases);

describe('golden set', () => {
  it('parses every case file', () => {
    expect(files.length).toBeGreaterThanOrEqual(60);
    expect(cases).toHaveLength(files.length);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  });

  it('labels every opening in the v5 shape (places and a hiring scope)', () => {
    expect(text).not.toContain('placeStrictness');
    expect(text).not.toContain('"worldwide"');
    for (const c of cases) {
      for (const o of c.expected.openings ?? []) {
        const placed = o.scope.kind === 'stated' || o.scope.kind === 'hinted';
        expect(o.scope.places.length > 0, c.id).toBe(placed);
      }
    }
  });

  it('holds the hand-fixed v5 labels', () => {
    const byId = (id: string) => cases.find((c) => c.id === id)!.expected;
    // "We have an office in London, but we hire anywhere in the world"
    expect(byId('316').openings).toEqual([
      {
        arrangements: ['unstated'],
        places: [],
        scope: { kind: 'anywhere', places: [] },
      },
    ]);
    expect(byId('316').companyLocation).toEqual([
      { kind: 'city', name: 'London', countryCode: 'GB' },
    ]);
    // "Toronto, Ontario (Hybrid/Remote)": the office limits the remote hire too.
    expect(byId('1537').openings?.[1].scope.kind).toBe('stated');
    // Company places are labelled only where v4 judged a place a mention.
    expect(byId('7398')).not.toHaveProperty('companyLocation');
    expect(byId('7319').companyLocation).toEqual([]);
    // A 401(k) and no stated place.
    expect(byId('7398').openings?.[0].scope).toEqual({
      kind: 'hinted',
      places: [{ kind: 'country', code: 'US' }],
    });
  });

  it('holds the remote scope line labels', () => {
    const scopeOf = (id: string) =>
      cases.find((c) => c.id === id)?.expected.openings?.map((o) => o.scope);
    const countries = (...codes: string[]) =>
      codes.map((code) => ({ kind: 'country', code }));
    // "C2C or W2"
    expect(scopeOf('01a27f7b-7e82-76d2-919e-6b5a7468efce')).toEqual([
      { kind: 'hinted', places: countries('US') },
    ]);
    // "Remote, preferably US-based"
    expect(scopeOf('01a27f7d-d4a3-75da-9366-9994c4ce9112')).toEqual([
      { kind: 'hinted', places: countries('US') },
    ]);
    // "Based in: Norway, UK, Ireland, US, or Canada"
    expect(scopeOf('01a27f65-7062-771e-ae16-59cf0f715a16')).toEqual([
      { kind: 'stated', places: countries('NO', 'GB', 'IE', 'US', 'CA') },
    ]);
    // No arrangement is stated, so the countries are in `places` too.
    expect(
      cases.find((c) => c.id === '01a27f65-7062-771e-ae16-59cf0f715a16')
        ?.expected.openings?.[0].places,
    ).toEqual(countries('NO', 'GB', 'IE', 'US', 'CA'));
    // "Full Stack Engineer (Remote Ireland)"
    expect(scopeOf('01a1e5bc-31dc-75e2-8b6f-59bfffeb807c')).toEqual([
      { kind: 'stated', places: countries('IE') },
    ]);
  });

  it('holds the one place rule labels', () => {
    const scopeOf = (id: string) =>
      cases.find((c) => c.id === id)?.expected.openings?.map((o) => o.scope);
    expect(scopeOf('1197')).toEqual([
      {
        kind: 'stated',
        places: [{ kind: 'city', name: 'Cologne', countryCode: 'DE' }],
      },
    ]);
    expect(scopeOf('1537')?.[1]).toEqual({
      kind: 'stated',
      places: [{ kind: 'city', name: 'Toronto', countryCode: 'CA' }],
    });
    expect(scopeOf('10807')).toEqual([
      {
        kind: 'stated',
        places: [{ kind: 'city', name: 'New York', countryCode: 'US' }],
      },
    ]);
    expect(scopeOf('01a1e963-0761-76d9-b008-71711697731b')?.[0].kind).toBe(
      'unstated',
    );
    const checked = cases.filter((c) => c.locationCheck);
    expect(checked.map((c) => c.id)).toEqual(
      expect.arrayContaining([
        '01a284bc-e04a-74be-9c7c-79f1cba6e892',
        '01a27930-4d44-7787-83b1-5feefa53fe90',
        '10807',
        'parity-1',
        'parity-5',
      ]),
    );
    // 16 table rows (14 new files, plus 10807 and 01a27f7d-… marked) + 5 parity
    expect(checked.length).toBe(21);
  });

  it('labels the role kind of every case the role-kind check names', () => {
    const kinds = SEED.roleKinds.map((t) => t.code);
    const checked = cases.filter((c) => c.roleKindCheck);
    // 9 role-kind slots of the one place follow-ups spec, section 4; the owner
    // accepts other answers on the AI-training and support cases (2026-12-20);
    // 13 from the owner's ML vs AI label sheet (2026-12-20)
    expect(checked.length).toBe(20);
    for (const c of checked) expect(kinds, c.id).toContain(c.expected.roleKind);
  });

  it('every case input has only title and description', () => {
    for (const c of cases)
      expect(Object.keys(c.input).sort()).toEqual(['description', 'title']);
  });

  it('keeps only the LinkedIn text', () => {
    for (const c of cases) {
      expect(c.input.description).not.toContain('## Company page');
      expect(c.input.description).not.toContain('## LinkedIn post');
    }
  });

  it('has no private or third-party data', () => {
    for (const bad of ['Morocco', 'Souhail']) expect(text).not.toContain(bad);
    // career-hub's `criteria` field; the word itself appears in public postings
    expect(text).not.toContain('"criteria"');
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+(\.[\w-]+)+/);
    for (const key of ['roleMatch', 'contactPerson', 'contactEmail', 'covers'])
      expect(text).not.toContain(`"${key}"`);
    expect(text).not.toContain('"greenhouse"');
    // career-hub's `expected` held the owner's verdict; ours holds facts only
    for (const c of cases)
      expect(Object.keys(c.expected)).not.toContain('verdict');
    expect(text).not.toContain('checkIds');
  });

  it('labels every case with arrangement, contract type and engineering role', () => {
    const codes = (list: 'arrangements' | 'contractTypes') =>
      SEED[list].map((t) => t.code);
    for (const c of cases) {
      expect(codes('arrangements'), c.id).toContain(
        c.drafted.arrangement?.value,
      );
      expect(codes('contractTypes'), c.id).toContain(
        c.drafted.contractType?.value,
      );
      expect(typeof c.drafted.isSoftwareEngineeringRole?.value, c.id).toBe(
        'boolean',
      );
      expect(c.drafted, c.id).not.toHaveProperty('engagement');
    }
  });

  it('carries no reviewed drafted values until a human reviews them', () => {
    for (const c of cases)
      for (const d of Object.values(c.drafted))
        expect(typeof d.reviewed).toBe('boolean');
  });
});

/** Case 10317's expected stack before the conversion (career-hub's anyOf groups). */
const V1_10317 = {
  id: '10317',
  input: { title: 't', description: 'd' },
  expected: {
    roleKind: 'fullstack_engineer',
    yearsRequired: null,
    mainStack: [
      {
        anyOf: [
          { text: 'Python', code: 'python' },
          { text: 'Node.js', code: 'nodejs' },
        ],
      },
      {
        anyOf: [
          { text: 'React.js', code: 'react' },
          { text: 'Vue.js', code: 'vue' },
          { text: 'Next.js', code: 'nextjs' },
        ],
      },
    ],
    junkFlags: [],
  },
  drafted: {},
};

describe('convertGoldenCase', () => {
  it('turns case 10317 into 5 requirements in 2 groups', () => {
    const c = convertGoldenCase(structuredClone(V1_10317));
    const requirements = c.expected.requirements ?? [];
    expect(requirements).toHaveLength(5);
    expect(c.expected.groups).toEqual([
      { id: 'g1', min: 1 },
      { id: 'g2', min: 1 },
    ]);
    expect(requirements[0]).toEqual({
      text: 'Python',
      code: 'python',
      kind: 'main',
      domain: null,
      years: null,
      group: 'g1',
    });
    expect(requirements.map((r) => r.group)).toEqual([
      'g1',
      'g1',
      'g2',
      'g2',
      'g2',
    ]);
    expect(c.expected).not.toHaveProperty('mainStack');
    expect(c.drafted.requirements).toEqual({ value: null, reviewed: false });
  });

  it('makes a one-option group a standalone requirement, and years a range', () => {
    const c = convertGoldenCase({
      ...structuredClone(V1_10317),
      expected: {
        yearsRequired: 3,
        mainStack: [{ anyOf: [{ text: 'Go', code: 'go' }] }],
        mustHaves: [{ anyOf: [{ text: 'SQL', code: 'sql' }] }],
        niceToHaves: [
          {
            anyOf: [
              { text: 'AWS', code: 'aws' },
              { text: 'GCP', code: 'gcp' },
            ],
          },
        ],
      },
    });
    expect(c.expected.yearsRequired).toEqual({ min: 3, max: null });
    expect(
      c.expected.requirements?.map((r) => [r.code, r.kind, r.group]),
    ).toEqual([
      ['go', 'main', null],
      ['sql', 'must', null],
      ['aws', 'nice', 'g1'],
      ['gcp', 'nice', 'g1'],
    ]);
    expect(c.expected.groups).toEqual([{ id: 'g1', min: 1 }]);
  });

  it('changes nothing in an already-converted case', () => {
    const once = convertGoldenCase(structuredClone(V1_10317));
    expect(convertGoldenCase(structuredClone(once))).toEqual(once);
    for (const c of cases)
      expect(convertGoldenCase(structuredClone(c))).toEqual(c);
  });

  it('holds all 141 cases in the converted shape', () => {
    expect(cases).toHaveLength(141);
    for (const c of cases) {
      expect(c.expected).not.toHaveProperty('mainStack');
      // The one place rule's location cases label only openings; nothing scores their stack.
      if (c.locationCheck && c.expected.requirements === undefined) continue;
      // The role-kind cases label only the role kind.
      const keys = Object.keys(c.expected);
      if (keys.length === 1 && keys[0] === 'roleKind') continue;
      expect(Array.isArray(c.expected.requirements)).toBe(true);
      const years = c.expected.yearsRequired;
      expect(years === null || typeof years === 'object').toBe(true);
    }
  });
});
