import { describe, expect, it } from 'vitest';
import {
  postsListParams,
  postsViewStateHref,
  readPostsViewState,
  type PostsViewState,
} from './view-state';

describe('readPostsViewState', () => {
  it('parses the list and falls back to matches', () => {
    expect(readPostsViewState(new URLSearchParams('list=junk')).list).toBe(
      'junk',
    );
    expect(readPostsViewState(new URLSearchParams('list=bogus')).list).toBe(
      'matches',
    );
  });

  it('parses profile and job, and ignores a stale tab', () => {
    expect(
      readPostsViewState(new URLSearchParams('tab=7d&profile=p1&job=j1')),
    ).toEqual({
      list: 'matches',
      profile: 'p1',
      job: 'j1',
      sort: 'recent',
    });
  });
});

describe('a stale tab', () => {
  it('keeps the list and never writes the tab back', () => {
    const read = readPostsViewState(new URLSearchParams('tab=24h&list=held'));
    expect(read.list).toBe('held');
    expect(read).not.toHaveProperty('tab');
    expect(postsViewStateHref(read)).toBe('/posts?list=held');
  });
});

describe('held list', () => {
  it('reads ?list=held', () => {
    expect(readPostsViewState(new URLSearchParams('list=held')).list).toBe(
      'held',
    );
  });
});

describe('postsViewStateHref', () => {
  const base = {
    list: 'matches',
    profile: 'all',
    job: null,
    sort: 'recent',
  } as const;
  it('leaves out defaults', () => {
    expect(postsViewStateHref(base)).toBe('/posts');
    expect(postsViewStateHref({ ...base, list: 'disqualified' })).toBe(
      '/posts?list=disqualified',
    );
    expect(postsViewStateHref({ ...base, profile: 'p', job: 'j' })).toBe(
      '/posts?profile=p&job=j',
    );
  });
});

describe('posts sort', () => {
  const base = {
    list: 'matches',
    profile: 'all',
    job: null,
    sort: 'recent',
  } as const;
  it('reads top, and falls back to recent', () => {
    expect(readPostsViewState(new URLSearchParams('sort=top')).sort).toBe(
      'top',
    );
    expect(readPostsViewState(new URLSearchParams('sort=bogus')).sort).toBe(
      'recent',
    );
    expect(readPostsViewState(new URLSearchParams('')).sort).toBe('recent');
  });
  it('writes sort only when it is top, and round-trips', () => {
    expect(postsViewStateHref(base)).toBe('/posts');
    const state = {
      ...base,
      profile: 'p',
      job: 'j',
      sort: 'top',
    } as const;
    const href = postsViewStateHref(state);
    expect(href).toBe('/posts?profile=p&job=j&sort=top');
    expect(readPostsViewState(new URLSearchParams(href.split('?')[1]))).toEqual(
      state,
    );
  });
});

describe('postsListParams', () => {
  const s: PostsViewState = {
    list: 'review',
    profile: 'p1',
    job: null,
    sort: 'top',
  };
  it('reads the sort only on the matches list', () => {
    expect(postsListParams(s).sort).toBe('recent');
    expect(postsListParams({ ...s, list: 'matches' }).sort).toBe('top');
  });
  it('builds the posts scope key from the state', () => {
    expect(postsListParams(s)).toEqual({
      scope: 'posts',
      list: 'review',
      profile: 'p1',
      source: 'all',
      sort: 'recent',
    });
  });
});
