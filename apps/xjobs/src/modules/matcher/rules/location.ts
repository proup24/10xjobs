import type { FactOpening as Opening } from 'src/modules/facts/schema/facts';
import {
  LOCATION_ARRANGEMENTS,
  type LocationArrangement,
} from 'src/modules/queries';
import type { Place as ProfilePlace } from 'src/modules/users/types/place.types';
import {
  countriesOf,
  intersects,
  overlaps,
  type Overlap,
  type PlaceIndex,
} from './places';
import { namesText, remoteTier, scopePlaceText } from './tier';
import {
  bestOutcome,
  restsOn,
  type Check,
  type CheckOutcome,
  type LocationRank,
  type LocationTier,
  type MatchProfile,
} from './types';

const ALL_ARRANGEMENTS: readonly LocationArrangement[] = LOCATION_ARRANGEMENTS;

function isArrangement(value: string): value is LocationArrangement {
  return (ALL_ARRANGEMENTS as readonly string[]).includes(value);
}

/** What made an arrangement fail: the opening's office places, its hiring scope, or its time zones. */
type FailedOn = 'places' | 'scope' | 'timezones' | null;

interface ArrangementResult {
  arrangement: LocationArrangement;
  outcome: CheckOutcome;
  tier: LocationTier;
  /** Why it landed in its tier: a pass or unknown reason, or the scope's tier-4 reason. */
  label: string;
  failedOn: FailedOn;
}

/** Every profile is open to remote; hybrid and onsite only where it names places. */
const wantedBy = (profile: MatchProfile) => (a: LocationArrangement) =>
  a === 'remote' || profile.locations[a].length > 0;

function checkArrangement(
  opening: Opening,
  arrangement: LocationArrangement,
  profile: MatchProfile,
  idx: PlaceIndex,
): ArrangementResult {
  if (arrangement === 'remote') {
    if (opening.timezones.length > 0) {
      const fits = opening.timezones.some(
        (tz) =>
          tz.fromUtc <= profile.timezoneMax / 60 &&
          tz.toUtc >= profile.timezoneMin / 60,
      );
      if (!fits)
        return {
          arrangement,
          outcome: 'fail',
          tier: 4,
          label: 'time zones outside yours',
          failedOn: 'timezones',
        };
    }
    const r = remoteTier(opening.scope, profile.workPlaces, idx);
    return {
      arrangement,
      ...r,
      failedOn: r.outcome === 'fail' ? 'scope' : null,
    };
  }
  const where = opening.places.map(placeText).join(', ');
  if (opening.places.length === 0)
    return {
      arrangement,
      outcome: 'unknown',
      tier: 2,
      label: 'Office not stated',
      failedOn: null,
    };
  const found = new Set<Overlap>();
  for (const jobPlace of opening.places)
    for (const profilePlace of profile.locations[arrangement])
      found.add(overlaps(jobPlace, profilePlace, idx));
  if (found.has('yes'))
    return {
      arrangement,
      outcome: 'pass',
      tier: 1,
      label: `${arrangement} in ${where} fits your ${arrangement} places`,
      failedOn: null,
    };
  if (found.has('maybe'))
    return {
      arrangement,
      outcome: 'unknown',
      tier: 2,
      label: `May fit: ${namesText(opening.places, idx)}`,
      failedOn: null,
    };
  return {
    arrangement,
    outcome: 'fail',
    tier: 4,
    label: `${arrangement} in ${where} is outside your ${arrangement} places`,
    failedOn: 'places',
  };
}

/**
 * Whether the opening's outcome rests on an unsure value. `confidence` describes the
 * description-sourced parts (time zones always are); a part from LinkedIn is sure.
 * A failure rests on the arrangement when the profile wants one the opening rules out
 * and the opening might fit with its arrangement unstated (`fitsUnstated`), and on each
 * part that failed a kept arrangement: an office place or a scope from the description.
 */
