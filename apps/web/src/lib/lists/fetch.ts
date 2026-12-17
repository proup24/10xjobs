import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
import { loadEmailMarks, type EmailMark } from '@/lib/applications/emails';
import {
  APP_STATUSES,
  isAppStatus,
  type AppStatus,
} from '@/lib/applications/view-state';
import { groupByJob, type MatchedJob } from '@/lib/matches/group';
import { CHANNEL_LABELS } from '@/lib/matches/sources';
import {
  groupJunk,
  loadPostExtras,
  matchedJobItems,
  rescueItems,
  type PostExtras,
  type PostListItem,
} from '@/lib/posts/load';
import { failedReasons, toListRow } from '@/lib/posts/lists';
import { loadError } from '@/lib/setup/load';
import {
  FIRST_PAGE,
  MORE_PAGE,
  type AppCursor,
  type Cursor,
  type ListName,
  type ListParams,
} from './keys';

type Client = SupabaseClient<Database>;

export type ListPage = {
  /** Posts lists. */
  items: PostListItem[];
  /** Board and Indeed lists. */
  jobs: MatchedJob[];
  extras: Record<string, PostExtras>;
  failedReasons: Record<string, Record<string, string>>;
  /** Null when the page came back short: the list has no more. */
  next: Cursor | null;
};

const DAY_MS = 24 * 3600_000;
const OUTCOME = {
  matches: 'qualified',
  held: 'qualified',
  review: 'review',
  disqualified: 'rejected',
} as const;

/** Reads one match_details call; the generated args type has no null, the function takes it. */
async function details(
  supabase: Client,
  ids: string[],
  o: { outcome: string | null; full: boolean; kind: string },
) {
  if (ids.length === 0) return [];
  const r = await supabase.rpc('match_details', {
    p_job_ids: ids,
    p_since: null as unknown as string,
    p_details: o.full,
    p_outcome: o.outcome as string,
    p_kind: o.kind,
  });
  if (r.error) throw loadError('matches read', r.error);
  return r.data ?? [];
}

