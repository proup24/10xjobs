import type {
  InfiniteData,
  QueryClient,
  QueryKey,
} from '@tanstack/react-query';
import type { ListPage } from './fetch';
import {
  countsKey,
  jobKey,
  listKey,
  type Cursor,
  type ListName,
  type ListParams,
  type PageScope,
} from './keys';

type Pages = InfiniteData<ListPage, Cursor | null>;
type Counts = Record<ListName, { '24h': number; '7d': number }>;

const DAY_MS = 24 * 3600_000;

/** The time the list's 24h window reads: first seen on Junk, effective posted time elsewhere. */
function windowTime(page: ListPage, list: ListName, jobId: string) {
  const item = page.items.find((i) => i.jobId === jobId);
  if (item)
    return (list === 'junk' ? item.firstSeenAt : item.postedAt).getTime();
  const job = page.jobs.find((j) => j.jobId === jobId);
  return job ? job.postedAt.getTime() : NaN;
}

const holds = (data: Pages | undefined, jobId: string) =>
  data?.pages.some(
    (pg) =>
      pg.items.some((i) => i.jobId === jobId) ||
      pg.jobs.some((j) => j.jobId === jobId),
  ) ?? false;

/**
 * Takes the job out of every cached page of the list (both windows of it) and lowers the list's
 * 7d count, and its 24h count when the job counts there, by one. Page cursors stay, so scrolling
 * continues where it was. The returned undo puts back the pages and counts exactly as they were.
 */
export function removeJob(
  qc: QueryClient,
  p: ListParams,
  jobId: string,
): () => void {
  const saved: [QueryKey, unknown, number][] = [];
  const keep = (key: QueryKey) => {
    const state = qc.getQueryState(key);
    saved.push([key, state?.data, state?.dataUpdatedAt ?? 0]);
  };
  const write = (key: QueryKey, data: unknown, updatedAt: number) =>
    qc.setQueryData(key, data, { updatedAt });

  let in24h = false;
  let found = false;
  for (const window of ['24h', '7d'] as const) {
    const key = listKey({ ...p, window });
    const data = qc.getQueryData<Pages>(key);
    if (!data || !holds(data, jobId)) continue;
    found = true;
    if (window === '24h') in24h = true;
    for (const pg of data.pages) {
      const t = windowTime(pg, p.list, jobId);
      if (!Number.isNaN(t) && Date.now() - t <= DAY_MS) in24h = true;
    }
    keep(key);
    write(
      key,
      {
        ...data,
        pages: data.pages.map((pg) => ({
          ...pg,
          items: pg.items.filter((i) => i.jobId !== jobId),
          jobs: pg.jobs.filter((j) => j.jobId !== jobId),
        })),
      },
      qc.getQueryState(key)?.dataUpdatedAt ?? Date.now(),
    );
  }

  const cKey = countsKey(p);
  const counts = qc.getQueryData<Counts>(cKey);
  if (found && counts) {
    keep(cKey);
    const c = counts[p.list];
    write(
      cKey,
      {
        ...counts,
        [p.list]: {
          '24h': in24h ? Math.max(0, c['24h'] - 1) : c['24h'],
          '7d': Math.max(0, c['7d'] - 1),
        },
      },
      qc.getQueryState(cKey)?.dataUpdatedAt ?? Date.now(),
    );
  }

  return () => {
    for (const [key, data, updatedAt] of saved)
      if (data !== undefined) write(key, data, updatedAt);
  };
}

/**
 * After a decision: one invalidation of the scope's lists, counts and the job's detail, and of
 * Applications. Each list refetches its first page only (usePagedList's `pages: 1`).
 */
export function invalidateAfterDecision(
  qc: QueryClient,
  scope: PageScope,
  jobId: string,
): Promise<void> {
  const job = jobKey(scope, jobId);
  return qc.invalidateQueries({
    predicate: ({ queryKey: k }) =>
      ((k[0] === 'list' || k[0] === 'counts') && k[1] === scope) ||
      (k.length === job.length && job.every((part, i) => k[i] === part)) ||
      k[0] === 'apps' ||
      k[0] === 'appCounts',
  });
}

/** Marks the job viewed in every cached page of the scope's lists. */
export function setViewed(
  qc: QueryClient,
  scope: PageScope,
  jobId: string,
): void {
  qc.setQueriesData<Pages>({ queryKey: ['list', scope] }, (data) => {
    if (!data || !holds(data, jobId)) return data;
    return {
      ...data,
      pages: data.pages.map((pg) => ({
        ...pg,
        items: pg.items.map((i) =>
          i.jobId === jobId && i.job && !i.job.viewed
            ? { ...i, job: { ...i.job, viewed: true } }
            : i,
        ),
        jobs: pg.jobs.map((j) =>
          j.jobId === jobId && !j.viewed ? { ...j, viewed: true } : j,
        ),
      })),
    };
  });
}
