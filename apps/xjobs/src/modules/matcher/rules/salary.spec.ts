import { describe, expect, it } from 'vitest';
import type { JobFactsDocument } from 'src/modules/facts/schema/facts';
import { exampleProfile, factsDoc } from './fixtures.testing';
import { checkCurrency, checkSalary } from './salary';
import type { MatchProfile } from './types';

const rates = new Map([
  ['USD', 1],
  ['EUR', 0.9],
]);

const profile = (p: Partial<MatchProfile> = {}): MatchProfile => ({
  ...exampleProfile(),
  salaryMin: 100000,
  salaryCurrency: 'USD',
  salaryPeriod: 'year',
  ...p,
});

type Salary = NonNullable<JobFactsDocument['salary']['value']>;
const doc = (
  salary: Partial<Salary> | null,
  confidence: 'sure' | 'unsure' = 'sure',
) =>
  factsDoc((d) => {
    d.salary = {
      value: salary && {
        min: null,
        max: null,
        currency: 'USD',
        period: 'year',
        ...salary,
      },
      confidence,
      source: 'description',
      quote: '',
    };
  });

describe('checkSalary', () => {
  it('pass at or above the minimum', () => {
    const c = checkSalary(doc({ max: 100000 }), profile(), rates);
    expect(c).toMatchObject({ rule: 'salary', outcome: 'pass', unsure: false });
  });

  it('fail more than 10% below', () => {
    const c = checkSalary(doc({ max: 89000 }), profile(), rates);
    expect(c).toMatchObject({ outcome: 'fail', unsure: false });
  });

  it('unknown within the margin', () => {
    const c = checkSalary(doc({ max: 95000 }), profile(), rates);
    expect(c.outcome).toBe('unknown');
  });

  it('uses the midpoint of a stated range, else min', () => {
    expect(
      checkSalary(doc({ min: 80000, max: 140000 }), profile(), rates).outcome,
    ).toBe('pass');
    expect(checkSalary(doc({ min: 50000 }), profile(), rates).outcome).toBe(
      'fail',
    );
  });

  it('converts periods and currencies', () => {
    expect(
      checkSalary(doc({ max: 60, period: 'hour' }), profile(), rates).outcome,
    ).toBe('pass');
    expect(
      checkSalary(doc({ max: 90000, currency: 'EUR' }), profile(), rates)
        .outcome,
    ).toBe('pass');
  });

  it('unknown with no salary', () => {
    expect(checkSalary(doc(null), profile(), rates).outcome).toBe('unknown');
    expect(checkSalary(doc({}), profile(), rates).outcome).toBe('unknown');
  });

  it("unknown when it can't convert", () => {
    expect(
      checkSalary(doc({ max: 1, currency: 'XXX' }), profile(), rates).outcome,
    ).toBe('unknown');
    expect(
      checkSalary(doc({ max: 1, currency: null }), profile(), rates).outcome,
    ).toBe('unknown');
  });

  it('passes when the profile sets no minimum: nothing to check', () => {
    const p = profile({
      salaryMin: null,
      salaryCurrency: null,
      salaryPeriod: null,
    });
    for (const d of [doc({ max: 1 }), doc(null)])
      expect(checkSalary(d, p, rates)).toMatchObject({
        outcome: 'pass',
        unsure: false,
        reason: 'you set no salary range',
      });
    // Even on an unsure salary: the pass does not rest on it.
    expect(checkSalary(doc({ max: 1 }, 'unsure'), p, rates)).toMatchObject({
      outcome: 'pass',
      unsure: false,
    });
  });

  it('an unsure salary failure is unsure', () => {
    const c = checkSalary(doc({ max: 10 }, 'unsure'), profile(), rates);
    expect(c).toMatchObject({
      outcome: 'fail',
      unsure: true,
      unsureField: 'salary',
    });
  });
});

