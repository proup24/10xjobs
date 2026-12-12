import type { HiringScope } from 'src/modules/facts/schema/facts';
import { BENGALURU, OWNER_ALSO_OK, tierIdx } from './fixtures.testing';
import { remoteTier } from './tier';

const region = (code: string) => ({ kind: 'region' as const, code });
const country = (code: string) => ({ kind: 'country' as const, code });

const scope = (
  kind: HiringScope['kind'],
  places: HiringScope['places'] = [],
  quote = '',
): HiringScope => ({ kind, places, quote });

const tier = (s: HiringScope, workPlaces = ['MA'], alsoOk = OWNER_ALSO_OK) =>
  remoteTier(s, workPlaces, alsoOk, tierIdx);

describe('remoteTier', () => {
  it('stated US is tier 3 through an OK-too place', () => {
    expect(tier(scope('stated', [country('US')], 'Remote (US)'))).toEqual({
      outcome: 'pass',
      tier: 3,
      label: 'US only, the form may ask for work authorization',
    });
  });
  it('stated Bengaluru is tier 4', () => {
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
      'hires only in IN (Bengaluru); not where you live or can work, and not in your OK-too places',
    );
  });
  it('unstated is tier 2', () => {
    expect(tier(scope('unstated'))).toEqual({
      outcome: 'pass',
      tier: 2,
      label: 'region not stated',
    });
  });
  it('stated EMEA is tier 1: it includes where the user lives', () => {
    expect(tier(scope('stated', [region('EMEA')]))).toEqual({
      outcome: 'pass',
      tier: 1,
      label: 'hires in EMEA, which includes where you live or can work (MA)',
    });
  });
  it('stated EUROPE is tier 3', () => {
    expect(tier(scope('stated', [region('EUROPE')]))).toMatchObject({
      outcome: 'pass',
      tier: 3,
      label: 'EUROPE only, the form may ask for work authorization',
    });
  });
  it('anywhere is tier 1', () => {
    expect(tier(scope('anywhere'))).toEqual({
      outcome: 'pass',
      tier: 1,
      label: 'open anywhere',
    });
  });
  it('hinted US is tier 3 and says what hinted it', () => {
    expect(tier(scope('hinted', [country('US')], '401(k) match'))).toEqual({
      outcome: 'pass',
      tier: 3,
      label:
        'probably US only (401(k) match), the form may ask for work authorization',
    });
  });
  it('hinted IN is tier 4', () => {
    const r = tier(scope('hinted', [country('IN')], '12-18 LPA'));
    expect(r).toMatchObject({ outcome: 'fail', tier: 4 });
    expect(r.label).toBe(
      'probably hires only in IN (12-18 LPA); not where you live or can work, and not in your OK-too places',
    );
  });
  it('stated US with no OK-too place is tier 4', () => {
    expect(tier(scope('stated', [country('US')]), ['MA'], [])).toMatchObject({
      outcome: 'fail',
      tier: 4,
    });
  });
  it('an unknown region is unknown, tier 2', () => {
    expect(tier(scope('stated', [region('XX')]))).toEqual({
      outcome: 'unknown',
      tier: 2,
      label: 'region not recognised: XX',
    });
  });
  it('a city with no country is unknown, tier 2', () => {
    expect(
      tier(
        scope('stated', [
          { kind: 'city', name: 'Nowhere', countryCode: null, cityId: null },
        ]),
      ),
    ).toMatchObject({ outcome: 'unknown', tier: 2 });
  });
  it('a work place that is a region: a country inside it is tier 1 (Review Focus 1)', () => {
    expect(tier(scope('stated', [country('DE')]), ['EU'])).toEqual({
      outcome: 'pass',
      tier: 1,
      label: 'hires in DE, which is inside where you live or can work (EU)',
    });
  });
  it('a work place beats an OK-too place', () => {
    expect(tier(scope('stated', [country('US'), country('MA')]))).toMatchObject(
      { outcome: 'pass', tier: 1 },
    );
  });
  it('a known place wins over an unknown one', () => {
    expect(tier(scope('stated', [region('XX'), country('US')]))).toMatchObject({
      outcome: 'pass',
      tier: 3,
    });
    expect(tier(scope('stated', [region('XX'), country('IN')]))).toMatchObject({
      outcome: 'unknown',
      tier: 2,
    });
  });
  it('an unknown work place code shares nothing', () => {
    expect(tier(scope('stated', [country('IN')]), ['ZZ'])).toMatchObject({
      outcome: 'fail',
      tier: 4,
    });
  });
});