/** One keyset page of a list, assembled in the page's order with today's mappers. */
export async function fetchListPage(
  supabase: Client,
  p: ListParams,
  after: Cursor | null,
): Promise<ListPage> {
  const limit = after ? MORE_PAGE : FIRST_PAGE;
  const page = await supabase.rpc('match_list_page', {
    p_scope: p.scope,
    p_list: p.list,
    p_window: p.window,
    // The web deploys before the database migrates: only Top sends the argument.
    ...(p.sort === 'top' ? { p_sort: 'top' } : {}),
    // NULL means all; the string 'all' would silently match nothing.
    p_profile_id: (p.profile === 'all' ? null : p.profile) as string,
    p_source: (p.source === 'all' ? null : p.source) as string,
    // Only a cursor from a tiered page sends the tier: the first page then also reads a
    // database still on the function without p_after_tier (the web deploys first).
    ...(typeof after?.tier === 'number' ? { p_after_tier: after.tier } : {}),
    // The list orders by (tier, missing), where missing is the location rank (3 decided before
    // ranks, 99 no order): the page after a row needs both.
    ...(typeof after?.tier === 'number' && typeof after.missing === 'number'
      ? { p_after_missing: after.missing }
      : {}),
    p_after_k1: (after?.k1 ?? null) as string,
    p_after_k2: (after?.k2 ?? null) as string,
    p_after_job: (after?.jobId ?? null) as string,
    p_limit: limit,
  });
  if (page.error) throw loadError('list page read', page.error);
  const rows = page.data ?? [];
  const last = rows[rows.length - 1];
  const next: Cursor | null =
    rows.length < limit || !last
      ? null
      : {
          tier: last.tier,
          missing: last.missing,
          k1: last.k1,
          k2: last.k2,
          jobId: last.jobId,
        };
  const empty: ListPage = {
    items: [],
    jobs: [],
    extras: {},
    failedReasons: {},
    next,
  };
  if (rows.length === 0) return empty;

  const ids = rows.map((r) => r.jobId);
  const inOrder = <T extends { jobId: string }>(xs: T[]): T[] => {
    const by = new Map(xs.map((x) => [x.jobId, x]));
    return ids.flatMap((id) => by.get(id) ?? []);
  };

  // The card's location label, from the page's keys (the list read has no checks): the
  // reason of a job on location tier 2 or 3 only. Under the Recent sort every row has tier 9 and the
  // database returns a reason only for the real tiers 2 and 3, so a 9 keeps its reason too (a 9
  // from the Top sort or an old database has none).
  const labels = new Map(
    rows.map((r) => [
      r.jobId,
      r.tier === 2 || r.tier === 3 || r.tier === 9
        ? (r.tierReason ?? null)
        : null,
    ]),
  );
  const withLabel = (j: MatchedJob): MatchedJob => ({
    ...j,
    tierLabel: labels.get(j.jobId) ?? null,
  });

  // A job posted in several places is timed, per profile, by its earliest place that fits
  // (match_list_keys: k2 is, over the listed rows, the match's placePostedAt, else the job's
  // effective posted time; under All profiles the latest row's). A k2 other than the job's own time is such a place's
  // posted time, which is exact; so "New" and the card's age read it.
  const posted = new Map(rows.map((r) => [r.jobId, r.k2]));
  const placeTimed = (j: MatchedJob): MatchedJob => {
    const k2 = posted.get(j.jobId);
    if (!k2) return j;
    const at = new Date(k2);
    return Number.isNaN(at.getTime()) || at.getTime() === j.postedAt.getTime()
      ? j
      : { ...j, postedAt: at, postedExact: true };
  };

  if (p.scope !== 'posts') {
    const outcome = p.list === 'review' ? 'review' : 'qualified';
    const matchRows = await details(supabase, ids, {
      outcome,
      full: false,
      kind: 'job',
    });
    const jobs = inOrder(groupByJob(matchRows)).map(withLabel).map(placeTimed);
    return { ...empty, jobs };
  }

  const kind = 'post_role';
  if (p.list === 'junk') {
    const since = new Date(Date.now() - 8 * DAY_MS).toISOString();
    // PostgREST filters the function's rows: only this page's jobs travel, and none is lost to
    // the server's row cap.
    const [junk, extras] = await Promise.all([
      supabase.rpc('post_junk_list', { p_since: since }).in('jobId', ids),
      loadPostExtras(supabase, ids),
    ]);
    if (junk.error) throw loadError('post junk read', junk.error);
    return {
      ...empty,
      items: inOrder(groupJunk(junk.data ?? [])),
      extras: Object.fromEntries(extras),
    };
  }

  const list: Exclude<ListName, 'junk'> = p.list;
  // Rescues (Matches only) read every outcome of their match rows, as the page does today.
  const rescueIds = rows.filter((r) => r.rescueOrigin).map((r) => r.jobId);
  const plainIds = rows.filter((r) => !r.rescueOrigin).map((r) => r.jobId);
  const full = list === 'disqualified';
  // A Disqualified row there only for its blocked contact address has no rejected match row:
  // its rows are the qualified ones.
  const blockedIds = new Set(
    rows.filter((r) => r.blockedAddress && !r.rescueOrigin).map((r) => r.jobId),
  );
  const [plainRows, blockedRows, rescueRows, rescueList, extras] =
    await Promise.all([
      details(
        supabase,
        plainIds.filter((id) => !blockedIds.has(id)),
        { outcome: OUTCOME[list], full, kind },
      ),
      details(
        supabase,
        plainIds.filter((id) => blockedIds.has(id)),
        { outcome: 'qualified', full, kind },
      ),
      details(supabase, rescueIds, { outcome: null, full: false, kind }),
      rescueIds.length
        ? supabase.rpc('post_rescue_list')
        : Promise.resolve({ data: [], error: null }),
      loadPostExtras(supabase, ids),
    ]);
  if (rescueList.error) throw loadError('post rescues read', rescueList.error);

  const byJob = new Map<string, PostListItem>();
  const shown = [...plainRows, ...blockedRows];
  for (const item of matchedJobItems(
    groupByJob(full ? shown.map(toListRow) : shown),
  ))
    byJob.set(
      item.jobId,
      blockedIds.has(item.jobId) ? { ...item, blockedAddress: true } : item,
    );

  // A rescue shows its match rows when it has them, else the rescue row alone; the page's
  // profileIds are the merge of the two, which the browser cannot recompute.
  const rescueMatched = new Map(
    matchedJobItems(groupByJob(rescueRows)).map((i) => [i.jobId, i]),
  );
  const rescueOnly = new Map(
    rescueItems(rescueList.data ?? []).map((i) => [i.jobId, i]),
  );
  for (const r of rows) {
    if (!r.rescueOrigin) continue;
    const base = rescueMatched.get(r.jobId) ?? rescueOnly.get(r.jobId);
    if (!base) continue;
    byJob.set(r.jobId, {
      ...base,
      profileIds: r.profileIds ?? [],
      rescueOrigin: r.rescueOrigin,
    });
  }

  return {
    ...empty,
    items: inOrder([...byJob.values()]).map((i) =>
      i.job ? { ...i, job: withLabel(i.job) } : i,
    ),
    extras: Object.fromEntries(extras),
    failedReasons: full ? failedReasons(plainRows) : {},
  };
}

