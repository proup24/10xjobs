'use client';

import { useSearchParams } from 'next/navigation';
import { useCallback, useMemo, useRef } from 'react';

/**
 * A view kept in the URL. The state is read from `useSearchParams`; the setter pushes a history
 * entry with the native `pushState`, which Next syncs into `useSearchParams`, so back and forward
 * restore the view without a server round trip.
 */
export function useViewUrl<S>(
  read: (q: URLSearchParams) => S,
  href: (s: S) => string,
): [S, (next: S) => void] {
  const search = useSearchParams().toString();
  const fns = useRef({ read, href });
  fns.current = { read, href };
  // The state changes only when the query string does, whatever function identity callers pass.
  const state = useMemo(
    () => fns.current.read(new URLSearchParams(search)),
    [search],
  );
  const set = useCallback((next: S) => {
    window.history.pushState(null, '', fns.current.href(next));
  }, []);
  return [state, set];
}
