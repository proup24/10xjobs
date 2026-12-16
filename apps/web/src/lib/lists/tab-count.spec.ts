import { describe, expect, it } from 'vitest';
import { tabCount } from './tab-count';

describe('tabCount', () => {
  it('reads the 24-hour tab as is and the older tab as the week less 24 hours', () => {
    const c = { '24h': 3, '7d': 10 };
    expect(tabCount(c, '24h')).toBe(3);
    expect(tabCount(c, '7d')).toBe(7);
  });

  it('never goes below zero on a stale cache', () => {
    expect(tabCount({ '24h': 4, '7d': 3 }, '7d')).toBe(0);
  });
});
