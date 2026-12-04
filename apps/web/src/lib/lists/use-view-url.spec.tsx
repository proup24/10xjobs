import { act, renderHook } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// A stand-in for Next's sync: useSearchParams follows pushState and popstate.
vi.mock('next/navigation', () => ({
  useSearchParams: () => {
    const [s, set] = useState(() => window.location.search);
    useEffect(() => {
      const on = () => set(window.location.search);
      const orig = window.history.pushState;
      window.history.pushState = function (
        ...a: Parameters<History['pushState']>
      ) {
        orig.apply(this, a);
        on();
      };
      window.addEventListener('popstate', on);
      return () => {
        window.history.pushState = orig;
        window.removeEventListener('popstate', on);
      };
    }, []);
    return new URLSearchParams(s);
  },
}));

import { useViewUrl } from './use-view-url';

type S = { list: string; window: string };
const read = (q: URLSearchParams): S => ({
  list: q.get('list') ?? 'matches',
  window: q.get('window') ?? '7d',
});
const href = (s: S) => `/posts?list=${s.list}&window=${s.window}`;

afterEach(() => window.history.replaceState(null, '', '/'));

describe('useViewUrl', () => {
  it('pushes the href and the state follows', () => {
    const push = vi.spyOn(window.history, 'pushState');
    const { result } = renderHook(() => useViewUrl(read, href));
    expect(result.current[0]).toEqual({ list: 'matches', window: '7d' });
    act(() => result.current[1]({ list: 'review', window: '24h' }));
    expect(push).toHaveBeenCalledWith(
      null,
      '',
      '/posts?list=review&window=24h',
    );
    expect(window.location.search).toBe('?list=review&window=24h');
    expect(result.current[0]).toEqual({ list: 'review', window: '24h' });
    push.mockRestore();
  });

  it('popstate restores the view the URL names', () => {
    window.history.replaceState(null, '', '/posts?list=review&window=24h');
    const { result } = renderHook(() => useViewUrl(read, href));
    act(() => result.current[1]({ list: 'junk', window: '7d' }));
    expect(result.current[0].list).toBe('junk');
    act(() => {
      window.history.replaceState(null, '', '/posts?list=review&window=24h');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(result.current[0]).toEqual({ list: 'review', window: '24h' });
  });
});
