import { useRef, useSyncExternalStore, type RefObject } from 'react';

/** The breakpoint (`md`) from which a list page shows the list beside the open job. */
const WIDE = '(min-width: 768px)';

/** True from `md` up, and wherever matchMedia is missing (the server, jsdom). */
export function isWideScreen(): boolean {
  return (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function' ||
    window.matchMedia(WIDE).matches
  );
}

function subscribe(onChange: () => void) {
  if (typeof window.matchMedia !== 'function') return () => undefined;
  const query = window.matchMedia(WIDE);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** `isWideScreen`, kept current as the window crosses the breakpoint; wide on the server. */
export function useWideScreen(): boolean {
  return useSyncExternalStore(subscribe, isWideScreen, () => true);
}

/**
 * The list column of a list page: from `md` up it scrolls on its own, so a list's sentinel
 * watches it (`root`); below `md` the page scrolls and `root` is undefined (the viewport).
 */
export function useListColumn(): {
  ref: RefObject<HTMLDivElement | null>;
  root: RefObject<HTMLDivElement | null> | undefined;
} {
  const ref = useRef<HTMLDivElement>(null);
  const wide = useWideScreen();
  return { ref, root: wide ? ref : undefined };
}
