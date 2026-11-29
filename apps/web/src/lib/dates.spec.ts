import { describe, expect, it } from 'vitest';
import { formatDay } from './dates';

describe('formatDay', () => {
  it('spells the UTC day', () => {
    expect(formatDay('2026-12-06T10:00:00Z')).toBe('6 Dec 2026');
    expect(formatDay('2026-11-30T23:30:00-02:00')).toBe('1 Dec 2026');
  });
});
