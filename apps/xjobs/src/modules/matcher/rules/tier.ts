import type { HiringScope } from 'src/modules/facts/schema/facts';
import type { Place } from 'src/modules/users/types/place.types';
import { countriesOf, intersects, type PlaceIndex } from './places';
import type { CheckOutcome, LocationTier } from './types';

type ScopePlace = HiringScope['places'][number];

export interface RemoteTier {
  outcome: CheckOutcome;
  tier: LocationTier;
  label: string;
}

/** The countries a work-place code covers, or null when it is not a known region or country. */
function workCountries(code: string, idx: PlaceIndex): Set<string> | null {
  const place = idx.countriesOfRegion.has(code)
    ? { kind: 'region' as const, code }
    : idx.countries.has(code)
      ? { kind: 'country' as const, code }
      : null;
  return place ? countriesOf(place, idx) : null;
}

/** A scope place for a reason: a region or country by code, a city as "IN (Bengaluru)". */
export function scopePlaceText(place: ScopePlace, idx: PlaceIndex): string {
  switch (place.kind) {
    case 'worldwide':
      return 'worldwide';
    case 'city': {
      const country =
        (place.cityId ? idx.countryOfCity.get(place.cityId) : undefined) ??
        place.countryCode;
      return country ? `${country} (${place.name})` : place.name;
    }
    default:
      return place.code;
  }
}

const subset = (a: Set<string>, b: Set<string>) => {
  for (const c of a) if (!b.has(c)) return false;
  return true;
};

/**
 * The tier of a remote opening's hiring scope (time zones are checked by the caller):
 * anywhere or a scope sharing a country with a work place is tier 1, an unstated scope
 * tier 2, a scope sharing a country with an "OK too" place tier 3, anything else a tier-4
 * failure. A scope place the index cannot place never rejects: `unknown`, tier 2.
 */
export function remoteTier(
  scope: HiringScope,
  workPlaces: string[],
  alsoOk: Place[],
  idx: PlaceIndex,
): RemoteTier {
  if (scope.kind === 'anywhere')
    return { outcome: 'pass', tier: 1, label: 'open anywhere' };
  if (scope.kind === 'unstated' || scope.places.length === 0)
    return { outcome: 'pass', tier: 2, label: 'region not stated' };

  const works = workPlaces.flatMap((code) => {
    const countries = workCountries(code, idx);
    return countries ? [{ code, countries }] : [];
  });
  const okCountries = alsoOk.flatMap((p) => {
    const countries = countriesOf(p, idx);
    return countries ? [countries] : [];
  });
  const text = (p: ScopePlace) => scopePlaceText(p, idx);
  const unplaced: ScopePlace[] = [];
  let alsoOkFits = false;
  for (const place of scope.places) {
    const job = countriesOf(place, idx);
    if (!job) {
      unplaced.push(place);
      continue;
    }
    const fits = works.filter((w) => intersects(job, w.countries));
    if (fits.length > 0) {
      const all = new Set(fits.flatMap((w) => [...w.countries]));
      const how = subset(job, all)
        ? subset(all, job)
          ? 'where'
          : 'which is inside where'
        : 'which includes where';
      return {
        outcome: 'pass',
        tier: 1,
        label: `hires in ${text(place)}, ${how} you live or can work (${fits.map((w) => w.code).join(', ')})`,
      };
    }
    if (okCountries.some((c) => intersects(job, c))) alsoOkFits = true;
  }

  const hinted = scope.kind === 'hinted';
  const probably = hinted ? 'probably ' : '';
  const clue = hinted && scope.quote ? ` (${scope.quote})` : '';
  const placesText = scope.places.map(text).join(', ');
  if (alsoOkFits)
    return {
      outcome: 'pass',
      tier: 3,
      label: `${probably}${placesText} only${clue}, the form may ask for work authorization`,
    };
  if (unplaced.length > 0)
    return {
      outcome: 'unknown',
      tier: 2,
      label: `region not recognised: ${unplaced.map(text).join(', ')}`,
    };
  return {
    outcome: 'fail',
    tier: 4,
    label: `${probably}hires only in ${placesText}${clue}; not where you live or can work, and not in your OK-too places`,
  };
}
