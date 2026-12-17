import type { AppStatus } from '@/lib/applications/view-state';

export const FIRST_PAGE = 20;
export const MORE_PAGE = 10;

/** Named apart from `ListScope` (lib/matches/scope.ts), which has no `posts`. */
export type PageScope = 'board' | 'indeed' | 'posts';
/** A scope a job's detail is read in: a list page, or Applications. */
export type DetailScope = PageScope | 'applications';
export type ListSort = 'recent' | 'top';
export const SORTS: readonly ListSort[] = ['recent', 'top'];
export const WINDOWS = ['24h', '7d'] as const;
export type ListName = 'matches' | 'held' | 'review' | 'disqualified' | 'junk';

export type ListParams = {
  scope: PageScope;
  list: ListName;
  window: '24h' | '7d';
  profile: string | 'all';
  source: string | 'all';
  sort: ListSort;
};

/** An Applications page's keyset cursor: the last row's decision time (the rpc's exact string) and job. */
export type AppCursor = { at: string; jobId: string };

/**
 * A keyset cursor: `k1` and `k2` stay the exact strings the rpc returned (microseconds included);
 * `tier` is the location tier the list sorts by first (9 when the list has none), then `missing`
 * (the location rank: 1 and 2 within tier 2, 3 when decided before ranks, 99 when the list has
 * no order). The name is the database column's, kept so the cursor and rpc args do not change. A
 * cursor cached before `missing` has none.
 */
export type Cursor = {
  tier: number;
  missing?: number;
  k1: string;
  k2: string;
  jobId: string;
};

export const listKey = (p: ListParams) =>
  ['list', p.scope, p.list, p.window, p.profile, p.source, p.sort] as const;

export const countsKey = (p: Omit<ListParams, 'list' | 'window' | 'sort'>) =>
  ['counts', p.scope, p.profile, p.source] as const;

export const sourcesKey = (p: Omit<ListParams, 'window' | 'source' | 'sort'>) =>
  ['sources', p.scope, p.list, p.profile] as const;

export const jobKey = (scope: DetailScope, jobId: string) =>
  ['job', scope, jobId] as const;

/**
 * The copy of a decided job's linked group that holds the user's decision (`group_decision_job`
 * of `jobId`): what a decided job's Applications link names. Any decision may change it.
 */
export const decidedJobKey = (jobId: string) => ['decidedJob', jobId] as const;

export const appsKey = (status: AppStatus) => ['apps', status] as const;

export const appCountsKey = () => ['appCounts'] as const;
/** The sending facts the posts page words its email reasons with (recent sends, Gmail, the switch). */
export const emailEnvKey = () => ['emailEnv'] as const;

/** The user's blocked email addresses (normalized), as Applications' email sections show them. */
export const blockedKey = () => ['blocked'] as const;
