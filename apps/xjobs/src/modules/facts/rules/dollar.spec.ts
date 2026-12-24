import type { FactOpening } from '../schema/facts';
import { hasBareDollar, namesPlaceOutsideUsOnly } from './dollar';

type Place = FactOpening['places'][number];

const opening = (
  places: Place[],
  scopePlaces: Place[] = [],
  listedPlaces: Place[] = [],
): FactOpening =>
  ({
    places,
    listedPlaces,
    scope: {
      kind: scopePlaces.length ? 'stated' : 'unstated',
      places: scopePlaces,
    },
  }) as unknown as FactOpening;

const city = (countryCode: string | null): Place => ({
  kind: 'city',
  name: 'X',
  countryCode,
  cityId: null,
});

describe('hasBareDollar', () => {
  it.each([
    '$120k–$150k',
    '$50/hr',
    '$100k all-inclusive',
    '$150k, top of range',
    '$105–$114/hr on W2, All-Inclusive',
    'Expected Salary (all locations): $134,700',
    '120k$',
    '80K$–100K$',
    // Suffix form "$US" is deliberately bare: it errs toward review.
    '$US 120k',
  ])('is true for %s', (q) => {
    expect(hasBareDollar(q)).toBe(true);
  });
  it.each([
    'US$120k',
    'C$120k',
    'CA$ 90,000',
    'A$100k',
    'AU$',
    'NZ$',
    'S$',
    'HK$',
    'MX$',
    '$120k CAD',
    '$120k cad',
    '120,000 USD ($)',
    '€70k',
    '',
  ])('is false for %j', (q) => {
    expect(hasBareDollar(q)).toBe(false);
  });
});

describe('namesPlaceOutsideUsOnly', () => {
  it('is true for a Canadian city', () => {
    expect(namesPlaceOutsideUsOnly([opening([city('CA')])])).toBe(true);
  });
  it('is false for the US country', () => {
    expect(
      namesPlaceOutsideUsOnly([opening([{ kind: 'country', code: 'US' }])]),
    ).toBe(false);
  });
  it('is false for a city with a lower-case us code', () => {
    expect(namesPlaceOutsideUsOnly([opening([city('us')])])).toBe(false);
  });
  it('is true for a region only', () => {
    expect(
      namesPlaceOutsideUsOnly([opening([{ kind: 'region', code: 'NA' }])]),
    ).toBe(true);
  });
  it('reads scope places too', () => {
    expect(
      namesPlaceOutsideUsOnly([opening([], [{ kind: 'country', code: 'US' }])]),
    ).toBe(false);
    expect(
      namesPlaceOutsideUsOnly([opening([], [{ kind: 'country', code: 'CA' }])]),
    ).toBe(true);
  });
  it('reads listedPlaces too', () => {
    expect(
      namesPlaceOutsideUsOnly([
        opening([], [], [{ kind: 'country', code: 'US' }]),
      ]),
    ).toBe(false);
    expect(
      namesPlaceOutsideUsOnly([
        opening([], [], [{ kind: 'country', code: 'CA' }]),
      ]),
    ).toBe(true);
  });
  it('is false with no places', () => {
    expect(namesPlaceOutsideUsOnly([])).toBe(false);
    expect(namesPlaceOutsideUsOnly([opening([])])).toBe(false);
  });
  it('is false when one opening is US and another CA', () => {
    expect(
      namesPlaceOutsideUsOnly([
        opening([{ kind: 'country', code: 'US' }]),
        opening([city('CA')]),
      ]),
    ).toBe(false);
  });
});
