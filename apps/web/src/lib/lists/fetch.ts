import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@xjobs/database/types';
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
    // NULL means all; the string 'all' would silently match nothing.
    p_profile_id: (p.profile === 'all' ? null : p.profile) as string,
    p_source: (p.source === 'all' ? null : p.source) as string,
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
      : { k1: last.k1, k2: last.k2, jobId: last.jobId };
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

  if (p.scope !== 'posts') {
    const outcome = p.list === 'review' ? 'review' : 'qualified';
    const matchRows = await details(supabase, ids, {
      outcome,
      full: false,
      kind: 'job',
    });
    return { ...empty, jobs: inOrder(groupByJob(matchRows)) };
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
  const [plainRows, rescueRows, rescueList, extras] = await Promise.all([
    details(supabase, plainIds, { outcome: OUTCOME[list], full, kind }),
    details(supabase, rescueIds, { outcome: null, full: false, kind }),
    rescueIds.length
      ? supabase.rpc('post_rescue_list')
      : Promise.resolve({ data: [], error: null }),
    loadPostExtras(supabase, ids),
  ]);
  if (rescueList.error) throw loadError('post rescues read', rescueList.error);

  const byJob = new Map<string, PostListItem>();
  for (const item of matchedJobItems(
    groupByJob(full ? plainRows.map(toListRow) : plainRows),
  ))
    byJob.set(item.jobId, item);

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
    items: inOrder([...byJob.values()]),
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
