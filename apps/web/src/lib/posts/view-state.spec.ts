import { describe, expect, it } from 'vitest';
import { postsViewStateHref, readPostsViewState } from './view-state';

describe('readPostsViewState', () => {
  it('parses the list and falls back to matches', () => {
    expect(readPostsViewState(new URLSearchParams('list=junk')).list).toBe(
      'junk',
    );
    expect(readPostsViewState(new URLSearchParams('list=bogus')).list).toBe(
      'matches',
    );
  });

  it('parses tab, profile and job', () => {
    expect(
      readPostsViewState(new URLSearchParams('tab=7d&profile=p1&job=j1')),
    ).toEqual({
      list: 'matches',
      tab: '7d',
      profile: 'p1',
      job: 'j1',
      sort: 'recent',
    });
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
    tab: '24h',
    profile: 'all',
    job: null,
    sort: 'recent',
  } as const;
  it('leaves out defaults', () => {
    expect(postsViewStateHref(base)).toBe('/posts');
    expect(postsViewStateHref({ ...base, list: 'disqualified' })).toBe(
      '/posts?list=disqualified',
    );
    expect(
      postsViewStateHref({ ...base, tab: '7d', profile: 'p', job: 'j' }),
    ).toBe('/posts?tab=7d&profile=p&job=j');
  });
});

describe('posts sort', () => {
  const base = {
    list: 'matches',
    tab: '24h',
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
      tab: '7d',
      profile: 'p',
      job: 'j',
      sort: 'top',
    } as const;
    const href = postsViewStateHref(state);
    expect(href).toBe('/posts?tab=7d&profile=p&job=j&sort=top');
    expect(readPostsViewState(new URLSearchParams(href.split('?')[1]))).toEqual(
      state,
    );
  });
});
