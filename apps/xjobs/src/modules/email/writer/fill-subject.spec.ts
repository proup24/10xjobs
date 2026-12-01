import { fillSubject, noticeText } from './fill-subject';

const v = {
  name: 'Ada Lovelace',
  position: 'Backend Engineer',
  years: 7,
  notice: '30 days',
  role: 'Platform Engineer',
  company: 'Acme' as string | null,
};

describe('fillSubject', () => {
  it('fills name and years', () => {
    expect(fillSubject('Dev - {name} - {years} years', v)).toBe(
      'Dev - Ada Lovelace - 7 years',
    );
  });

  it('null on a blank company', () => {
    expect(
      fillSubject('{role} at {company}', { ...v, company: null }),
    ).toBeNull();
    expect(fillSubject('{role}', { ...v, company: null })).toBe(
      'Platform Engineer',
    );
  });

  it('refuses brackets left', () => {
    expect(fillSubject('Dev - [Your name] - {name}', v)).toBeNull();
    expect(fillSubject('Dev - {?salary}', v)).toBeNull();
    expect(fillSubject('Dev - ___ - {name}', v)).toBeNull();
  });

  it('refuses a long result', () => {
    expect(fillSubject('x'.repeat(190) + '{name}', v)).toBeNull();
  });

  it('writes notice by language', () => {
    expect(noticeText(30, 'en')).toBe('30 days');
    expect(noticeText(30, 'fr')).toBe('30 jours');
    expect(noticeText(30, 'de')).toBe('30 days');
  });
});
