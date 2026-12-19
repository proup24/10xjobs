import type { ExtractionDocument, Opening } from '../schema';
import type { GoldenCase, GoldenPlace, GoldenScope } from './golden';

/** Marks a golden case whose openings' scopes and time zones are checked exactly. */
export type LocationCheckLabel = {
  /** Every opening must be read `sure`. */
  requireSure: boolean;
};

export interface LocationCheckResult {
  caseId: string;
  pass: boolean;
  want: { scopes: string[]; timezones: string[] };
  got: { scopes: string[]; timezones: string[] };
  notSure: boolean;
}

type AnyPlace = GoldenPlace | Opening['scope']['places'][number];

function countryKeys(places: readonly AnyPlace[]): string[] {
  return places.flatMap((p): string[] => {
    if (p.kind === 'region') return [`region:${p.code}`];
    if (p.kind === 'country') return [`country:${p.code}`];
    if (p.kind === 'city') return [`country:${p.countryCode ?? 'null'}`];
    return [];
  });
}

/** A scope as one key: its kind, then its unique sorted places by country, joined with `|`. */
export function scopeCountryKey(scope: GoldenScope | Opening['scope']): string {
  return [scope.kind, ...[...new Set(countryKeys(scope.places))].sort()].join(
    '|',
  );
}

/** An opening whose remote scope the matcher reads: it includes `remote`, or is exactly `unstated`. */
const readsRemoteScope = (o: { arrangements: readonly string[] }): boolean =>
  o.arrangements.includes('remote') ||
  (o.arrangements.length === 1 && o.arrangements[0] === 'unstated');

/**
 * The distinct scope keys of the openings that carry a remote scope, sorted.
 * A set, so one opening for office and remote or two, and two remote openings
 * with one scope or one, read the same.
 */
const scopeSet = (
  openings: readonly {
    arrangements: readonly string[];
    scope: GoldenScope | Opening['scope'];
  }[],
): string[] =>
  [
    ...new Set(
      openings.filter(readsRemoteScope).map((o) => scopeCountryKey(o.scope)),
    ),
  ].sort();

const zoneKeys = (
  openings: readonly {
    timezones?: readonly { fromUtc: number; toUtc: number }[];
  }[],
): string[] =>
  [
    ...new Set(
      openings.flatMap((o) =>
        (o.timezones ?? []).map((t) => `${t.fromUtc}..${t.toUtc}`),
      ),
    ),
  ].sort();

const same = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * The remote scopes (a set, by country) and time zones of the openings against a
 * marked case; null when unmarked. Office-only openings' scopes are ignored.
 */
export function checkLocation(
  doc: ExtractionDocument,
  c: GoldenCase,
): LocationCheckResult | null {
  if (!c.locationCheck) return null;
  const openings = c.expected.openings ?? [];
  const want = {
    scopes: scopeSet(openings),
    timezones: zoneKeys(openings),
  };
  const got = {
    scopes: scopeSet(doc.openings),
    timezones: zoneKeys(doc.openings),
  };
  const notSure =
    c.locationCheck.requireSure &&
    doc.openings.some((o) => o.confidence !== 'sure');
  return {
    caseId: c.id,
    pass:
      same(want.scopes, got.scopes) &&
      same(want.timezones, got.timezones) &&
      !notSure,
    want,
    got,
    notSure,
  };
}

/** The result for a marked case whose role was never extracted: a failure with nothing read. */
export function missedLocation(c: GoldenCase): LocationCheckResult | null {
  if (!c.locationCheck) return null;
  const openings = c.expected.openings ?? [];
  return {
    caseId: c.id,
    pass: false,
    want: { scopes: scopeSet(openings), timezones: zoneKeys(openings) },
    got: { scopes: [], timezones: [] },
    notSure: false,
  };
}
