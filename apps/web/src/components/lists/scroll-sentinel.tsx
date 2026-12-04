'use client';

import { useEffect, useRef } from 'react';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Sits under a list and calls `onVisible` when it comes within 400px of the viewport.
 * `disabled` is true when there is nothing more to load. `loading` shows one skeleton row; when it
 * goes false the observer is set up again, because an observer reports only changes and the
 * sentinel may still be in view after a page arrived.
 */
export function ScrollSentinel({
  onVisible,
  disabled,
  loading = false,
}: {
  onVisible: () => void;
  disabled: boolean;
  loading?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(onVisible);
  latest.current = onVisible;

  useEffect(() => {
    const el = ref.current;
    if (!el || disabled || loading) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) latest.current();
      },
      { rootMargin: '400px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [disabled, loading]);

  if (disabled) return null;
  return <div ref={ref}>{loading && <Skeleton className="h-16 w-full" />}</div>;
}
