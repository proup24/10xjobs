import { describe, expect, it } from 'vitest';
import {
  defaultProfile,
  knownProfile,
  matchesListParams,
  readViewState,
  viewStateHref,
  type ViewState,
} from './view-state';

const defaults = { profile: 'all' } as const;

describe('readViewState', () => {
  it('falls back to the defaults', () => {
    expect(readViewState(new URLSearchParams(), defaults)).toEqual({
      list: 'matches',
      profile: 'all',
      source: 'all',
      job: null,
      sort: 'recent',
    });
  });
  it('round-trips through viewStateHref', () => {
    const state: ViewState = {
      list: 'review',
      profile: 'p1',
      source: 'ASHBY',
      job: 'j1',
      sort: 'top',
    };
    const href = viewStateHref(state, defaults);
    expect(href).toBe('/?list=review&profile=p1&source=ASHBY&job=j1&sort=top');
    expect(
      readViewState(new URLSearchParams(href.split('?')[1]), defaults),
    ).toEqual(state);
  });
  it('builds the href on a base path', () => {
    const base = {
      list: 'matches',
      profile: 'all',
      source: 'all',
      sort: 'recent',
    } as const;
    expect(viewStateHref({ ...base, job: null }, defaults, '/indeed')).toBe(
      '/indeed',
    );
    expect(viewStateHref({ ...base, job: 'j1' }, defaults, '/indeed')).toBe(
      '/indeed?job=j1',
    );
  });
  it('omits defaults from the href', () => {
    expect(
      viewStateHref(
        {
          list: 'matches',
          profile: 'all',
          source: 'all',
          job: null,
          sort: 'recent',
        },
        defaults,
      ),
    ).toBe('/');
  });
  it('readViewState reads list=review and defaults to matches', () => {
    expect(
      readViewState(new URLSearchParams('list=review'), defaults).list,
    ).toBe('review');
    expect(readViewState(new URLSearchParams(), defaults).list).toBe('matches');
    expect(readViewState(new URLSearchParams('list=x'), defaults).list).toBe(
      'matches',
    );
  });
  it('ignores a stale tab and keeps the rest', () => {
    const read = readViewState(new URLSearchParams('tab=7d&job=j1'), defaults);
    expect(read.job).toBe('j1');
    expect(read).not.toHaveProperty('tab');
  });
  it('never writes a tab', () => {
    const read = readViewState(new URLSearchParams('tab=7d&job=j1'), defaults);
    expect(viewStateHref(read, defaults)).toBe('/?job=j1');
  });
});

describe('sort', () => {
  const read = (q: string) => readViewState(new URLSearchParams(q), defaults);
  it('reads top, and falls back to recent', () => {
    expect(read('sort=top').sort).toBe('top');
    expect(read('').sort).toBe('recent');
    expect(read('sort=bogus').sort).toBe('recent');
  });
  it('writes sort only when it is top', () => {
    const base: ViewState = {
      list: 'matches',
      profile: 'all',
      source: 'all',
      job: null,
      sort: 'recent',
    };
    expect(viewStateHref(base, defaults)).toBe('/');
    expect(viewStateHref({ ...base, sort: 'top' }, defaults)).toBe(
      '/?sort=top',
    );
  });
  it('keeps the matches list sort and resets it on the others', () => {
    const s: ViewState = {
      list: 'review',
      profile: 'all',
      source: 'all',
      job: null,
      sort: 'top',
    };
    expect(matchesListParams('board', s).sort).toBe('recent');
    expect(matchesListParams('board', { ...s, list: 'matches' }).sort).toBe(
      'top',
    );
  });
});

describe('defaultProfile', () => {
  const p = (id: string, state: 'draft' | 'published') => ({ id, state });
  it('is all with two published', () => {
    expect(defaultProfile([p('a', 'published'), p('b', 'published')])).toBe(
      'all',
    );
  });
  it('is the published one beside a draft', () => {
    expect(defaultProfile([p('a', 'draft'), p('b', 'published')])).toBe('b');
  });
  it('is the draft when only a draft exists', () => {
    expect(defaultProfile([p('a', 'draft')])).toBe('a');
  });
});

// A deleted profile reached by back or a bookmark, or "all" with fewer than two published,
// would otherwise show an empty select and "No matches" beside real matches.
describe('knownProfile', () => {
  const p = (id: string, state: 'draft' | 'published') => ({ id, state });
  const two = [p('a', 'published'), p('b', 'published')];
  const one = [p('a', 'draft'), p('b', 'published')];
  it('keeps a known profile id', () => {
    expect(knownProfile('a', two)).toBe('a');
    expect(knownProfile('a', one)).toBe('a');
  });
  it('keeps all when "All profiles" is offered', () => {
    expect(knownProfile('all', two)).toBe('all');
  });
  it('falls back to the default for an unknown id', () => {
    expect(knownProfile('gone', two)).toBe('all');
    expect(knownProfile('gone', one)).toBe('b');
  });
  it('falls back to the default for all with fewer than two published', () => {
    expect(knownProfile('all', one)).toBe('b');
    expect(knownProfile('all', [p('a', 'published')])).toBe('a');
  });
});
