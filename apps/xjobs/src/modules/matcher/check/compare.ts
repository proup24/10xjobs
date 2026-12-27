import { isDeepStrictEqual } from 'node:util';
import type { StoredMatch } from '../repositories/matcher.repository';
import { verdictOf } from '../rules/decide';
import type { Check, RuleName } from '../rules/types';

/** A stored value that computing it again does not give. */
export interface Difference {
  jobId: string;
  /** Null: the job's facts differ. */
  profileId: string | null;
  /**
   * Two kinds are expected. `rates`: the exchange rates moved since the decision. `new_city`:
   * the job names a city that was first seen after its facts were saved.
   */
  kind: 'facts' | 'decision' | 'rates' | 'new_city';
  /** Names only, e.g. `outcome`, `rule:location`. */
  fields: string[];
}

/** The rates or new cities explain it: the stored value was right when it was saved. */
export const isExpected = ({ kind }: Difference): boolean =>
  kind === 'rates' || kind === 'new_city';

/** What is stored for a job that is in the matched set and up to date. */
export interface StoredJob {
  factsHash: string;
  factsSavedAt: Date;
  /** The facts say the job is closed: its rows are kept as they were. */
  closed: boolean;
  /** The ids of the published profiles. */
  published: string[];
  /** The job's rows, of any profile. */
  rows: StoredMatch[];
}

const FIELDS = [
  'outcome',
  'unverified',
  'review',
  'locationTier',
  'locationRank',
  'stackMissing',
] as const;

/** Reasons and times are left out: they may change without the decision changing. */
export function compareDecision(
  stored: StoredMatch,
  fresh: StoredMatch,
): Difference | null {
  const fields = FIELDS.filter(
    (f) => !isDeepStrictEqual(stored[f], fresh[f]),
  ) as string[];
  const rules = new Set([...stored.checks, ...fresh.checks].map((c) => c.rule));
  const changed = [...rules].filter(
    (rule) => ruleOf(stored, rule)?.outcome !== ruleOf(fresh, rule)?.outcome,
  );
  fields.push(...changed.map((rule) => `rule:${rule}`));
  if (fields.length === 0) return null;
  return {
    jobId: stored.jobId,
    profileId: stored.profileId,
    kind: isFromRates(stored, fresh, changed) ? 'rates' : 'decision',
    fields,
  };
}

const ruleOf = (row: StoredMatch, rule: RuleName): Check | undefined =>
  row.checks.find((c) => c.rule === rule);

/**
 * Only the outcome of the salary check differs, on the same facts, and each row's verdict
 * follows from its own checks: nothing but the rates explains it.
 */
function isFromRates(
  stored: StoredMatch,
  fresh: StoredMatch,
  changed: RuleName[],
): boolean {
  return (
    stored.factsHash === fresh.factsHash &&
    changed.length === 1 &&
    changed[0] === 'salary' &&
    ratesMoved(ruleOf(stored, 'salary'), ruleOf(fresh, 'salary')) &&
    [stored, fresh].every(({ checks, outcome, unverified, review }) =>
      isDeepStrictEqual(verdictOf(checks), { outcome, unverified, review }),
    ) &&
    (['locationTier', 'locationRank', 'stackMissing'] as const).every(
      (f) => stored[f] === fresh[f],
    )
  );
}

/**
 * Both salary checks compared the same pay with the same wish, in two currencies, and did not
 * get the same converted pay. Other inputs mean a change that did not make the row stale.
 */
function ratesMoved(
  stored: Check | undefined,
  fresh: Check | undefined,
): boolean {
  if (!stored || !fresh) return false;
  const currency = (value: unknown) =>
    (value as { currency?: string | null } | null)?.currency ?? null;
  const from = currency(fresh.jobValue);
  const to = currency(fresh.profileValue);
  const before = convertedPay(stored);
  const after = convertedPay(fresh);
  return (
    isDeepStrictEqual(stored.jobValue, fresh.jobValue) &&
    isDeepStrictEqual(stored.profileValue, fresh.profileValue) &&
    from !== null &&
    to !== null &&
    from !== to &&
    // Null: that side had no rate to convert with.
    (before === null || after === null || before !== after)
  );
}

const convertedPay = (salary: Check): number | null =>
  (salary.detail as { converted?: number } | undefined)?.converted ?? null;

/** Whether the job's facts, computed again, are other facts. */
export const factsMoved = (differences: Difference[]): boolean =>
  differences.some((d) => d.kind === 'facts' && d.fields.includes('factsHash'));

/**
 * What differs for a job whose facts moved, when only new cities explain that; else null.
 * `earlier` is computed without the cities first seen after the stored facts were saved. What
 * still differs then has another cause, so it stays.
 */
export function compareWithoutNewCities(
  jobId: string,
  stored: StoredJob,
  earlier: { factsHash: string; rows: StoredMatch[] } | null,
): Difference[] | null {
  if (earlier?.factsHash !== stored.factsHash) return null;
  return [
    { jobId, profileId: null, kind: 'new_city', fields: ['factsHash'] },
    ...compareJob(jobId, stored, earlier),
  ];
}

/** Everything that differs for one job; `fresh` is null when it cannot be computed. */
export function compareJob(
  jobId: string,
  stored: StoredJob,
  fresh: { factsHash: string; rows: StoredMatch[] } | null,
): Difference[] {
  const facts = (field: string): Difference => ({
    jobId,
    profileId: null,
    kind: 'facts',
    fields: [field],
  });
  if (!fresh) return [facts('not_computed')];
  const out: Difference[] = [];
  if (stored.factsHash !== fresh.factsHash) out.push(facts('factsHash'));
  // "fresh" is only there for an open job. With other facts, factsHash says it already.
  if (stored.closed) return out.length > 0 ? out : [facts('closed')];
  const missing = (profileId: string, field: string): Difference => ({
    jobId,
    profileId,
    kind: 'decision',
    fields: [field],
  });
  const storedRows = new Map(stored.rows.map((r) => [r.profileId, r]));
  for (const row of fresh.rows) {
    const before = storedRows.get(row.profileId);
    const difference = before
      ? compareDecision(before, row)
      : missing(row.profileId, 'stored_row_missing');
    if (difference) out.push(difference);
  }
  const computed = new Set(fresh.rows.map((r) => r.profileId));
  for (const id of stored.published)
    if (storedRows.has(id) && !computed.has(id))
      out.push(missing(id, 'computed_row_missing'));
  return out;
}
