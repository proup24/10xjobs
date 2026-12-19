import { describe, expect, it } from 'vitest';
import { fixtureDocument } from '../schema/fixture.testing';
import type { ExtractionDocument } from '../schema';
import type { GoldenCase, GoldenOpening, GoldenPlace } from './golden';
import { checkLocation, scopeCountryKey } from './location-check';

const city = (name: string, countryCode: string | null): GoldenPlace => ({
  kind: 'city',
  name,
  countryCode,
});
const country = (code: string): GoldenPlace => ({ kind: 'country', code });

type Scope = GoldenOpening['scope'];
const stated = (...places: GoldenPlace[]): Scope => ({
  kind: 'stated',
  places,
});
const unstated: Scope = { kind: 'unstated', places: [] };

function wanted(
  scopes: Scope[],
  timezones?: { fromUtc: number; toUtc: number }[],
  requireSure = false,
): GoldenCase {
  return {
    id: 'loc1',
    input: { title: 't', description: 'd' },
    expected: {
      openings: scopes.map((scope) => ({
        arrangements: ['remote'],
        places: [],
        scope,
        ...(timezones ? { timezones } : {}),
      })),
    },
    drafted: {},
    locationCheck: { requireSure },
  };
}

function got(
  scopes: Scope[],
  timezones: { fromUtc: number; toUtc: number }[] = [],
  confidence: 'sure' | 'unsure' = 'sure',
): ExtractionDocument {
  const doc = fixtureDocument();
  const base = doc.openings[0];
  doc.openings = scopes.map((scope) => ({
    ...base,
    scope: { ...scope, quote: '' },
    timezones: timezones.map((t) => ({ ...t, label: 'x' })),
    confidence,
  })) as ExtractionDocument['openings'];
  return doc;
}

type Open = [arrangements: string[], scope: Scope, places?: GoldenPlace[]];

const wantedOpenings = (list: Open[]): GoldenCase => ({
  ...wanted([]),
  expected: {
    openings: list.map(([arrangements, scope, places = []]) => ({
      arrangements,
      places,
      scope,
    })),
  },
});

const gotOpenings = (list: Open[]): ExtractionDocument => {
  const doc = got([]);
  const base = fixtureDocument().openings[0];
  doc.openings = list.map(([arrangements, scope, places = []]) => ({
    ...base,
    arrangements,
    places,
    scope: { ...scope, quote: '' },
    timezones: [],
  })) as ExtractionDocument['openings'];
  return doc;
};

describe('checkLocation', () => {
  it('compares scope places by country', () => {
    const c = wanted([stated(city('Kochi', 'IN'))]);
    expect(checkLocation(got([stated(city('Cochin', 'IN'))]), c)?.pass).toBe(
      true,
    );
  });

  it('fails a city with no country code', () => {
    const c = wanted([stated(city('Kochi', 'IN'))]);
    expect(checkLocation(got([stated(city('Kochi', null))]), c)?.pass).toBe(
      false,
    );
  });

  it('ignores opening order and a city next to its own country', () => {
    expect(
      scopeCountryKey({
        kind: 'stated',
        places: [city('Prague', 'CZ'), country('CZ')],
      }),
    ).toBe('stated|country:CZ');
    const c = wanted([unstated, stated(country('CZ'))]);
    expect(checkLocation(got([stated(country('CZ')), unstated]), c)?.pass).toBe(
      true,
    );
  });

  it('reads an office and remote line as one opening or two', () => {
    const c = wantedOpenings([
      [['onsite', 'remote'], stated(city('Kochi', 'IN'))],
    ]);
    const twoOpenings = gotOpenings([
      [['onsite'], unstated, [city('Kochi', 'IN')]],
      [['remote'], stated(city('Kochi', 'IN'))],
    ]);
    expect(checkLocation(twoOpenings, c)?.pass).toBe(true);
  });

  it('reads two remote openings with one scope as one', () => {
    const us = stated(country('US'));
    const c = wantedOpenings([
      [['remote'], us],
      [['remote'], us],
    ]);
    expect(checkLocation(gotOpenings([[['remote'], us]]), c)?.pass).toBe(true);
  });

  it('ignores the scope of an office-only opening', () => {
    const c = wantedOpenings([[['remote'], stated(country('US'))]]);
    const withOffice = gotOpenings([
      [['remote'], stated(country('US'))],
      [['onsite'], stated(country('DE'))],
    ]);
    expect(checkLocation(withOffice, c)?.pass).toBe(true);
  });

  it('fails a remote opening with the wrong scope', () => {
    const c = wantedOpenings([[['remote'], stated(country('US'))]]);
    expect(
      checkLocation(gotOpenings([[['remote'], stated(country('DE'))]]), c)
        ?.pass,
    ).toBe(false);
  });

  it('fails a scope kind miss', () => {
    const c = wanted([stated(country('IN'))]);
    expect(checkLocation(got([unstated]), c)?.pass).toBe(false);
  });

  it('compares time zones, unlabelled as none', () => {
    expect(
      checkLocation(
        got([unstated], [{ fromUtc: 0, toUtc: 2 }]),
        wanted([unstated]),
      )?.pass,
    ).toBe(false);
    const c = wanted([unstated], [{ fromUtc: 4, toUtc: 4 }]);
    expect(
      checkLocation(got([unstated], [{ fromUtc: 4, toUtc: 4 }]), c)?.pass,
    ).toBe(true);
  });

  it('fails an unsure reading when the case requires sure', () => {
    const c = wanted([unstated], undefined, true);
    expect(checkLocation(got([unstated], [], 'unsure'), c)).toMatchObject({
      pass: false,
      notSure: true,
    });
    expect(checkLocation(got([unstated], [], 'sure'), c)?.pass).toBe(true);
  });

  it('returns null for a case without locationCheck', () => {
    const c = { ...wanted([unstated]), locationCheck: undefined };
    expect(checkLocation(got([unstated]), c)).toBeNull();
  });
});
