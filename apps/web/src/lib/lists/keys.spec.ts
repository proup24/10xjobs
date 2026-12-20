import { describe, expect, it } from 'vitest';
import { countsKey, listKey, sourcesKey, type ListParams } from './keys';

const base: ListParams = {
  scope: 'posts',
  list: 'matches',
  profile: 'all',
  source: 'all',
  sort: 'recent',
};

describe('listKey', () => {
  it('listKey differs by every ListParams field', () => {
    const seen = new Set([JSON.stringify(listKey(base))]);
    const variants: ListParams[] = [
      { ...base, scope: 'board' },
      { ...base, list: 'review' },
      { ...base, profile: 'p1' },
      { ...base, source: 'INDEED' },
      { ...base, sort: 'top' },
    ];
    for (const v of variants) seen.add(JSON.stringify(listKey(v)));
    expect(seen.size).toBe(variants.length + 1);
    expect(listKey(base)[0]).toBe('list');
  });

  it('has no window element', () => {
    expect(listKey(base)).toEqual([
      'list',
      'posts',
      'matches',
      'all',
      'all',
      'recent',
    ]);
  });
});

describe('countsKey and sourcesKey', () => {
  it('countsKey ignores list and sort', () => {
    const other: ListParams = { ...base, list: 'junk', sort: 'top' };
    expect(countsKey(other)).toEqual(countsKey(base));
    expect(countsKey({ ...base, profile: 'p1' })).not.toEqual(countsKey(base));
    const moved: ListParams = { ...base, sort: 'top', source: 'X' };
    expect(sourcesKey(moved)).toEqual(sourcesKey(base));
  });
});
