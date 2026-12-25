import { JUNK_REASONS, NOT_HIRING_REASONS } from '@xjobs/database/enums';
import { postDetailSchema } from '../../../ingest/normalize/record';
import sample from '../../../ingest/normalize/posts/sample/sample.json';
import { loadPostGolden } from './golden-posts';

const cases = loadPostGolden();
/** The first import's cases; cases added later (`--add`) follow them. */
const sampleCases = cases.slice(0, sample.length);

describe('the post golden set', () => {
  it('starts with the 150 sample posts, in sample order', () => {
    expect(sample).toHaveLength(150);
    expect(sampleCases.map((c) => c.rawItemId)).toEqual(
      sample.map((s) => s.rawItemId),
    );
  });

  it('labels every role opening in the v5 shape', () => {
    const text = JSON.stringify(cases);
    expect(text).not.toContain('placeStrictness');
    for (const c of cases)
      for (const r of c.roles)
        for (const o of r.facts.openings ?? []) {
          const placed = o.scope.kind === 'stated' || o.scope.kind === 'hinted';
          expect(o.scope.places.length > 0, r.title).toBe(placed);
        }
  });

  it('holds each raw item once', () => {
    const ids = cases.map((c) => c.rawItemId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('rules the owner examples #11, #13 and #32 junk, reviewed', () => {
    for (const [i, reason] of [
      [11, 'no_clear_employer'],
      [13, 'messaging_group'],
      [32, 'many_roles_across_companies'],
    ] as const)
      expect(cases[i].verdict).toMatchObject({
        value: 'junk',
        reason,
        reviewed: true,
      });
  });

  it('never calls an owner-noted not-hiring post hiring', () => {
    for (const i of [16, 63, 81, 86, 106]) {
      expect(cases[i].verdict.value).not.toBe('hiring');
      expect(cases[i].verdict.reviewed).toBe(true);
    }
  });

  it('keeps every other sample verdict, or narrows a sample hiring to junk, with a reason that belongs to it', () => {
    sampleCases.forEach((c, i) => {
      if (c.verdict.reviewed) return;
      // The pre-label applies the owner's junk signs, which slice 02's sample had no label for.
      expect(c.verdict.value).toBeOneOf(
        sample[i].label === 'hiring' ? ['hiring', 'junk'] : ['not_hiring'],
      );
      if (c.verdict.value === 'hiring') expect(c.verdict.reason).toBe('hiring');
      else
        expect(
          c.verdict.value === 'junk' ? JUNK_REASONS : NOT_HIRING_REASONS,
        ).toContain(c.verdict.reason);
    });
  });

  it('parses every case source with postDetailSchema', () => {
    for (const c of cases) {
      expect(c.sources.length).toBeGreaterThan(0);
      for (const s of c.sources)
        expect(() => postDetailSchema.parse(s)).not.toThrow();
    }
  });

  it('has every label reviewed', () => {
    cases.forEach((c, i) => {
      expect(c.verdict.reviewed, `case ${i}`).toBe(true);
      for (const r of c.roles) expect(r.reviewed, `case ${i}`).toBe(true);
    });
  });

  it('labels no place hint', () => {
    for (const c of cases)
      for (const r of c.roles) expect(r).not.toHaveProperty('placeHint');
  });

  it('stores no case email that starts with a mark', () => {
    for (const c of cases)
      for (const s of c.sources)
        for (const e of s.links.emails) expect(e).toMatch(/^[a-z0-9_]/i);
  });

  it('holds the owner rulings of 12-09 on cases 150-165', () => {
    for (let i = 150; i <= 165; i++) {
      expect(cases[i].verdict.reviewedBy).toBe('owner');
      for (const r of cases[i].roles) expect(r.reviewedBy).toBe('owner');
      expect(cases[i].note).not.toContain('unreviewed');
    }
    expect(cases[151].roles[0].facts.openings).toEqual([
      {
        arrangements: ['remote'],
        places: [],
        scope: { kind: 'unstated', places: [] },
      },
    ]);
    expect(cases[151].roles[0].contactEmail).toBe('nagurbi@timecodeglobal.com');
    expect(
      cases[153].roles.find((r) => r.title.startsWith('Senior AI & MLOps'))
        ?.facts.roleKind,
    ).toBe('ai_engineer');
    for (const r of cases[155].roles) expect(r).not.toHaveProperty('employer');
    expect(cases[158].verdict).toMatchObject({
      value: 'junk',
      reason: 'funnel',
    });
    expect(cases[158].roles).toEqual([]);
    // Time zones stay -8..-5 on both openings; the one place rule (12-19) restates the remote scope.
    const openings164 = cases[164].roles[0].facts.openings ?? [];
    expect(openings164).toHaveLength(2);
    for (const o of openings164)
      expect(o.timezones).toEqual([{ fromUtc: -8, toUtc: -5 }]);
  });

  it('holds the one place rule labels', () => {
    const [remote] = cases[164].roles[0].facts.openings!.filter((o) =>
      o.arrangements.includes('remote'),
    );
    expect(remote.scope).toEqual({
      kind: 'stated',
      places: [{ kind: 'city', name: 'Bengaluru', countryCode: 'IN' }],
    });
    expect(cases[164].note).not.toContain('borrows');
    const checked = cases.flatMap((c) =>
      c.roles.filter((r) => r.locationCheck),
    );
    expect(checked.length).toBe(13); // 11 table rows minus #168 and #172 (junk) + 5 parity, minus #177 (borderline, owner 12-20)
    expect(checked.every((r) => r.reviewed === true)).toBe(true);
    expect(checked.filter((r) => r.locationCheck!.requireSure)).toHaveLength(1); // Kochi (its parity twin #177 is borderline)
  });

  it('labels the role kind of every role the role-kind check names', () => {
    const checked = cases.flatMap((c) =>
      c.roles.filter((r) => r.roleKindCheck),
    );
    expect(checked.length).toBe(22); // owner list of 2026-12-20, minus #172 (junk), #64 and #117, plus 7 from the ML vs AI label sheet (owner accepts either kind on #64, #117 and #187)
    for (const r of checked) {
      expect(r.facts.roleKind, r.title).toEqual(expect.any(String));
      expect(r.reviewed, r.title).toBe(true);
    }
  });

  it('marks exactly the ten owner-approved borderline posts', () => {
    // Adding one is a deliberate change: edit this list with the owner's say-so.
    const marked = cases.flatMap((c, i) => (c.borderline ? [i] : []));
    expect(marked).toEqual([42, 80, 98, 101, 113, 128, 173, 177, 178, 181]);
    for (const i of marked) {
      expect(cases[i].note, `case ${i}`).toContain(
        'borderline (owner 2026-12-20)',
      );
      expect(cases[i].borderline).toBe(true);
    }
  });

  it('keeps the role-kind check on borderline post 42', () => {
    expect(cases[42].roles.every((r) => r.roleKindCheck)).toBe(true);
  });

  it('takes borderline post 177 out of the location check', () => {
    expect(cases[177].roles.some((r) => r.locationCheck)).toBe(false);
  });
});
