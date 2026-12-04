import type { MouseEvent } from 'react';

/**
 * A left click with no modifier key: the page handles it in place. Any other click (a new tab,
 * a new window, a download) is left to the browser and the link's `href`.
 */
export function plainClick(e: MouseEvent): boolean {
  return (
    !e.defaultPrevented &&
    e.button === 0 &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey &&
    !e.altKey
  );
}

/** A link click handler that runs `go` in place of a navigation on a plain click. */
export const inPlace =
  (go: (() => void) | undefined) =>
  (e: MouseEvent): void => {
    if (!go || !plainClick(e)) return;
    e.preventDefault();
    go();
  };