function openingUnsure(
  opening: Opening,
  outcome: CheckOutcome,
  ruledOut: boolean,
  failedOn: FailedOn[],
  fitsUnstated: () => boolean,
): boolean {
  if (opening.confidence !== 'unsure' || outcome === 'unknown') return false;
  const arrangement = opening.arrangementSource === 'description';
  const places = opening.placesSource === 'description';
  const scope = opening.scopeSource === 'description';
  if (outcome === 'pass') return arrangement || places || scope;
  return (
    failedOn.some(
      (f) =>
        f === 'timezones' ||
        (f === 'places' && places) ||
        (f === 'scope' && scope),
    ) ||
    (ruledOut && arrangement && fitsUnstated())
  );
}

/**
 * Whether an opening with no arrangement but a scope open anywhere (checked as office-based
 * and remote) rests on an unsure value: only its remote parts, the description scope and
 * the time zones, can be; its arrangement and office places stay sure as for any opening
 * checked as office-based.
 */
function anywhereUnsure(
  opening: Opening,
  outcome: CheckOutcome,
  results: ArrangementResult[],
): boolean {
  if (opening.confidence !== 'unsure' || outcome === 'unknown') return false;
  const scope = opening.scopeSource === 'description';
  const remote = results.find((r) => r.arrangement === 'remote');
  if (outcome === 'pass') return remote?.outcome === 'pass' && scope;
  return (
    remote?.failedOn === 'timezones' || (remote?.failedOn === 'scope' && scope)
  );
}

/** The lowest tier among the results that reach `outcome`. */
function tierOf(
  results: { outcome: CheckOutcome; tier: LocationTier }[],
  outcome: CheckOutcome,
): LocationTier {
  const tiers = results.filter((r) => r.outcome === outcome).map((r) => r.tier);
  return tiers.length > 0 ? (Math.min(...tiers) as LocationTier) : 4;
}

interface OpeningResult {
  outcome: CheckOutcome;
  tier: LocationTier;
  deciding: LocationArrangement | null;
  unsure: boolean;
  /** Each kept arrangement's result. */
  results: ArrangementResult[];
}

function checkOpening(
  opening: Opening,
  profile: MatchProfile,
  idx: PlaceIndex,
  unstatedAs: 'office' | 'any' = 'office',
): OpeningResult {
  // The most favourable arrangement: the opening checked as if it stated none. Not a
  // sure failure means the ruled-out arrangement might be what fails. Nothing is ruled
  // out of an unstated opening checked as 'any', so this does not recurse further.
  const fitsUnstated = () => {
    const r = checkOpening(
      { ...opening, arrangements: ['unstated'] },
      profile,
      idx,
      'any',
    );
    return r.outcome !== 'fail' || r.unsure;
  };
  const wanted = wantedBy(profile);
  const stated = opening.arrangements.filter(isArrangement);
  const onlyUnstated = !opening.arrangements.some((a) => a !== 'unstated');
  // An opening no source gives an arrangement is checked as office-based, and its
  // failure is sure: nothing says it could be remote. A scope open to anyone anywhere
  // says it is remote too.
  const asOffice = onlyUnstated && unstatedAs === 'office';
  const expanded: LocationArrangement[] = asOffice
    ? ALL_ARRANGEMENTS.filter(
        (a) => a !== 'remote' || opening.scope.kind === 'anywhere',
      )
    : opening.arrangements.includes('unstated')
      ? [...new Set([...stated, ...ALL_ARRANGEMENTS])]
      : stated;
  const kept = expanded.filter(wanted);
  const ruledOut = ALL_ARRANGEMENTS.some(
    (a) => wanted(a) && !expanded.includes(a),
  );
  if (kept.length === 0) {
    return {
      outcome: 'fail',
      tier: 4,
      deciding: null,
      unsure:
        !asOffice && openingUnsure(opening, 'fail', ruledOut, [], fitsUnstated),
      results: [],
    };
  }
  const results = kept.map((a) => checkArrangement(opening, a, profile, idx));
  const best = bestOutcome(results.map((r) => r.outcome));
  const outcome =
    onlyUnstated && !asOffice && best === 'pass' ? 'unknown' : best;
  const tier = tierOf(results, best);
  const deciding = results.find((r) => r.outcome === best && r.tier === tier);
  return {
    outcome,
    tier: outcome === best ? tier : 2,
    deciding: deciding?.arrangement ?? null,
    unsure: !asOffice
      ? openingUnsure(
          opening,
          outcome,
          ruledOut,
          results.map((r) => r.failedOn),
          fitsUnstated,
        )
      : opening.scope.kind === 'anywhere' &&
        anywhereUnsure(opening, outcome, results),
    results,
  };
}

