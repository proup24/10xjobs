import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useNow } from './use-now';

const SERVER = '2026-12-04T10:00:00.000Z';

describe('useNow', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // The browser's clock is already past the server render when the page hydrates.
    vi.setSystemTime(new Date('2026-12-04T10:00:20.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts at the server render time', () => {
    const seen: string[] = [];
    renderHook(() => {
      const now = useNow(SERVER);
      seen.push(now.toISOString());
      return now;
    });
    expect(seen[0]).toBe(SERVER);
  });

  it('catches up right after mount', () => {
    const { result } = renderHook(() => useNow(SERVER));
    expect(result.current.toISOString()).toBe('2026-12-04T10:00:20.000Z');
  });

  it('now advances after a minute and on focus', () => {
    const { result } = renderHook(() => useNow(SERVER));
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(result.current.toISOString()).toBe('2026-12-04T10:01:20.000Z');
    vi.setSystemTime(new Date('2026-12-04T10:30:00.000Z'));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(result.current.toISOString()).toBe('2026-12-04T10:30:00.000Z');
  });

  it('stops ticking once unmounted', () => {
    const { unmount } = renderHook(() => useNow(SERVER));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
