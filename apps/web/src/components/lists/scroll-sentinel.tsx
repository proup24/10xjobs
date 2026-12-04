'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Sits under a list and calls `onVisible` when it comes within 400px of `root`: the element the
 * list scrolls in (an element or a ref to one), the viewport when none is given.
 * `disabled` is true when there is nothing more to load. `loading` shows one skeleton row while a next
 * page loads. `busy` is true during any fetch (a background refetch too); when it goes false the
 * observer is set up again, because an observer reports only changes and the sentinel may still
 * be in view after a fetch ended.
 */
export function ScrollSentinel({
  onVisible,
  disabled,
  busy = false,
  loading = false,
  root,
}: {
  onVisible: () => void;
  disabled: boolean;
  busy?: boolean;
  loading?: boolean;
  root?: Element | null | RefObject<Element | null>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(onVisible);
  latest.current = onVisible;

  useEffect(() => {
    const el = ref.current;
    if (!el || disabled || busy || loading) return;
    const scroller = root && 'current' in root ? root.current : (root ?? null);
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) latest.current();
      },
      { root: scroller, rootMargin: '400px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [disabled, busy, loading, root]);

  if (disabled) return null;
  return <div ref={ref}>{loading && <Skeleton className="h-16 w-full" />}</div>;
}