/**
 * Rank 1 within tier 2 when some opening has a remote result at tier 2 and either that
 * opening (unstated scope) is listed in, or the company is located in, a country the
 * profile is OK with too; else 2.
 */
function rankOf(
  per: (OpeningResult & { opening: Opening })[],
  companyPlaces: Opening['places'],
  profile: MatchProfile,
  idx: PlaceIndex,
): LocationRank {
  const alsoOk = new Set<string>();
  for (const place of profile.remoteAlsoOk)
    for (const c of countriesOf(place, idx) ?? []) alsoOk.add(c);
  const inAlsoOk = (places: Opening['places']) =>
    places.some((p) => {
      const countries = countriesOf(p, idx);
      return countries !== null && intersects(countries, alsoOk);
    });
  const remoteTier2 = per.filter((p) =>
    p.results.some((r) => r.arrangement === 'remote' && r.tier === 2),
  );
  if (remoteTier2.length === 0) return 2;
  const listed = remoteTier2.some(
    (p) =>
      p.opening.scope.kind === 'unstated' && inAlsoOk(p.opening.listedPlaces),
  );
  return listed || inAlsoOk(companyPlaces) ? 1 : 2;
}

/**
 * Whether any opening's arrangement, place, scope and time zone fit the user, the tier
 * it lands in (the lowest tier among the openings that reach the job's outcome) and,
 * within tier 2, its rank.
 */
export function checkLocation(
  openings: Opening[],
  companyPlaces: Opening['places'],
  profile: MatchProfile,
  idx: PlaceIndex,
): Check & { tier: LocationTier; rank: LocationRank } {
  const per = openings.map((opening) => ({
    opening,
    ...checkOpening(opening, profile, idx),
  }));
  const outcome = bestOutcome(per.map((p) => p.outcome));
  const tier = tierOf(per, outcome);
  const rank = tier === 2 ? rankOf(per, companyPlaces, profile, idx) : 2;
  // A failure is unsure when any opening's failure is: that opening might fit.
  // A pass is unsure when every passing opening's pass is.
  const unsure =
    outcome === 'fail'
      ? per.some((p) => p.unsure)
      : outcome === 'pass' &&
        per.filter((p) => p.outcome === 'pass').every((p) => p.unsure);
  const detail = {
    tier,
    openings: per.map((p) => ({
      arrangements: p.opening.arrangements,
      places: p.opening.places,
      scope: p.opening.scope,
      timezones: p.opening.timezones,
      decidedBy: p.deciding,
      outcome: p.outcome,
      tier: p.tier,
      unsure: p.unsure,
    })),
  };
  const jobValue = openings.map((o) => ({
    arrangements: o.arrangements,
    places: o.places,
    scope: o.scope,
  }));
  const profileValue = {
    hybrid: profile.locations.hybrid,
    onsite: profile.locations.onsite,
    remoteAlsoOk: profile.remoteAlsoOk,
    workPlaces: profile.workPlaces,
  };

  return {
    rule: 'location',
    outcome,
    tier,
    rank,
    jobValue,
    profileValue,
    reason: reasonOf(per, outcome, tier, profile, idx),
    ...restsOn(unsure ? 'openings' : null),
    detail,
  };
}

function reasonOf(
  per: (OpeningResult & { opening: Opening })[],
  outcome: CheckOutcome,
  tier: LocationTier,
  profile: MatchProfile,
  idx: PlaceIndex,
): string {
  const openings = per.map((p) => p.opening);
  const jobText =
    openings.map((o) => openingText(o, idx)).join('; ') || 'not stated';
  if (outcome !== 'fail') {
    // The result that set the tier says why, as the label the user sees.
    const label = per
      .flatMap((p) => p.results)
      .find((r) => r.outcome === outcome && r.tier === tier)?.label;
    return (
      label ?? `job location (${jobText}) may fit your wanted arrangements`
    );
  }
  const wanted = wantedBy(profile);
  const officeBased = openings.every(
    (o) =>
      o.arrangements.every((a) => a === 'unstated') &&
      o.scope.kind !== 'anywhere',
  );
  const wantedText = ALL_ARRANGEMENTS.filter(
    (a) => wanted(a) && !(officeBased && a === 'remote'),
  ).join(', ');
  const prefix = officeBased
    ? 'no source states the arrangement, so it is checked as office-based: '
    : '';
  const arrangements = `does not fit your wanted arrangements (${wantedText || 'none'})`;
  const failure = failureText(per, profile, idx);
  // An opening with no wanted arrangement failed on that alone.
  const parts = failure
    ? [
        failure,
        ...(per.some((p) => p.results.length === 0) ? [arrangements] : []),
      ]
    : [arrangements];
  return `${prefix}job location (${jobText}) ${parts.join(' and ')}`;
}