describe('checkSalary range', () => {
  const range = (p: Partial<MatchProfile> = {}) =>
    profile({ salaryMax: null, ...p });

  it('passes when no range is set', () => {
    const p = range({
      salaryMin: null,
      salaryCurrency: null,
      salaryPeriod: null,
    });
    expect(checkSalary(doc({ max: 1 }), p, rates)).toMatchObject({
      outcome: 'pass',
      reason: 'you set no salary range',
    });
  });

  it('uses the midpoint', () => {
    const c = checkSalary(doc({ min: 60000, max: 100000 }), range(), rates);
    expect(c.outcome).toBe('fail');
    expect(c.reason).toContain('more than 10% below your minimum');
    expect(c.detail).toMatchObject({ average: 80000, converted: 80000 });
  });

  it('uses a lone max or a lone min as the average', () => {
    expect(
      checkSalary(doc({ min: null, max: 95000 }), range(), rates).outcome,
    ).toBe('unknown');
    expect(
      checkSalary(doc({ min: 95000, max: null }), range(), rates).outcome,
    ).toBe('unknown');
  });

  it('max only: fails above 110%', () => {
    const p = range({ salaryMin: null, salaryMax: 150000 });
    const c = checkSalary(doc({ min: 170000, max: 190000 }), p, rates);
    expect(c.outcome).toBe('fail');
    expect(c.reason).toContain(
      'more than 10% above your maximum 150,000 USD per year',
    );
  });

  it('max only: unknown between 100% and 110%', () => {
    const p = range({ salaryMin: null, salaryMax: 150000 });
    expect(checkSalary(doc({ max: 160000 }), p, rates).outcome).toBe('unknown');
  });

  it('inside the range passes, edges included', () => {
    const p = range({ salaryMax: 150000 });
    for (const max of [100000, 120000, 150000])
      expect(checkSalary(doc({ max }), p, rates).outcome).toBe('pass');
  });

  it('shows the original pay when converting', () => {
    const p = range({ salaryCurrency: 'EUR' });
    const c = checkSalary(doc({ max: 50, period: 'hour' }), p, rates);
    expect(c.reason).toContain('(50 USD per hour on average)');
    expect(c.reason).toMatch(/^job pays about [\d,]+ EUR per year \(/);
    expect(c.detail).toMatchObject({ average: 50 });
    // 50/hour is about 104000 USD a year, 93600 EUR: within 10% below the minimum.
    expect(c.outcome).toBe('unknown');
  });

  it('does not show the original pay when nothing converts', () => {
    const c = checkSalary(doc({ max: 120000 }), range(), rates);
    expect(c.reason).not.toContain('on average)');
    expect(c.reason).toContain(
      'job pays about 120,000 USD per year on average',
    );
  });

  it('with no rates, same-currency pay still decides; other currencies are unknown', () => {
    const none = new Map<string, number>();
    const low = checkSalary(doc({ max: 50000, period: 'year' }), range(), none);
    expect(low.outcome).toBe('fail');
    expect(low.reason).toContain('more than 10% below your minimum 100,000');
    expect(
      checkSalary(doc({ max: 90000, currency: 'EUR' }), range(), none).outcome,
    ).toBe('unknown');
  });

  it('unsure salary fail rests on salary', () => {
    const c = checkSalary(doc({ max: 10 }, 'unsure'), range(), rates);
    expect(c).toMatchObject({
      outcome: 'fail',
      unsure: true,
      unsureField: 'salary',
    });
  });

  it('keeps the unknown cases with a maximum set', () => {
    const p = range({ salaryMax: 150000 });
    for (const d of [
      doc(null),
      doc({}),
      doc({ max: 0 }),
      doc({ max: 1, currency: null }),
      doc({ max: 1, currency: 'XXX' }),
    ])
      expect(checkSalary(d, p, rates).outcome).toBe('unknown');
  });
});

describe('checkSalary with no usable amount', () => {
  it('a best pay of zero or less is unknown, never a fail', () => {
    for (const max of [0, -5]) {
      const c = checkSalary(doc({ max }), profile(), rates);
      expect(c).toMatchObject({ outcome: 'unknown', unsure: false });
      expect(c.reason).toBe('the job states no usable amount');
    }
    expect(checkSalary(doc({ min: 0 }), profile(), rates).outcome).toBe(
      'unknown',
    );
  });
});

describe('checkCurrency', () => {
  const only = profile({
    acceptsAnyCurrency: false,
    acceptedCurrencies: ['USD'],
  });

  it('fail when the currency is not accepted', () => {
    expect(checkCurrency(doc({ currency: 'EUR' }), only)).toMatchObject({
      rule: 'currency',
      outcome: 'fail',
      unsure: false,
    });
    expect(
      checkCurrency(doc({ currency: 'EUR' }, 'unsure'), only),
    ).toMatchObject({ unsure: true, unsureField: 'salary' });
  });

  it('pass when accepted, or when any is accepted', () => {
    expect(checkCurrency(doc({ currency: 'USD' }), only).outcome).toBe('pass');
    expect(checkCurrency(doc({ currency: 'EUR' }), profile()).outcome).toBe(
      'pass',
    );
  });

  it('accepting any currency passes surely, even on an unsure salary', () => {
    expect(
      checkCurrency(doc({ currency: 'EUR' }, 'unsure'), profile()),
    ).toMatchObject({ outcome: 'pass', unsure: false, unsureField: null });
  });

  it('passes when no currency is stated: nothing to check', () => {
    for (const d of [doc({ currency: null }), doc(null)])
      expect(checkCurrency(d, only)).toMatchObject({
        outcome: 'pass',
        unsure: false,
        reason: 'job states no salary currency',
      });
  });

  it('no currency on an unsure salary still passes, but rests on it', () => {
    for (const d of [doc({ currency: null }, 'unsure'), doc(null, 'unsure')])
      expect(checkCurrency(d, only)).toMatchObject({
        outcome: 'pass',
        unsure: true,
        unsureField: 'salary',
        reason: 'job states no salary currency',
      });
  });
});
