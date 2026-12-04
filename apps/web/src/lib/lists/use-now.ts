'use client';

import { useEffect, useState } from 'react';

const MINUTE = 60_000;

/**
 * The time a list page words ages and "New" badges by. It starts at the server render's time
 * (`initial`, an ISO string), so hydration matches, then catches up once mounted and follows the clock: every minute, and
 * whenever the window regains focus. A page read in place never renders on the server again, so
 * without this the ages of a long session would stay those of its first load.
 */
export function useNow(initial: string): Date {
  const [now, setNow] = useState(() => new Date(initial));
  useEffect(() => {
    const tick = () => setNow(new Date());
    // Effects run after hydration, so this cannot mismatch: a payload reused from an older
    // visit (Back/Forward) shows current ages at once, not after the first minute.
    tick();
    const timer = window.setInterval(tick, MINUTE);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
    };
  }, []);
  return now;
}