/**
 * What made a failing job miss the profile, when it is an office place, a scope or a time
 * zone: the places wanted for each office arrangement that failed on its places, each
 * scope's tier-4 reason, and the time zones that did not overlap. Null when every opening
 * failed on its arrangement alone.
 */
function failureText(
  per: { opening: Opening; results: ArrangementResult[] }[],
  profile: MatchProfile,
  idx: PlaceIndex,
): string | null {
  const failed = (f: FailedOn) =>
    per.flatMap((p) =>
      p.results.filter((r) => r.failedOn === f).map((r) => ({ ...r, ...p })),
    );
  const onPlaces = new Set(failed('places').map((r) => r.arrangement));
  // Arrangements wanting the same places read as one: "hybrid or onsite in Rabat".
  const byPlaces = new Map<string, LocationArrangement[]>();
  for (const a of ALL_ARRANGEMENTS.filter((x) => onPlaces.has(x))) {
    if (a === 'remote') continue;
    const text = profile.locations[a]
      .map((p) => profilePlaceText(p, idx))
      .join(', ');
    byPlaces.set(text, [...(byPlaces.get(text) ?? []), a]);
  }
  const parts: string[] = [];
  if (byPlaces.size > 0)
    parts.push(
      `is outside where you want to work (${[...byPlaces]
        .map(([text, list]) => `${list.join(' or ')} in ${text}`)
        .join('; ')})`,
    );
  parts.push(...new Set(failed('scope').map((r) => r.label)));
  const zones = failed('timezones').flatMap((r) => r.opening.timezones);
  if (zones.length > 0)
    parts.push(
      `has time zones (${zones.map((z) => `${utc(z.fromUtc * 60)} to ${utc(z.toUtc * 60)}`).join(', ')}) outside yours (${utc(profile.timezoneMin)} to ${utc(profile.timezoneMax)})`,
    );
  return parts.length > 0 ? parts.join(' and ') : null;
}

/** An opening for a reason: its arrangements, office places and, when remote, its scope. */
function openingText(o: Opening, idx: PlaceIndex): string {
  const where = o.places.length
    ? ` in ${o.places.map(placeText).join(', ')}`
    : '';
  const remote =
    o.arrangements.includes('remote') || o.scope.kind === 'anywhere';
  const hiring = !remote
    ? ''
    : o.scope.kind === 'anywhere'
      ? ', hiring anywhere'
      : o.scope.kind === 'unstated'
        ? ''
        : `, ${o.scope.kind === 'hinted' ? 'probably ' : ''}hiring in ${o.scope.places.map((p) => scopePlaceText(p, idx)).join(', ')}`;
  return `${o.arrangements.join('/')}${where}${hiring}`;
}

/** An offset in minutes as "UTC+1", "UTC-5:30" or "UTC". */
function utc(minutes: number): string {
  if (minutes === 0) return 'UTC';
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = Math.round(abs % 60);
  return `UTC${minutes < 0 ? '-' : '+'}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

function profilePlaceText(place: ProfilePlace, idx: PlaceIndex): string {
  switch (place.kind) {
    case 'worldwide':
      return 'worldwide';
    case 'city': {
      const name = idx.nameOfCity?.get(place.id);
      if (name) return name;
      const country = idx.countryOfCity.get(place.id);
      return country ? `a city in ${country}` : 'a city';
    }
    default:
      return place.code;
  }
}

function placeText(place: Opening['places'][number]): string {
  switch (place.kind) {
    case 'worldwide':
      return 'worldwide';
    case 'city':
      return place.name;
    default:
      return place.code;
  }
}
