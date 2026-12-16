import type {
  FactOpening,
  JobFactsDocument,
} from 'src/modules/facts/schema/facts';
import type { PlaceEntry } from 'src/modules/ingest/normalize/merge';
import {
  LOCATION_ARRANGEMENTS,
  type LocationArrangement,
} from 'src/modules/queries';
import type { Place as ProfilePlace } from 'src/modules/users/types/place.types';
import { overlaps, type PlaceIndex } from './places';
import type { Check, MatchProfile } from './types';

/** The places of a folded job that fit one profile, and their times. */
export interface PlaceTimes {
  /** The fitting entries' raw item ids, in the job's order. */
  fitSources: string[];
  /**
   * The earliest posted time among the open ones (all of them when none is open), as the
   * job's own posted time ignores closed sources; null when none has one.
   */
  placePostedAt: Date | null;
  /** The earliest first-seen time among all of them, open or closed: a sighting time. */
  placeFirstSeenAt: Date;
}

type ListingPlace = JobFactsDocument['listingPlaces'][number];

const isArrangement = (a: string): a is LocationArrangement =>
  (LOCATION_ARRANGEMENTS as readonly string[]).includes(a);

/**
 * The arrangements a listing place is checked under: those that decided the openings the
 * location rule did not fail, else every opening's arrangements (`unstated` as each one).
 */
export function fitArrangements(
  checks: Check[],
  openings: Pick<FactOpening, 'arrangements'>[],
): LocationArrangement[] {
  const detail = checks.find((c) => c.rule === 'location')?.detail as
    | { openings?: { decidedBy: string | null; outcome: string }[] }
    | undefined;
  const passed = (detail?.openings ?? [])
    .filter((o) => o.outcome !== 'fail' && o.decidedBy !== null)
    .map((o) => o.decidedBy as string)
    .filter(isArrangement);
  const listed = passed.length
    ? passed
    : openings.flatMap((o) =>
        o.arrangements.flatMap((a) =>
          a === 'unstated' ? [...LOCATION_ARRANGEMENTS] : [a],
        ),
      );
  return LOCATION_ARRANGEMENTS.filter((a) => (listed as string[]).includes(a));
}

/**
 * The profile's places an arrangement is checked against, as the location rule reads
 * them: the office places for hybrid and onsite, the work places and "OK too" places for
 * remote (a work-place code is a region when the index knows it as one).
 */
function profilePlaces(
  profile: MatchProfile,
  arrangement: LocationArrangement,
  idx: PlaceIndex,
): ProfilePlace[] {
  if (arrangement !== 'remote') return profile.locations[arrangement];
  return [
    ...profile.workPlaces.map(
      (code): ProfilePlace =>
        idx.countriesOfRegion.has(code)
          ? { kind: 'region', code }
          : { kind: 'country', code },
    ),
    ...profile.remoteAlsoOk,
  ];
}

/**
 * The places of a job posted in several places that fit the profile: an entry is left out
 * only when its listing place resolves and surely misses ('no') every one of the profile's
 * places for `arrangements`; an unresolved place, a 'maybe' overlap or an entry with no
 * listing place fits. Null (the job's own times apply) when the job has fewer than two
 * places, when its facts name no listing places, when the profile wants no place for those
 * arrangements, when no entry fits (the job matched through its hiring scope, e.g.
 * anywhere), or when every entry fits (e.g. a profile wanting a place worldwide): such a
 * job behaves exactly as one with a single place.
 */
export function fitPlaces(
  listingPlaces: ListingPlace[],
  entries: PlaceEntry[],
  profile: MatchProfile,
  idx: PlaceIndex,
  arrangements: LocationArrangement[],
): PlaceTimes | null {
  if (entries.length < 2 || listingPlaces.length === 0) return null;
  const wanted = arrangements.flatMap((a) => profilePlaces(profile, a, idx));
  if (wanted.length === 0) return null;
  // Only a place that surely misses every wanted place is left out: an unresolved place,
  // or one that may overlap, could be the one the profile wants.
  const missing = new Set<string>();
  for (const { rawItemId, place } of listingPlaces)
    if (place && wanted.every((p) => overlaps(place, p, idx) === 'no'))
      missing.add(rawItemId);
  const fit = entries.filter((e) => !missing.has(e.rawItemId));
  if (fit.length === 0 || fit.length === entries.length) return null;
  const earliest = (times: number[]) => Math.min(...times);
  const open = fit.filter((e) => !e.closed);
  const posted = (open.length > 0 ? open : fit)
    .map((e) => e.postedAt)
    .filter((t): t is string => t !== null)
    .map((t) => Date.parse(t));
  return {
    fitSources: fit.map((e) => e.rawItemId),
    placePostedAt: posted.length ? new Date(earliest(posted)) : null,
    placeFirstSeenAt: new Date(
      earliest(fit.map((e) => Date.parse(e.firstSeenAt))),
    ),
  };
}
