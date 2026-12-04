import type {
  InfiniteData,
  QueryClient,
  QueryKey,
} from '@tanstack/react-query';
import type { ListPage } from './fetch';
import {
  countsKey,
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

/** Where a removed job sat: its page, which array, its offset there, and the entry itself. */
type Spot =
  | {
      page: number;
      field: 'items';
      at: number;
      value: ListPage['items'][number];
    }
  | {
      page: number;
      field: 'jobs';
      at: number;
      value: ListPage['jobs'][number];
    };

/**
 * Takes the job out of every cached page of the list (both windows of it) and lowers the list's
 * 7d count, and its 24h count when the job counts there, by one. Page cursors stay, so scrolling
 * continues where it was. The returned undo puts back only this job, at its page and offset (the
 * end of that page when it got shorter; nowhere when the page is gone or the job is already
 * back), and raises the counts by what was lowered. The rest of the cache is left as it is then,
 * so a later removal or a refetch is never overwritten.
 */
export function removeJob(
  qc: QueryClient,
  p: ListParams,
  jobId: string,
): () => void {
  // Data written here keeps its time, so an edit never makes a list look fresher.
  const write = (key: QueryKey, data: unknown) =>
    qc.setQueryData(key, data, {
      updatedAt: qc.getQueryState(key)?.dataUpdatedAt ?? Date.now(),
    });

  const removed: { key: QueryKey; spots: Spot[] }[] = [];
  let in24h = false;
  for (const window of ['24h', '7d'] as const) {
    const key = listKey({ ...p, window });
    const data = qc.getQueryData<Pages>(key);
    if (!data || !holds(data, jobId)) continue;
    if (window === '24h') in24h = true;
    const spots: Spot[] = [];
    data.pages.forEach((pg, page) => {
      const t = windowTime(pg, p.list, jobId);
      if (!Number.isNaN(t) && Date.now() - t <= DAY_MS) in24h = true;
      pg.items.forEach((value, at) => {
        if (value.jobId === jobId)
          spots.push({ page, field: 'items', at, value });
      });
      pg.jobs.forEach((value, at) => {
        if (value.jobId === jobId)
          spots.push({ page, field: 'jobs', at, value });
      });
    });
    removed.push({ key, spots });
    write(key, {
      ...data,
      pages: data.pages.map((pg) => ({
        ...pg,
        items: pg.items.filter((i) => i.jobId !== jobId),
        jobs: pg.jobs.filter((j) => j.jobId !== jobId),
      })),
    });
  }

  const cKey = countsKey(p);
  const counts = qc.getQueryData<Counts>(cKey);
  let lowered = { '24h': 0, '7d': 0 };
  if (removed.length > 0 && counts) {
    const c = counts[p.list];
    lowered = {
      '24h': in24h && c['24h'] > 0 ? 1 : 0,
      '7d': c['7d'] > 0 ? 1 : 0,
    };
    write(cKey, {
      ...counts,
      [p.list]: {
        '24h': c['24h'] - lowered['24h'],
        '7d': c['7d'] - lowered['7d'],
      },
    });
  }

  let undone = false;
  return () => {
    if (undone) return;
    undone = true;
    for (const { key, spots } of removed) {
      const data = qc.getQueryData<Pages>(key);
      if (!data || holds(data, jobId)) continue;
      const pages = data.pages.map((pg, page) => {
        const here = spots.filter((s) => s.page === page);
        if (here.length === 0) return pg;
        const items = [...pg.items];
        const jobs = [...pg.jobs];
        for (const s of here) {
          if (s.field === 'items')
            items.splice(Math.min(s.at, items.length), 0, s.value);
          else jobs.splice(Math.min(s.at, jobs.length), 0, s.value);
        }
        return { ...pg, items, jobs };
      });
      write(key, { ...data, pages });
    }
    const now = qc.getQueryData<Counts>(cKey);
    if (now && (lowered['24h'] || lowered['7d'])) {
      const c = now[p.list];
      write(cKey, {
        ...now,
        [p.list]: {
          '24h': c['24h'] + lowered['24h'],
          '7d': c['7d'] + lowered['7d'],
        },
      });
    }
  };
}

/**
 * The scopes a decision on `scope` reaches. A job can be listed on `/` and `/indeed` both, so a
 * decision there edits both; the posts page is its own.
 */
export const decisionScopes = (scope: PageScope): PageScope[] =>
  scope === 'posts' ? ['posts'] : ['board', 'indeed'];

/**
 * Takes the job out of every cached list of the scope (and, for a listing scope, the other
 * listing scope) named in `lists`, whatever its window,
 * profile or source, with their counts (`removeJob` per list, profile and source). For a move
 * between lists (a rescue leaves Junk or Disqualified, an undo leaves Matches) and for a job
 * decision, which is per job, so every profile's list loses it: the following invalidation
 * refetches page one only, so a job on a later page would otherwise stay listed. The returned
 * undo runs each `removeJob` undo, so it puts the job back in every list it left.
 */
export function dropJob(
  qc: QueryClient,
  scope: PageScope,
  jobId: string,
  lists: ListName[],
): () => void {
  const seen = new Set<string>();
  const undos: (() => void)[] = [];
  for (const sc of decisionScopes(scope)) {
    for (const q of qc.getQueryCache().findAll({ queryKey: ['list', sc] })) {
      const [, , list, , profile, source] = q.queryKey as ReturnType<
        typeof listKey
      >;
      if (!lists.includes(list)) continue;
      const id = `${sc}|${list}|${profile}|${source}`;
      if (seen.has(id)) continue;
      seen.add(id);
      undos.push(
        removeJob(
          qc,
          { scope: sc, list, window: '7d', profile, source },
          jobId,
        ),
      );
    }
  }
  return () => {
    for (const undo of undos) undo();
  };
}

/**
 * After a decision: one invalidation of the scope's lists, counts and the job's detail (for a
 * listing scope, those of both listing scopes), of every decided job's group copy
 * (`decidedJobKey`: any decision may move it), and of Applications. Each list refetches its
 * first page only (usePagedList's `pages: 1`). With `left`, the job just left the list and its detail closes: the detail is dropped from the cache
 * instead of read again (the next open reads it fresh).
 */
export function invalidateAfterDecision(
  qc: QueryClient,
  scope: PageScope,
  jobId: string,
  { left = false }: { left?: boolean } = {},
): Promise<void> {
  const scopes = decisionScopes(scope);
  const isJob = (k: readonly unknown[]) =>
    k.length === 3 &&
    k[0] === 'job' &&
    scopes.includes(k[1] as PageScope) &&
    k[2] === jobId;
  if (left) qc.removeQueries({ predicate: ({ queryKey: k }) => isJob(k) });
  return qc.invalidateQueries({
    predicate: ({ queryKey: k }) =>
      ((k[0] === 'list' || k[0] === 'counts') &&
        scopes.includes(k[1] as PageScope)) ||
      (!left && isJob(k)) ||
      k[0] === 'decidedJob' ||
      k[0] === 'apps' ||
      k[0] === 'appCounts',
  });
}

/** Marks the job viewed in every cached page of the scope's lists (both listing scopes). */
export function setViewed(
  qc: QueryClient,
  scope: PageScope,
  jobId: string,
): void {
  qc.setQueriesData<Pages>(
    {
      predicate: ({ queryKey: k }) =>
        k[0] === 'list' && decisionScopes(scope).includes(k[1] as PageScope),
    },
    (data) => {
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
    },
  );
}

/** The job ids of a list as its cached pages hold them now, in order (the next job to open). */
export function cachedJobIds(qc: QueryClient, p: ListParams): string[] {
  return (qc.getQueryData<Pages>(listKey(p))?.pages ?? []).flatMap((pg) => [
    ...pg.items.map((i) => i.jobId),
    ...pg.jobs.map((j) => j.jobId),
  ]);
}
