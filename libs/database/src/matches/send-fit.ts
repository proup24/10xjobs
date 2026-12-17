// Mirror of public.email_send_fit (migration 20261213T0048_stack_missing), with the reason named.
// Keep the two in step: send-fit.cases.ts is run against both.

/**
 * Why the location holds the email (display only; SQL returns just the code):
 * - `likely_elsewhere`: a tier-3 pass, where only a clue says where; `reason` is the check's reason.
 * - `unrecognised`: a hiring region the matcher could not read (reason `Region unclear`).
 * - `no_place`: no opening names an office place or a hiring region.
 * - `other`: anything else (an office place that may fit, a failure, a row with no tier).
 */
export type LocationWhy =
  | 'likely_elsewhere'
  | 'unrecognised'
  | 'no_place'
  | 'other';

export type SendFit =
  | { code: 'location_unconfirmed'; why: LocationWhy; reason?: string }
  | { code: 'lead_stack_uncovered'; missing: string[] };

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const findCheck = (checks: unknown[], rule: string): Json | undefined =>
  checks.find((c): c is Json => isObject(c) && c['rule'] === rule);

// The stack check's main units (StackDetail.mains), in checks order, each with whether your
// technologies cover it (only a JSON true covers). Null when the detail has no mains array: a
// row decided before mains.
const mainsOf = (
  detail: unknown,
): { unit: string | null; covered: boolean }[] | null => {
  if (!isObject(detail) || !Array.isArray(detail['mains'])) return null;
  return detail['mains'].map((m) =>
    isObject(m)
      ? {
          unit: typeof m['unit'] === 'string' ? m['unit'] : null,
          covered: m['covered'] === true,
        }
      : { unit: null, covered: false },
  );
};

// How many main and must units your technologies cover (StackDetail.requiredCovered); 0 when
// it is not a JSON number (a detail written before the field).
const requiredCoveredOf = (detail: unknown): number =>
  isObject(detail) && typeof detail['requiredCovered'] === 'number'
    ? detail['requiredCovered']
    : 0;

// The stack check's missing units (StackDetail.missing), strings only; [] when absent.
const missingOf = (detail: unknown): string[] =>
  isObject(detail) && Array.isArray(detail['missing'])
    ? detail['missing'].filter((x): x is string => typeof x === 'string')
    : [];

// The location check's detail is `{ tier, openings }`; rows decided before tiers hold the
// openings array itself.
const openingsOf = (detail: unknown): unknown =>
  isObject(detail) ? detail['openings'] : detail;

const nonEmpty = (v: unknown): boolean => Array.isArray(v) && v.length > 0;

// No opening names a place: no office place and a hiring scope that is unstated or absent
// (rows decided before tiers have no scope). A scope open anywhere names a place.
const noPlace = (detail: unknown): boolean => {
  const openings = openingsOf(detail);
  return (
    !Array.isArray(openings) ||
    openings.every((o) => {
      if (!isObject(o)) return true;
      if (nonEmpty(o['places'])) return false;
      const scope = o['scope'];
      return (
        !isObject(scope) ||
        (scope['kind'] !== 'anywhere' && !nonEmpty(scope['places']))
      );
    })
  );
};

const UNRECOGNISED = 'Region unclear';

const locationWhy = (
  location: Json | undefined,
  tier: unknown,
): { why: LocationWhy; reason?: string } => {
  const reason =
    typeof location?.['reason'] === 'string' ? location['reason'] : null;
  if (location?.['outcome'] === 'pass' && tier === 3 && reason)
    return { why: 'likely_elsewhere', reason };
  if (location?.['outcome'] === 'unknown' && reason?.startsWith(UNRECOGNISED))
    return { why: 'unrecognised', reason };
  return { why: noPlace(location?.['detail']) ? 'no_place' : 'other' };
};

export function sendFit(
  checks: unknown,
  reviewedRule: string | null,
): SendFit | null {
  const list = Array.isArray(checks) ? checks : [];
  const location = findCheck(list, 'location');
  const stack = findCheck(list, 'stack');

  // Auto-sent only on a pass at tier 1 or 2; tier 3 (and rows with no tier) go by hand.
  const tier = isObject(location?.['detail'])
    ? location['detail']['tier']
    : null;
  if (
    reviewedRule !== 'location' &&
    !(location?.['outcome'] === 'pass' && (tier === 1 || tier === 2))
  ) {
    return { code: 'location_unconfirmed', ...locationWhy(location, tier) };
  }

  // Automatic only on a stack pass with every main unit covered (spec 2026-12-12 decision 22)
  // and at least one main or must unit covered (detail.requiredCovered, a JSON number; absent
  // reads as 0); missing must units are allowed. A row decided before mains is held.
  if (reviewedRule !== 'stack') {
    const detail = stack?.['detail'];
    const mains = mainsOf(detail);
    const fits =
      stack?.['outcome'] === 'pass' &&
      mains !== null &&
      mains.every((m) => m.covered);
    if (!fits)
      return {
        code: 'lead_stack_uncovered',
        missing: (mains ?? []).flatMap((m) =>
          !m.covered && m.unit !== null ? [m.unit] : [],
        ),
      };
    if (!(requiredCoveredOf(detail) > 0))
      return { code: 'lead_stack_uncovered', missing: missingOf(detail) };
  }
  return null;
}
