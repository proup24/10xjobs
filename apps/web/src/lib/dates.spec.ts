import { describe, expect, it } from 'vitest';
import { formatDay, formatWeekdayDay } from './dates';

describe('formatDay', () => {
  it('spells the UTC day', () => {
    expect(formatDay('2026-12-06T10:00:00Z')).toBe('6 Dec 2026');
    expect(formatDay('2026-11-30T23:30:00-02:00')).toBe('1 Dec 2026');
  });
});

describe('formatWeekdayDay', () => {
  it('adds the UTC weekday', () => {
    expect(formatWeekdayDay('2026-12-04T10:00:00Z')).toBe('Friday, 4 Dec 2026');
  });
});
