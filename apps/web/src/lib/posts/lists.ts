import { normalizeAddress } from '@xjobs/email';
import type { MatchRow } from '@/lib/matches/group';
import type { PostDetails } from './load';

function firstFailed(checks: unknown): string | null {
  if (!Array.isArray(checks)) return null;
  for (const c of checks)
    if (
      c &&
      typeof c === 'object' &&
      !Array.isArray(c) &&
      c.outcome === 'fail' &&
      typeof c.reason === 'string'
    )
      return c.reason;
  return null;
}

/** Each full row's first failed check reason, by job then profile (rows with none left out). */
export function failedReasons(
  rows: MatchRow[],
): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const r of rows) {
    const reason = firstFailed(r.checks);
    if (reason === null) continue;
    (out[r.jobId] ??= {})[r.profileId] ??= reason;
  }
  return out;
}

/** A job's reason for the picked profile, else its first profile's; null for none. */
export function pickFailedReason(
  byProfile: Record<string, string> | undefined,
  profileId: string | 'all',
): string | null {
  if (!byProfile) return null;
  return byProfile[profileId] ?? Object.values(byProfile)[0] ?? null;
}

const asObj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

/**
 * A full row cut back to what a list row carries (no checks, description or conflicts; facts
 * with only the arrangement and the openings' arrangements), so a list read in full for its
 * failed checks doesn't ship them to the client.
 */
export function toListRow(row: MatchRow): MatchRow {
  const f = asObj(row.facts);
  const facts = f
    ? {
        arrangement: f.arrangement ?? null,
        openings: Array.isArray(f.openings)
          ? f.openings.map((o) => ({
              arrangements: asObj(o)?.arrangements ?? [],
            }))
          : [],
      }
    : null;
  return {
    ...row,
    checks: null,
    descriptionText: null,
    conflicts: null,
    facts,
  } as unknown as MatchRow;
}

/**
 * Where approving a Review role sends it: Held when it has an email address and a hiring
 * verdict (sure: the email goes out; unsure: it waits for the user's say), else Matches. The
 * web can't see blocked addresses, so a blocked one still reads as Held.
 */
export function reviewDestination(
  details: PostDetails | null,
): 'held_sure' | 'held_unsure' | 'matches' {
  const how = asObj(details?.howToApply);
  const verdict = asObj(details?.verdict);
  const email = typeof how?.email === 'string' ? how.email : null;
  if (!email || normalizeAddress(email) === null) return 'matches';
  if (verdict?.value !== 'hiring') return 'matches';
  return verdict.confidence === 'sure' ? 'held_sure' : 'held_unsure';
}
