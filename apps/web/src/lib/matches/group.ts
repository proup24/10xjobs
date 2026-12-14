import type { Database } from '@xjobs/database/types';
import { missingUnits } from './facts';
import { effectivePostedAt } from './freshness';

export type MatchRow =
  Database['public']['Functions']['match_details']['Returns'][number];

export type MatchedJob = {
  jobId: string;
  /** One per profile that matched. */
  rows: MatchRow[];
  /** Effective posted time. */
  postedAt: Date;
  postedExact: boolean;
  channels: string[];
  viewed: boolean;
  /** The fewest technologies missing in any matched profile; null when none has a count. */
  fewestMissing: number | null;
  /** The missing units (tech codes or raw text) of the profile with the fewest missing. */
  missingUnits: string[];
  unverified: boolean;
  /**
   * The location check's reason, for a job on location tier 2 or 3 (what the user may still be
   * asked, or what was not recognised). Set from the list page; null on tier 1 or no tier.
   */
  tierLabel?: string | null;
};

export type Tab = '24h' | '7d';

/**
 * Only the rows of published profiles. A draft profile is not live, so its leftover rows
 * (from before it went back to draft) never show, in "All profiles" or in any count.
 */
export function publishedRows(
  rows: MatchRow[],
  profiles: { id: string; state: 'draft' | 'published' }[],
): MatchRow[] {
  const published = new Set(
    profiles.filter((p) => p.state === 'published').map((p) => p.id),
  );
  return rows.filter((r) => published.has(r.profileId));
}

/**
 * Rows to one job each; newest posted first, then by job id. Closed jobs are dropped
 * unless `keepClosed` (a decided job's detail still shows once it has closed).
 */
export function groupByJob(
  rows: MatchRow[],
  { keepClosed = false }: { keepClosed?: boolean } = {},
): MatchedJob[] {
  const byJob = new Map<string, MatchRow[]>();
  for (const row of rows) {
    if (row.closed && !keepClosed) continue;
    const list = byJob.get(row.jobId);
    if (list) list.push(row);
    else byJob.set(row.jobId, [row]);
  }
  const jobs: MatchedJob[] = [];
  for (const [jobId, list] of byJob) {
    // The job's columns are the same on every row; the first stands for them.
    const first = list[0];
    const { at, exact } = effectivePostedAt(first);
    // The row with the fewest missing stands for the card; a stack fail (null) comes last.
    const best = list.reduce((a, r) =>
      (r.stackMissing ?? Infinity) < (a.stackMissing ?? Infinity) ? r : a,
    );
    jobs.push({
      jobId,
      rows: list,
      postedAt: at,
      postedExact: exact,
      channels: first.channels ?? [],
      viewed: first.viewedAt != null,
      fewestMissing: best.stackMissing ?? null,
      missingUnits: missingUnits(best.checks),
      unverified: list.some((r) => r.unverified),
    });
  }
  return jobs.sort(
    (a, b) =>
      b.postedAt.getTime() - a.postedAt.getTime() ||
      (a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0),
  );
}
