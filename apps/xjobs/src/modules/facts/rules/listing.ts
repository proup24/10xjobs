import type { PlaceEntry } from '../../ingest/normalize/merge';
import {
  resolveListingPlace,
  type PlaceVocabulary,
  type ResolvedPlace,
} from '../places/resolver';
import type { FactSalary } from '../schema/facts';
import { distinctPlaces, mostSpecificPlaces } from './combine';
import { cleanCurrency } from './currency';

/** The `normalized_jobs` columns the listing facts read. */
export interface ListingRow {
  /** Already mapped in ingest: LinkedIn's `on_site` is stored as `onsite`. */
  workplaceType: 'remote' | 'hybrid' | 'onsite' | null;
  countryCode: string | null;
  regionCode: string | null;
  city: string | null;
  geoId: string | null;
  location: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  salaryProvidedByEmployer: boolean | null;
  experienceLevel: string | null;
  /** LinkedIn's contract text (`Full-time`, `Contract`), the keys of `LINKEDIN_CONTRACT_TYPES`. */
  contractType: string | null;
  expiresAt: Date | null;
  /**
   * Every source's place, first seen first; null on rows written before the list
   * existed (the columns above are then the only place).
   */
  places: PlaceEntry[] | null;
}

/** One source's place, with the raw item it came from. */
export interface ListingPlace {
  rawItemId: string;
  place: ResolvedPlace | null;
}

export interface ListingFacts {
  arrangement: string | null;
  /**
   * Every place the listing names that resolves, the most specific only (no country
   * holding a listed city), deduplicated by `samePlace`, in order.
   */
  places: ResolvedPlace[];
  /** One per entry of the row's `places`, in order; empty when the row has no list. */
  listingPlaces: ListingPlace[];
  /** The sources' distinct location texts joined by `; `, else the row's `location`. */
  locationText: string | null;
  salary: FactSalary | null;
  experienceLevel: string | null;
  contractText: string | null;
  expiresAt: Date | null;
}

/** LinkedIn pay periods; any other period drops the salary. */
const PERIODS: Record<string, FactSalary['period']> = {
  HOURLY: 'hour',
  DAILY: 'day',
  MONTHLY: 'month',
  YEARLY: 'year',
};

/** An employer-provided salary with a known period; an unknown currency becomes null. */
function listingSalary(row: ListingRow): FactSalary | null {
  if (row.salaryProvidedByEmployer !== true) return null;
  if (row.salaryMin === null && row.salaryMax === null) return null;
  const period =
    row.salaryPeriod !== null && Object.hasOwn(PERIODS, row.salaryPeriod)
      ? PERIODS[row.salaryPeriod]
      : undefined;
  if (!period) return null;
  return {
    min: row.salaryMin,
    max: row.salaryMax,
    currency: cleanCurrency(row.salaryCurrency),
    period,
  };
}

/** A fold of many copies must not make the location quote huge. */
const MAX_LOCATION_TEXTS = 5;

/** The sources' distinct location texts (at most five, then `(+N more)`), else the row's own. */
function locationText(row: ListingRow): string | null {
  const texts = [
    ...new Set(
      (row.places ?? [])
        .map((e) => e.location)
        .filter((t): t is string => !!t?.trim()),
    ),
  ];
  if (texts.length === 0) return row.location;
  const shown = texts.slice(0, MAX_LOCATION_TEXTS).join('; ');
  return texts.length > MAX_LOCATION_TEXTS
    ? `${shown} (+${texts.length - MAX_LOCATION_TEXTS} more)`
    : shown;
}

/** What a LinkedIn listing says, cleaned: the inputs `combineFacts` reads. */
export function listingFacts(
  row: ListingRow,
  vocab: PlaceVocabulary,
): ListingFacts {
  const listingPlaces = (row.places ?? []).map((e) => ({
    rawItemId: e.rawItemId,
    place: resolveListingPlace(e, vocab).place,
  }));
  // The row's own columns when no entry resolves, so a list is never worse than none.
  const resolved = listingPlaces.some((l) => l.place !== null)
    ? listingPlaces.map((l) => l.place)
    : [resolveListingPlace(row, vocab).place];
  return {
    arrangement: row.workplaceType,
    places: distinctPlaces(
      mostSpecificPlaces(
        resolved.filter((p): p is ResolvedPlace => p !== null),
        vocab,
      ),
    ),
    listingPlaces,
    locationText: locationText(row),
    salary: listingSalary(row),
    experienceLevel: row.experienceLevel,
    contractText: row.contractType,
    expiresAt: row.expiresAt,
  };
}
