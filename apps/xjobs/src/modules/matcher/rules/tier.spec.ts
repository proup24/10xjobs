import type { HiringScope } from 'src/modules/facts/schema/facts';
import { BENGALURU, tierIdx } from './fixtures.testing';
import { remoteTier } from './tier';

const region = (code: string) => ({ kind: 'region' as const, code });
const country = (code: string) => ({ kind: 'country' as const, code });

const scope = (
  kind: HiringScope['kind'],
  places: HiringScope['places'] = [],
  quote = '',
): HiringScope => ({ kind, places, quote });

const tier = (s: HiringScope, workPlaces = ['MA']) =>
  remoteTier(s, workPlaces, tierIdx);

describe('remoteTier', () => {
  it('stated US is tier 4 even with US in OK too', () =>
    expect(tier(scope('stated', [country('US')]))).toMatchObject({
      outcome: 'fail',
      tier: 4,
      label: 'hires only in United States; not where you live or can work',
    }));
  it('stated Norway, UK, Ireland, US or Canada is tier 4 (Sanity)', () =>
    expect(
      tier(scope('stated', ['NO', 'GB', 'IE', 'US', 'CA'].map(country))).label,
    ).toBe(
      'hires only in Norway, United Kingdom, Ireland, United States or Canada; not where you live or can work',
    ));
  it('stated Bengaluru is tier 4, named by its city', () => {
    const r = tier(
      scope('stated', [
        {
          kind: 'city',
          name: 'Bengaluru',
          countryCode: 'IN',
          cityId: BENGALURU,
        },
      ]),
    );
    expect(r).toMatchObject({ outcome: 'fail', tier: 4 });
    expect(r.label).toBe(
      'hires only in Bengaluru; not where you live or can work',
    );
  });
  it('a code with no label is shown as the code', () =>
    expect(tier(scope('stated', [country('BR')])).label).toBe(
      'hires only in BR; not where you live or can work',
    ));
  it('stated EMEA is tier 1', () =>
    expect(tier(scope('stated', [region('EMEA')]))).toEqual({
      outcome: 'pass',
      tier: 1,
      label: 'hires in EMEA, which includes where you live or can work (MA)',
    }));
  it('unstated is tier 2, Region not stated', () =>
    expect(tier(scope('unstated', []))).toEqual({
      outcome: 'pass',
      tier: 2,
      label: 'Region not stated',
    }));
  it('anywhere is tier 1', () =>
    expect(tier(scope('anywhere', []))).toEqual({
      outcome: 'pass',
      tier: 1,
      label: 'open anywhere',
    }));
  it('hinted US is tier 3, Likely United States', () =>
    expect(tier(scope('hinted', [country('US')], '401(k)'))).toEqual({
      outcome: 'pass',
      tier: 3,
      label: 'Likely United States',
    }));
  it('hinted IN is tier 3, never a failure', () =>
    expect(tier(scope('hinted', [country('IN')], '12-18 LPA'))).toEqual({
      outcome: 'pass',
      tier: 3,
      label: 'Likely India',
    }));
  it('hinted inside a work place is tier 1', () =>
    expect(tier(scope('hinted', [region('EMEA')], 'x'))).toMatchObject({
      tier: 1,
    }));
  it('an unknown region alone is unknown, tier 2, Region unclear', () =>
    expect(tier(scope('stated', [region('NOWHERE')]))).toEqual({
      outcome: 'unknown',
      tier: 2,
      label: 'Region unclear',
    }));
  it('a known stated place outside beats nothing: unknown + outside stays unknown', () =>
    expect(
      tier(scope('stated', [region('NOWHERE'), country('US')])).outcome,
    ).toBe('unknown'));
  it('a city with no country is unknown, tier 2', () =>
    expect(
      tier(
        scope('stated', [
          { kind: 'city', name: 'Nowhere', countryCode: null, cityId: null },
        ]),
      ),
    ).toMatchObject({ outcome: 'unknown', tier: 2 }));
  it('a work place that is a region: a country inside it is tier 1', () =>
    expect(tier(scope('stated', [country('DE')]), ['EU'])).toEqual({
      outcome: 'pass',
      tier: 1,
      label: 'hires in DE, which is inside where you live or can work (EU)',
    }));
  it('a work place beats an outside place', () =>
    expect(tier(scope('stated', [country('US'), country('MA')]))).toMatchObject(
      { outcome: 'pass', tier: 1 },
    ));
  it('an unknown work place code shares nothing', () =>
    expect(tier(scope('stated', [country('IN')]), ['ZZ'])).toMatchObject({
      outcome: 'fail',
      tier: 4,
    }));
});
