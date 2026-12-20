import type { HiringScope } from 'src/modules/facts/schema/facts';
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

/** A scope place's name for a reason: a country or region by label, a city by its name. */
export function placeName(place: ScopePlace, idx: PlaceIndex): string {
  switch (place.kind) {
    case 'worldwide':
      return 'worldwide';
    case 'city':
      return (
        (place.cityId ? idx.nameOfCity?.get(place.cityId) : undefined) ??
        place.name
      );
    default:
      return idx.labelOf?.get(place.code) ?? place.code;
  }
}

/** Names joined as "A, B or C". */
export function namesText(places: ScopePlace[], idx: PlaceIndex): string {
  const names = places.map((p) => placeName(p, idx));
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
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
 * tier 2, a hint (a clue, not a statement) tier 3, and a stated place outside where
 * the user can work a tier-4 failure. A scope place the index cannot place never
 * rejects: `unknown`, tier 2.
 */
export function remoteTier(
  scope: HiringScope,
  workPlaces: string[],
  idx: PlaceIndex,
): RemoteTier {
  if (scope.kind === 'anywhere')
    return { outcome: 'pass', tier: 1, label: 'open anywhere' };
  if (scope.kind === 'unstated' || scope.places.length === 0)
    return { outcome: 'pass', tier: 2, label: 'Region not stated' };

  const works = workPlaces.flatMap((code) => {
    const countries = workCountries(code, idx);
    return countries ? [{ code, countries }] : [];
  });
  const unplaced: ScopePlace[] = [];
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
        label: `hires in ${placeName(place, idx)}, ${how} you live or can work (${fits.map((w) => w.code).join(', ')})`,
      };
    }
  }

  if (unplaced.length > 0)
    return { outcome: 'unknown', tier: 2, label: 'Region unclear' };
  if (scope.kind === 'hinted')
    return {
      outcome: 'pass',
      tier: 3,
      label: `Likely ${namesText(scope.places, idx)}`,
    };
  return {
    outcome: 'fail',
    tier: 4,
    label: `hires only in ${namesText(scope.places, idx)}; not where you live or can work`,
  };
}
