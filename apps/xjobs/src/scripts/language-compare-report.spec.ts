import {
  CLEAN,
  EWEBWORLD,
} from 'src/modules/facts/rules/posting-language.fixtures.testing';
import {
  compareLanguages,
  type CompareRow,
  languageLabel,
  parseLanguageCompareArgs,
} from './language-compare-report';

const FR_EN = { codes: ['fr', 'en'], closeCalls: [], confident: true };

describe('languageLabel', () => {
  it('names codes, not-confident, none and close calls', () => {
    expect(languageLabel(FR_EN)).toBe('fr+en');
    expect(languageLabel({ codes: [], closeCalls: [], confident: false })).toBe(
      'not confident',
    );
    expect(languageLabel({ codes: [], closeCalls: [], confident: true })).toBe(
      'none',
    );
    expect(
      languageLabel({
        codes: ['nb'],
        closeCalls: [['da', 'nb']],
        confident: true,
      }),
    ).toBe('nb (da/nb)');
  });
});

describe('compareLanguages', () => {
  it('groups changed rows by kind and change, and counts unchanged ones', () => {
    const r = compareLanguages([
      { jobId: 'a', kind: 'post_role', text: EWEBWORLD, stored: FR_EN },
      {
        jobId: 'b',
        kind: 'job',
        text: CLEAN.en,
        stored: { codes: ['en'], closeCalls: [], confident: true },
      },
    ]);
    expect(r).toMatchObject({ compared: 2, unchanged: 1 });
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]).toMatchObject({
      key: 'post_role: fr+en → not confident',
      count: 1,
    });
    expect(r.groups[0].samples[0]).toMatchObject({
      jobId: 'a',
      detected: { codes: [], closeCalls: [], confident: false },
    });
  });

  it('caps the samples per group and orders groups by count', () => {
    const row = (i: number, kind: CompareRow['kind']): CompareRow => ({
      jobId: `${kind}-${i}`,
      kind,
      text: EWEBWORLD,
      stored: FR_EN,
    });
    const rows = [
      ...Array.from({ length: 3 }, (_, i) => row(i, 'job')),
      ...Array.from({ length: 25 }, (_, i) => row(i, 'post_role')),
    ];
    const r = compareLanguages(rows, 20);
    expect(r.groups.map((g) => [g.key, g.count, g.samples.length])).toEqual([
      ['post_role: fr+en → not confident', 25, 20],
      ['job: fr+en → not confident', 3, 3],
    ]);
  });
});

describe('parseLanguageCompareArgs', () => {
  it('defaults to 14 days under tmp/language-compare', () => {
    expect(parseLanguageCompareArgs([])).toEqual({
      days: 14,
      out: 'tmp/language-compare',
    });
    expect(
      parseLanguageCompareArgs(['--', '--days', '7', '--out', 'x']),
    ).toEqual({ days: 7, out: 'x' });
  });

  it('refuses bad arguments', () => {
    expect(() => parseLanguageCompareArgs(['--days', '0'])).toThrow();
    expect(() => parseLanguageCompareArgs(['--out'])).toThrow();
    expect(() => parseLanguageCompareArgs(['--bogus'])).toThrow();
  });
});
