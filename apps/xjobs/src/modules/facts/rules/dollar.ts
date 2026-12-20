import type { FactOpening } from '../schema/facts';
import { ISO_4217 } from './currency';

/** A letter run directly before `$`: US$, C$, CA$, A$, AU$, NZ$, S$, HK$, MX$. */
const PREFIXED_DOLLAR = /\p{L}\$/u;
const CODE_WORD = /\b[A-Za-z]{3}\b/g;

/**
 * True when the quote holds a `$` and no currency marker: no ISO 4217 code as a
 * whole word and no letters directly before a `$`. Such a "$" says nothing about
 * which dollar it is.
 */
export function hasBareDollar(quote: string): boolean {
  if (!quote.includes('$')) return false;
  if (PREFIXED_DOLLAR.test(quote)) return false;
  for (const word of quote.match(CODE_WORD) ?? [])
    if (ISO_4217.has(word.toUpperCase())) return false;
  return true;
}

/**
 * True when the openings name at least one place (their `places`,
 * `scope.places` and `listedPlaces`) and none is in the US: a US country or a city with country
 * code US. A region is a place that is not in the US.
 */
export function namesPlaceOutsideUsOnly(openings: FactOpening[]): boolean {
  const places = openings.flatMap((o) => [
    ...o.places,
    ...o.scope.places,
    ...(o.listedPlaces ?? []),
  ]);
  const named = places.filter((p) => p.kind !== 'worldwide');
  if (named.length === 0) return false;
  return !named.some(
    (p) =>
      (p.kind === 'country' && p.code.toUpperCase() === 'US') ||
      (p.kind === 'city' && p.countryCode?.toUpperCase() === 'US'),
  );
}
