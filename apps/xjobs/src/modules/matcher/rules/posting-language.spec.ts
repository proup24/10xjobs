import { detectPostingLanguages } from '../../facts/rules/posting-language';
import { VIETNAMESE_POST } from '../../facts/rules/posting-language.fixtures.testing';
import { exampleProfile, factsDoc } from './fixtures.testing';
import { checkPostingLanguage } from './posting-language';
import type { MatchProfile } from './types';

const profile: MatchProfile = {
  ...exampleProfile(),
  languages: [
    { lang: 'en', level: 'fluent' },
    { lang: 'fr', level: 'working' },
  ],
};

const doc = (codes: string[], confident = true, closeCalls: string[][] = []) =>
  factsDoc((d) => {
    d.postingLanguages = { codes, confident, closeCalls };
  });

describe('checkPostingLanguage', () => {
  it('Spanish posting rejects a profile without Spanish', () => {
    const c = checkPostingLanguage(doc(['es']), profile);
    expect(c).toMatchObject({
      rule: 'postingLanguage',
      outcome: 'fail',
      unsure: false,
      unsureField: null,
    });
    expect(c.reason).toBe("posting is written in es, which you don't speak");
  });

  it('a short Vietnamese post is rejected for an en and fr profile', () => {
    const c = checkPostingLanguage(
      factsDoc((d) => {
        d.postingLanguages = detectPostingLanguages(VIETNAMESE_POST);
      }),
      profile,
    );
    expect(c.outcome).toBe('fail');
    expect(c.reason).toBe("posting is written in vi, which you don't speak");
  });

  it('bilingual passes with English', () => {
    expect(
      checkPostingLanguage(doc(['de', 'en']), {
        ...profile,
        languages: [{ lang: 'en', level: 'working' }],
      }),
    ).toMatchObject({ outcome: 'pass', unsure: false });
  });

  it('passes at any level', () => {
    expect(checkPostingLanguage(doc(['fr']), profile).outcome).toBe('pass');
  });

  it('a Norwegian (no) profile passes a Bokmål (nb) posting', () => {
    const norwegian = (lang: string): MatchProfile => ({
      ...profile,
      languages: [{ lang, level: 'native' }],
    });
    expect(checkPostingLanguage(doc(['nb']), norwegian('no')).outcome).toBe(
      'pass',
    );
    expect(checkPostingLanguage(doc(['no']), norwegian('nn')).outcome).toBe(
      'pass',
    );
  });

  it('Croatian does not match a sure Serbian posting', () => {
    expect(
      checkPostingLanguage(doc(['sr']), {
        ...profile,
        languages: [{ lang: 'hr', level: 'fluent' }],
      }).outcome,
    ).toBe('fail');
  });

  it('Catalan does not match Spanish', () => {
    expect(
      checkPostingLanguage(doc(['ca']), {
        ...profile,
        languages: [{ lang: 'es', level: 'fluent' }],
      }).outcome,
    ).toBe('fail');
  });

  const only = (lang: string): MatchProfile => ({
    ...profile,
    languages: [{ lang, level: 'native' }],
  });

  it('a close call is unknown for a speaker of one member', () => {
    const c = checkPostingLanguage(doc([], true, [['da', 'nb']]), only('da'));
    expect(c).toMatchObject({
      outcome: 'unknown',
      unsure: false,
      unsureField: null,
    });
    expect(c.reason).toBe("posting is in one of da, nb; can't tell which");
  });

  it('a never-sure group is unknown for a speaker of one member', () => {
    expect(
      checkPostingLanguage(doc([], true, [['id', 'ms']]), only('ms')).outcome,
    ).toBe('unknown');
  });

  it('a close call fails a speaker of none', () => {
    const c = checkPostingLanguage(doc([], true, [['da', 'nb']]), profile);
    expect(c.outcome).toBe('fail');
    expect(c.reason).toBe(
      "posting is written in one of da/nb, which you don't speak",
    );
  });

  it('an exact code beats a close call', () => {
    expect(
      checkPostingLanguage(doc(['en'], true, [['da', 'nb']]), profile).outcome,
    ).toBe('pass');
  });

  it('a Norwegian (no) profile is unknown on a {da, nb} close call', () => {
    expect(
      checkPostingLanguage(doc([], true, [['da', 'nb']]), only('no')).outcome,
    ).toBe('unknown');
  });

  it('a sure code the profile lacks beside a close call it speaks is unknown', () => {
    expect(
      checkPostingLanguage(doc(['es'], true, [['da', 'nb']]), only('da'))
        .outcome,
    ).toBe('unknown');
  });

  it('a sure code and a close call, neither spoken, fail naming both', () => {
    const c = checkPostingLanguage(doc(['es'], true, [['da', 'nb']]), profile);
    expect(c.outcome).toBe('fail');
    expect(c.reason).toBe(
      "posting is written in es, one of da/nb, which you don't speak",
    );
  });

  it('not confident with a close call is unknown', () => {
    const c = checkPostingLanguage(doc([], false, [['da', 'nb']]), only('da'));
    expect(c.outcome).toBe('unknown');
    expect(c.reason).toBe('posting language not detected with confidence');
  });

  it('not confident is unknown', () => {
    expect(checkPostingLanguage(doc(['es'], false), profile)).toMatchObject({
      outcome: 'unknown',
      unsure: false,
      unsureField: null,
    });
    expect(checkPostingLanguage(doc([], false), profile).outcome).toBe(
      'unknown',
    );
  });
});

describe('accepting other languages', () => {
  const accepting = { ...profile, acceptsOtherPostingLanguages: true };
  const accepted = { acceptsOtherLanguages: true };

  it('on, a Spanish post passes and names es', () => {
    const c = checkPostingLanguage(doc(['es']), accepting);
    expect(c).toMatchObject({
      outcome: 'pass',
      unsure: false,
      unsureField: null,
      detail: accepted,
    });
    expect(c.reason).toBe(
      'you accept posts written in other languages (written in es)',
    );
  });

  it('on, a close call passes', () => {
    const c = checkPostingLanguage(doc([], true, [['da', 'nb']]), accepting);
    expect(c).toMatchObject({ outcome: 'pass', detail: accepted });
    expect(c.reason).toBe(
      'you accept posts written in other languages (written in one of da/nb)',
    );
  });

  it('on, a close call with a spoken member passes too', () => {
    const c = checkPostingLanguage(doc([], true, [['da', 'nb']]), {
      ...accepting,
      languages: [{ lang: 'nb', level: 'fluent' }],
    });
    expect(c).toMatchObject({ outcome: 'pass', detail: accepted });
  });

  it('on, not confident passes', () => {
    for (const d of [doc(['es'], false), doc([])]) {
      const c = checkPostingLanguage(d, accepting);
      expect(c).toMatchObject({ outcome: 'pass', detail: accepted });
      expect(c.reason).toBe(
        'you accept posts written in other languages (language not detected with confidence)',
      );
    }
  });

  it("on, a spoken language keeps today's reason", () => {
    const c = checkPostingLanguage(doc(['fr']), accepting);
    expect(c.outcome).toBe('pass');
    expect(c.reason).toBe('posting is written in fr, which you speak');
    expect(c.detail).toBeUndefined();
  });
});
