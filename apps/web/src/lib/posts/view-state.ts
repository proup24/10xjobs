import type { ListParams, ListSort } from '@/lib/lists/keys';
import type { Tab } from '@/lib/matches/group';
import { defaultProfile, knownProfile } from '@/lib/matches/view-state';

/** Which list the page shows. */
export type PostList = 'matches' | 'held' | 'review' | 'disqualified' | 'junk';

export type PostsViewState = {
  list: PostList;
  tab: Tab;
  profile: string | 'all';
  job: string | null;
  sort: ListSort;
};

type Defaults = Partial<PostsViewState>;

const baseDefaults: PostsViewState = {
  list: 'matches',
  tab: '24h',
  profile: 'all',
  job: null,
  sort: 'recent',
};

const LISTS: PostList[] = ['matches', 'held', 'review', 'disqualified', 'junk'];

export function readPostsViewState(
  params: URLSearchParams,
  defaults: Defaults = {},
): PostsViewState {
  const d = { ...baseDefaults, ...defaults };
  const tab = params.get('tab');
  const sort = params.get('sort');
  const list = LISTS.find((l) => l === params.get('list'));
  return {
    list: list ?? d.list,
    tab: tab === '24h' || tab === '7d' ? tab : d.tab,
    profile: params.get('profile') || d.profile,
    job: params.get('job') || null,
    sort: sort === 'top' || sort === 'recent' ? sort : d.sort,
  };
}

/** The posts page URL for a state; values equal to the defaults are left out. */
export function postsViewStateHref(
  state: PostsViewState,
  defaults: Defaults = {},
): string {
  const d = { ...baseDefaults, ...defaults };
  const q = new URLSearchParams();
  if (state.list !== d.list) q.set('list', state.list);
  if (state.tab !== d.tab) q.set('tab', state.tab);
  if (state.profile !== d.profile) q.set('profile', state.profile);
  if (state.job) q.set('job', state.job);
  if (state.sort !== d.sort) q.set('sort', state.sort);
  const s = q.toString();
  return s ? `/posts?${s}` : '/posts';
}

/**
 * The page's view from its URL: the defaults applied (the last 24 hours, the default profile),
 * and a stale or foreign profile (a draft deleted since, another user's id) read as the default
 * one, so a list is never read for a profile the page does not offer.
 */
export function readPostsView(
  params: URLSearchParams,
  profiles: { id: string; state: 'draft' | 'published' }[],
): PostsViewState {
  const read = readPostsViewState(params, {
    tab: '24h',
    profile: defaultProfile(profiles),
  });
  return { ...read, profile: knownProfile(read.profile, profiles) };
}

/** The list a posts view reads; only the matches list has a sort. */
export const postsListParams = (s: PostsViewState): ListParams => ({
  scope: 'posts',
  list: s.list,
  window: s.tab,
  profile: s.profile,
  source: 'all',
  sort: s.list === 'matches' ? s.sort : 'recent',
});
