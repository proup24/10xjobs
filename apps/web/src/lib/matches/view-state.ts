import type { ListParams, ListSort } from '@/lib/lists/keys';
import type { ProfileListItem } from '@/lib/preferences/profiles';
import type { Tab } from './group';
import { sourceOf } from './sources';

/** Which list the page shows: the matches, or the jobs the matcher sent to review. */
export type List = 'matches' | 'review';

export type ViewState = {
  list: List;
  tab: Tab;
  profile: string | 'all';
  source: string | 'all';
  job: string | null;
  sort: ListSort;
};

type Defaults = Partial<ViewState>;

const baseDefaults: ViewState = {
  list: 'matches',
  tab: '24h',
  profile: 'all',
  source: 'all',
  job: null,
  sort: 'recent',
};

export function readViewState(
  params: URLSearchParams,
  defaults: Defaults = {},
): ViewState {
  const d = { ...baseDefaults, ...defaults };
  const tab = params.get('tab');
  const list = params.get('list');
  const sort = params.get('sort');
  return {
    list: list === 'matches' || list === 'review' ? list : d.list,
    tab: tab === '24h' || tab === '7d' ? tab : d.tab,
    profile: params.get('profile') || d.profile,
    source: params.get('source') || d.source,
    job: params.get('job') || null,
    sort: sort === 'top' || sort === 'recent' ? sort : d.sort,
  };
}

/** The matches page URL for a state on a tab (`basePath`: `/` or `/indeed`); values equal to the defaults are left out. */
export function viewStateHref(
  state: ViewState,
  defaults: Defaults = {},
  basePath = '/',
): string {
  const d = { ...baseDefaults, ...defaults };
  const q = new URLSearchParams();
  if (state.list !== d.list) q.set('list', state.list);
  if (state.tab !== d.tab) q.set('tab', state.tab);
  if (state.profile !== d.profile) q.set('profile', state.profile);
  if (state.source !== 'all') q.set('source', state.source);
  if (state.job) q.set('job', state.job);
  if (state.sort !== d.sort) q.set('sort', state.sort);
  const s = q.toString();
  return s ? `${basePath}?${s}` : basePath;
}

/** 'all' when two or more profiles are published, else the published one, else the first draft. */
export function defaultProfile(
  profiles: Pick<ProfileListItem, 'id' | 'state'>[],
): string | 'all' {
  const published = profiles.filter((p) => p.state === 'published');
  if (published.length >= 2) return 'all';
  return published[0]?.id ?? profiles[0]?.id ?? 'all';
}

/**
 * The URL's profile when the page offers it: one of the user's profiles, or 'all' when two or
 * more are published. Anything else (a deleted profile, a foreign id) falls back to the
 * default.
 */
export function knownProfile(
  profile: string | 'all',
  profiles: Pick<ProfileListItem, 'id' | 'state'>[],
): string | 'all' {
  const published = profiles.filter((p) => p.state === 'published');
  const known =
    profile === 'all'
      ? published.length >= 2
      : profiles.some((p) => p.id === profile);
  return known ? profile : defaultProfile(profiles);
}

/**
 * A matches tab's view from its URL: the defaults applied (the last 24 hours, the default
 * profile), and a stale or foreign profile (a draft deleted since, another user's id) read as
 * the default one, so a list is never read for a profile the page does not offer.
 */
export function readMatchesView(
  params: URLSearchParams,
  profiles: Pick<ProfileListItem, 'id' | 'state'>[],
): ViewState {
  const read = readViewState(params, {
    tab: '24h',
    profile: defaultProfile(profiles),
  });
  return { ...read, profile: knownProfile(read.profile, profiles) };
}

/** The list a matches tab's view reads; a trial channel in the URL is its LinkedIn source. */
export const matchesListParams = (
  scope: 'board' | 'indeed',
  s: ViewState,
): ListParams => ({
  scope,
  list: s.list,
  window: s.tab,
  profile: s.profile,
  source: s.source === 'all' ? 'all' : sourceOf(s.source),
  sort: s.list === 'matches' ? s.sort : 'recent',
});
