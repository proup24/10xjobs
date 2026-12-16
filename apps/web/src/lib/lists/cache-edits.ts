import type {
  InfiniteData,
  QueryClient,
  QueryKey,
} from '@tanstack/react-query';
import type { AppStatus } from '@/lib/applications/view-state';
import type { MatchedJob } from '@/lib/matches/group';
import type { AppPage, DecisionRow, ListPage } from './fetch';
import type { JobDetail } from './job-detail';
import {
  appCountsKey,
  appsKey,
  countsKey,
  jobKey,
  listKey,
  SORTS,
  WINDOWS,
  type AppCursor,
  type Cursor,
  type DetailScope,
  type ListName,
  type ListParams,
  type PageScope,
} from './keys';

type Pages = InfiniteData<ListPage, Cursor | null>;
type AppPages = InfiniteData<AppPage, AppCursor | null>;
type Counts = Record<ListName, { '24h': number; '7d': number }>;
type AppCounts = Record<AppStatus, number>;

/** Writes cached data and keeps its time, so an edit never makes a read look fresher. */
const write = (qc: QueryClient, key: QueryKey, data: unknown) =>
  qc.setQueryData(key, data, {
    updatedAt: qc.getQueryState(key)?.dataUpdatedAt ?? Date.now(),
  });

const holds = (data: Pages | undefined, jobId: string) =>
  data?.pages.some(
    (pg) =>
      pg.items.some((i) => i.jobId === jobId) ||
      pg.jobs.some((j) => j.jobId === jobId),
  ) ?? false;

/** A cached infinite list whose pages hold jobs in the arrays named `F`. */
type PagesOf<F extends string> = {
  pages: (Record<F, { jobId: string }[]> & Record<string, unknown>)[];
  pageParams: unknown[];
};

const holdsIn = <F extends string>(
  data: PagesOf<F>,
  fields: readonly F[],
  jobId: string,
) =>
  data.pages.some((pg) =>
    fields.some((f) => pg[f].some((e) => e.jobId === jobId)),
  );

/**
 * Takes the job out of every page of the cached list under `key` (the page arrays named in
 * `fields`); page cursors stay, so scrolling continues where it was. Null when the list is not
 * cached or lacks the job. The returned undo puts back only this job, at its page and offset (the
 * end of that page when it got shorter; nowhere when the page is gone or the job is already
 * back); the rest of the cache is left as it is then, so a later edit or a refetch is never
 * overwritten.
 */
function takeOut<F extends string>(
  qc: QueryClient,
  key: QueryKey,
  fields: readonly F[],
  jobId: string,
): (() => void) | null {
  const data = qc.getQueryData<PagesOf<F>>(key);
  if (!data || !holdsIn(data, fields, jobId)) return null;
  const spots: {
    page: number;
    field: F;
    at: number;
    value: { jobId: string };
  }[] = [];
  data.pages.forEach((pg, page) =>
    fields.forEach((field) =>
      pg[field].forEach((value, at) => {
        if (value.jobId === jobId) spots.push({ page, field, at, value });
      }),
    ),
  );
  write(qc, key, {
    ...data,
    pages: data.pages.map((pg) => {
      const out = { ...pg };
      for (const f of fields)
        (out as Record<string, unknown>)[f] = pg[f].filter(
          (e) => e.jobId !== jobId,
        );
      return out;
    }),
  });
  return () => {
    const now = qc.getQueryData<PagesOf<F>>(key);
    if (!now || holdsIn(now, fields, jobId)) return;
    const pages = now.pages.map((pg, page) => {
      const here = spots.filter((sp) => sp.page === page);
      if (here.length === 0) return pg;
      const out = { ...pg };
      for (const f of fields) {
        const xs = [...pg[f]];
        for (const sp of here)
          if (sp.field === f)
            xs.splice(Math.min(sp.at, xs.length), 0, sp.value);
        (out as Record<string, unknown>)[f] = xs;
      }
      return out;
    });
    write(qc, key, { ...now, pages });
  };
}

const LIST_FIELDS = ['items', 'jobs'] as const;

