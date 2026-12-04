'use client';

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { isWideScreen } from './wide-screen';

/**
 * Below `md` an open job hides the list, and a job opened in place would keep the window's
 * offset over the list. With this hook the detail opens at the top, and closing the job (Back,
 * the browser's back, a decision with no next job) puts the list back where it was. From `md`
 * up nothing moves. `job` is the open job; call the returned `leaving(from, to)` just before a
 * change of open job made in place, so the list's offset is kept.
 */
export function usePhoneScroll(
  job: string | null,
): (from: string | null, to: string | null) => void {
  const listScroll = useRef<number | null>(null);
  const shownJob = useRef(job);
  // The browser's forward button opens a job without `leaving`: the offset is followed as it scrolls.
  useEffect(() => {
    if (job !== null) return;
    const follow = () => {
      if (shownJob.current === null) listScroll.current = window.scrollY;
    };
    window.addEventListener('scroll', follow, { passive: true });
    return () => window.removeEventListener('scroll', follow);
  }, [job]);
  useLayoutEffect(() => {
    const was = shownJob.current;
    shownJob.current = job;
    if (was === job || isWideScreen()) return;
    if (job !== null) window.scrollTo(0, 0);
    else {
      window.scrollTo(0, listScroll.current ?? 0);
      listScroll.current = null;
    }
  }, [job]);
  return useCallback((from, to) => {
    if (from === null && to !== null && !isWideScreen())
      listScroll.current = window.scrollY;
  }, []);
}
