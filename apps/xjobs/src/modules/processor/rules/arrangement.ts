import type { Fact, Opening } from '../schema';

/** From least to most flexible: the first one any opening offers is the job's. */
const LEAST_FLEXIBLE_FIRST = ['onsite', 'hybrid', 'remote'] as const;

/**
 * The job's overall arrangement, computed from its openings: the least
 * flexible arrangement any opening offers. Quote and confidence come from the
 * first opening that offers it; `unstated` (sure, no quote) when none states one.
 */
export function deriveArrangement(
  openings: readonly Opening[],
  model: string,
): Fact<string> {
  const stated = openings.flatMap((o) =>
    o.arrangements.filter((a) => a !== 'unstated'),
  );
  const value =
    LEAST_FLEXIBLE_FIRST.find((a) => stated.includes(a)) ??
    stated[0] ??
    'unstated';
  const source =
    value === 'unstated'
      ? undefined
      : openings.find((o) => o.arrangements.includes(value));
  return {
    value,
    quote: source?.quote ?? '',
    confidence: source?.confidence ?? 'sure',
    decidedBy: 'generator',
    score: null,
    model,
  };
}