/**
 * Takes the job out of every cached page of the list (both windows of it) and lowers the list's
 * 7d count, and its 24h count when the job counts there, by one (`takeOut`: page cursors stay).
 * The returned undo puts back only this job where it was and raises the counts by what was
 * lowered.
 */
export function removeJob(
  qc: QueryClient,
  p: ListParams,
  jobId: string,
): () => void {
  const undos: (() => void)[] = [];
  // The cached counts were read with the cached pages, so a 24h page holding the job means the
  // 24h count includes it, whatever its age is now; the 7d pages hold only jobs older than 24
  // hours, so holding it there only (neither sort's 24h page has it) means it does not count there.
  let in24h = false;
  for (const sort of SORTS) {
    for (const window of WINDOWS) {
      const key = listKey({ ...p, window, sort });
      const data = qc.getQueryData<Pages>(key);
      if (!data || !holds(data, jobId)) continue;
      if (window === '24h') in24h = true;
      const undo = takeOut(qc, key, LIST_FIELDS, jobId);
      if (undo) undos.push(undo);
    }
  }
  const cKey = countsKey(p);
  const counts = qc.getQueryData<Counts>(cKey);
  let lowered = { '24h': 0, '7d': 0 };
  if (undos.length > 0 && counts) {
    const c = counts[p.list];
    lowered = {
      '24h': in24h && c['24h'] > 0 ? 1 : 0,
      '7d': c['7d'] > 0 ? 1 : 0,
    };
    write(qc, cKey, {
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
    for (const undo of undos) undo();
    const now = qc.getQueryData<Counts>(cKey);
    if (now && (lowered['24h'] || lowered['7d'])) {
      const c = now[p.list];
      write(qc, cKey, {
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
 * The scopes a decision made in `scope` reaches: `decisionScopes`, and from Applications every
 * scope (a decided job may be a listing or a post), Applications' own detail included.
 */
const reach = (scope: DetailScope): DetailScope[] =>
  scope === 'applications'
    ? ['board', 'indeed', 'posts', 'applications']
    : decisionScopes(scope);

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
          { scope: sc, list, window: '7d', profile, source, sort: 'recent' },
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
 * (`decidedJobKey`: any decision may move it), and of Applications, the job's Applications
 * detail included (a decision anywhere changes it). Each list refetches its first page only
 * (usePagedList's `pages: 1`). With `left`, the job just left the list and its detail closes:
 * the detail is dropped from the cache instead of read again (the next open reads it fresh).
 */
export function invalidateAfterDecision(
  qc: QueryClient,
  scope: DetailScope,
  jobId: string,
  { left = false }: { left?: boolean } = {},
): Promise<void> {
  const scopes = reach(scope);
  const isJob = (k: readonly unknown[]) =>
    k.length === 3 &&
    k[0] === 'job' &&
    scopes.includes(k[1] as DetailScope) &&
    k[2] === jobId;
  if (left) qc.removeQueries({ predicate: ({ queryKey: k }) => isJob(k) });
  return qc.invalidateQueries({
    predicate: ({ queryKey: k }) =>
      ((k[0] === 'list' || k[0] === 'counts') &&
        scopes.includes(k[1] as DetailScope)) ||
      (!left && isJob(k)) ||
      (k[0] === 'job' && k[1] === 'applications' && k[2] === jobId) ||
      k[0] === 'decidedJob' ||
      k[0] === 'apps' ||
      k[0] === 'appCounts',
  });
}

/**
 * Marks the job viewed in every cached page of the lists a decision in `scope` reaches (both
 * listing scopes; every list from Applications).
 */
export function setViewed(
  qc: QueryClient,
  scope: DetailScope,
  jobId: string,
): void {
  qc.setQueriesData<Pages>(
    {
      predicate: ({ queryKey: k }) =>
        k[0] === 'list' && reach(scope).includes(k[1] as DetailScope),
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

/** The list's cached pages hold the job as a blocked-address row (Disqualified). */
export function cachedBlockedAddress(
  qc: QueryClient,
  p: ListParams,
  jobId: string,
): boolean {
  return (qc.getQueryData<Pages>(listKey(p))?.pages ?? []).some((pg) =>
    pg.items.some((i) => i.jobId === jobId && i.blockedAddress === true),
  );
}

/**
 * The job as the list's cached pages hold it (a board or Indeed list); undefined when it isn't
 * there. Its `postedAt` is the list's time for the job (the fitting place's, `fetchListPage`).
 */
export function cachedListJob(
  qc: QueryClient,
  p: ListParams,
  jobId: string,
): MatchedJob | undefined {
  for (const pg of qc.getQueryData<Pages>(listKey(p))?.pages ?? []) {
    const job = pg.jobs.find((j) => j.jobId === jobId);
    if (job) return job;
  }
  return undefined;
}

const APP_FIELDS = ['rows'] as const;

/**
 * An Applications decision changed from `before` to `after` (null: moved back to Matches), in
 * the cache at once. The same status (an edited reason) changes the row where it is. A move takes
 * the job out of its old status's cached pages (`takeOut`) and lowers that count, puts it first
 * in the new status's first page (when cached; its email badge with it) and raises that count.
 * The open job's detail is left alone: it changes once the save is done. The returned undo puts
 * back exactly this job and these counts, the rest of the cache as it is then.
 */
export function editAppJob(
  qc: QueryClient,
  before: DecisionRow,
  after: DecisionRow | null,
): () => void {
  const jobId = before.jobId;
  const from = before.status as AppStatus;
  const fromKey = appsKey(from);
  const swap = (key: QueryKey, row: DecisionRow) => {
    const data = qc.getQueryData<AppPages>(key);
    if (data)
      write(qc, key, {
        ...data,
        pages: data.pages.map((pg) => ({
          ...pg,
          rows: pg.rows.map((r) => (r.jobId === jobId ? row : r)),
        })),
      });
  };
  if (after && after.status === before.status) {
    swap(fromKey, after);
    return () => swap(fromKey, before);
  }

  const mark = qc
    .getQueryData<AppPages>(fromKey)
    ?.pages.find((pg) => pg.emails[jobId])?.emails[jobId];
  const putBack = takeOut(qc, fromKey, APP_FIELDS, jobId);
  const to = after ? (after.status as AppStatus) : null;
  let added = false;
  if (after && to) {
    const toKey = appsKey(to);
    const data = qc.getQueryData<AppPages>(toKey);
    if (
      data &&
      !data.pages.some((pg) => pg.rows.some((r) => r.jobId === jobId))
    ) {
      added = true;
      write(qc, toKey, {
        ...data,
        pages: data.pages.map((pg, i) =>
          i === 0
            ? {
                ...pg,
                rows: [after, ...pg.rows],
                emails: mark ? { ...pg.emails, [jobId]: mark } : pg.emails,
              }
            : pg,
        ),
      });
    }
  }
  const count = (by: Partial<AppCounts>) => {
    const c = qc.getQueryData<AppCounts>(appCountsKey());
    if (!c) return;
    const next = { ...c };
    for (const [s, n] of Object.entries(by) as [AppStatus, number][])
      next[s] = Math.max(0, c[s] + n);
    write(qc, appCountsKey(), next);
  };
  const lowered = (qc.getQueryData<AppCounts>(appCountsKey())?.[from] ?? 0) > 0;
  count({ ...(lowered ? { [from]: -1 } : {}), ...(to ? { [to]: 1 } : {}) });

  let undone = false;
  return () => {
    if (undone) return;
    undone = true;
    putBack?.();
    if (added && to) {
      const toKey = appsKey(to);
      const data = qc.getQueryData<AppPages>(toKey);
      if (data)
        write(qc, toKey, {
          ...data,
          pages: data.pages.map((pg) => ({
            ...pg,
            rows: pg.rows.filter((r) => r.jobId !== jobId),
          })),
        });
    }
    count({ ...(lowered ? { [from]: 1 } : {}), ...(to ? { [to]: -1 } : {}) });
  };
}

/** Sets the open job's decision in its cached Applications detail. */
export function setAppDecision(
  qc: QueryClient,
  jobId: string,
  decision: DecisionRow,
): void {
  const key = jobKey('applications', jobId);
  const data = qc.getQueryData<JobDetail>(key);
  if (data) write(qc, key, { ...data, decision });
}
