import { isDeepStrictEqual } from 'node:util';
import type { StoredMatch } from '../repositories/matcher.repository';
import { verdictOf } from '../rules/decide';
import type { Check, RuleName } from '../rules/types';

/** A stored value that computing it again does not give. */
export interface Difference {
  jobId: string;
  /** Null: the job's facts differ. */
  profileId: string | null;
  /** `rates`: the exchange rates moved since the decision, which is expected. */
  kind: 'facts' | 'decision' | 'rates';
  /** Names only, e.g. `outcome`, `rule:location`. */
  fields: string[];
}

/** What is stored for a job that is in the matched set and up to date. */
export interface StoredJob {
  factsHash: string;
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
 * Only the outcome of a salary check that converts between currencies differs, on the same
 * facts, and each row's verdict follows from its own checks: nothing but the rates explains it.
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
    convertsCurrency(ruleOf(fresh, 'salary')) &&
    [stored, fresh].every(({ checks, outcome, unverified, review }) =>
      isDeepStrictEqual(verdictOf(checks), { outcome, unverified, review }),
    ) &&
    (['locationTier', 'locationRank', 'stackMissing'] as const).every(
      (f) => stored[f] === fresh[f],
    )
  );
}

function convertsCurrency(salary: Check | undefined): boolean {
  const currency = (value: unknown) =>
    (value as { currency?: string | null } | null)?.currency ?? null;
  const from = currency(salary?.jobValue);
  const to = currency(salary?.profileValue);
  return from !== null && to !== null && from !== to;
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
  if (stored.closed) return out;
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