/** The 7-day count and 24h count of every list of the scope; a list it lacks is zero. */
export async function fetchCounts(
  supabase: Client,
  p: Omit<ListParams, 'list' | 'window'>,
): Promise<Record<ListName, { '24h': number; '7d': number }>> {
  const r = await supabase.rpc('match_list_counts', {
    p_scope: p.scope,
    p_profile_id: (p.profile === 'all' ? null : p.profile) as string,
    p_source: (p.source === 'all' ? null : p.source) as string,
  });
  if (r.error) throw loadError('list counts read', r.error);
  const out: Record<ListName, { '24h': number; '7d': number }> = {
    matches: { '24h': 0, '7d': 0 },
    held: { '24h': 0, '7d': 0 },
    review: { '24h': 0, '7d': 0 },
    disqualified: { '24h': 0, '7d': 0 },
    junk: { '24h': 0, '7d': 0 },
  };
  for (const c of r.data ?? [])
    if (c.list in out)
      out[c.list as ListName] = { '24h': c.count24h, '7d': c.count7d };
  return out;
}

/** The channels present in a list, labelled, in label order. */
export async function fetchSources(
  supabase: Client,
  p: Omit<ListParams, 'window' | 'source'>,
): Promise<{ value: string; label: string }[]> {
  const r = await supabase.rpc('match_list_sources', {
    p_scope: p.scope,
    p_list: p.list,
    p_profile_id: (p.profile === 'all' ? null : p.profile) as string,
  });
  if (r.error) throw loadError('list sources read', r.error);
  return (r.data ?? [])
    .map((s) => ({
      value: s.source,
      label: CHANNEL_LABELS[s.source] ?? s.source,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** One decision on the Applications page, as `job_decision_page` returns it. */
export type DecisionRow =
  Database['public']['Functions']['job_decision_page']['Returns'][number];

export type AppPage = {
  rows: DecisionRow[];
  /** Which of the page's jobs have a sent (or maybe-sent) email: the list badges. */
  emails: Record<string, EmailMark>;
  /** Null when the page came back short: the status has no more. */
  next: AppCursor | null;
};

/**
 * One keyset page of an Applications status, newest decision first (then job id), with the
 * email badges of its jobs only. The jobs are read through the decisions, so a job stays listed
 * after its match is gone.
 */
export async function fetchAppsPage(
  supabase: Client,
  status: AppStatus,
  after: AppCursor | null,
): Promise<AppPage> {
  const limit = after ? MORE_PAGE : FIRST_PAGE;
  const r = await supabase.rpc('job_decision_page', {
    p_status: status,
    p_after_at: (after?.at ?? null) as string,
    p_after_job: (after?.jobId ?? null) as string,
    p_limit: limit,
  });
  if (r.error) throw loadError('decisions page read', r.error);
  const rows = r.data ?? [];
  const last = rows[rows.length - 1];
  const next =
    rows.length < limit || !last
      ? null
      : { at: last.decidedAt, jobId: last.jobId };
  const marks = await loadEmailMarks(
    supabase,
    rows.map((d) => d.jobId),
  );
  return { rows, emails: Object.fromEntries(marks), next };
}

/** How many decisions each Applications status holds; a status with none is zero. */
export async function fetchAppCounts(
  supabase: Client,
): Promise<Record<AppStatus, number>> {
  const r = await supabase.rpc('job_decision_counts');
  if (r.error) throw loadError('decision counts read', r.error);
  const out = Object.fromEntries(APP_STATUSES.map((s) => [s, 0])) as Record<
    AppStatus,
    number
  >;
  for (const c of r.data ?? [])
    if (isAppStatus(c.status)) out[c.status] = c.count;
  return out;
}

/** The zero uuid: a cursor before every job id that shares a decision time. */
const NIL_JOB = '00000000-0000-0000-0000-000000000000';

/**
 * The user's decision on one job, as its Applications row; null without one. The decision's own
 * status and time come first (RLS keeps the read to the user's rows), then its row from the
 * page read, starting at that exact time: the job is among the first rows unless more than 100
 * decisions share its millisecond.
 */
export async function fetchAppDecision(
  supabase: Client,
  jobId: string,
): Promise<DecisionRow | null> {
  const d = await supabase
    .from('job_decisions')
    .select('status, decidedAt')
    .eq('jobId', jobId)
    .maybeSingle();
  if (d.error) throw loadError('decision read', d.error);
  if (!d.data) return null;
  const r = await supabase
    .rpc('job_decision_page', {
      p_status: d.data.status,
      p_after_at: d.data.decidedAt,
      p_after_job: NIL_JOB,
      p_limit: 100,
    })
    .eq('jobId', jobId);
  if (r.error) throw loadError('decision row read', r.error);
  return r.data?.[0] ?? null;
}
