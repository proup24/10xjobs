// Mirror of public.email_send_fit (migration 20261212T0300_match_tiers_lists), with the reason named.
// Keep the two in step: send-fit.cases.ts is run against both.

/**
 * Why the location holds the email (display only; SQL returns just the code):
 * - `also_ok`: a tier-3 pass, hiring only in an "OK too" place; `reason` is the check's reason.
 * - `unrecognised`: a hiring region the matcher could not place; `reason` is the check's reason.
 * - `no_place`: no opening names an office place or a hiring region.
 * - `other`: anything else (an office place that may fit, a failure, a row with no tier).
 */
export type LocationWhy = 'also_ok' | 'unrecognised' | 'no_place' | 'other';

export type SendFit =
  | { code: 'location_unconfirmed'; why: LocationWhy; reason?: string }
  | { code: 'lead_stack_uncovered'; missing: string[] };

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const findCheck = (checks: unknown[], rule: string): Json | undefined =>
  checks.find((c): c is Json => isObject(c) && c['rule'] === rule);

// jsonb ->> 'importance' cast to numeric: a number, or a numeric string; anything else is null.
const importanceOf = (unit: unknown): number | null => {
  if (!isObject(unit)) return null;
  const v = unit['importance'];
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)))
    return Number(v);
  return null;
};

// The units of the highest importance, in checks order, each with whether it is covered. A
// unit's name is the matcher's `unit`: a technology code, or several joined with " or ".
const topUnits = (
  units: unknown[],
): { unit: string | null; covered: boolean }[] => {
  const values = units.map(importanceOf).filter((n): n is number => n !== null);
  if (values.length === 0) return [];
  const max = Math.max(...values);
  return units.flatMap((u) =>
    importanceOf(u) === max && isObject(u)
      ? [
          {
            unit: typeof u['unit'] === 'string' ? u['unit'] : null,
            covered: u['mastery'] !== null && u['mastery'] !== undefined,
          },
        ]
      : [],
  );
};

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

const UNRECOGNISED = 'region not recognised';

const locationWhy = (
  location: Json | undefined,
  tier: unknown,
): { why: LocationWhy; reason?: string } => {
  const reason =
    typeof location?.['reason'] === 'string' ? location['reason'] : null;
  if (location?.['outcome'] === 'pass' && tier === 3 && reason)
    return { why: 'also_ok', reason };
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

  if (reviewedRule !== 'stack') {
    const detail = stack?.['detail'];
    const units =
      isObject(detail) && Array.isArray(detail['units'])
        ? detail['units']
        : null;
    const top = units ? topUnits(units) : [];
    const fits =
      stack?.['outcome'] === 'pass' &&
      units !== null &&
      units.length > 0 &&
      top.every((u) => u.covered);
    if (!fits)
      return {
        code: 'lead_stack_uncovered',
        missing: top.flatMap((u) =>
          !u.covered && u.unit !== null ? [u.unit] : [],
        ),
      };
  }
  return null;
}
