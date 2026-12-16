import type { Tab } from '@/lib/matches/group';

/**
 * The number a time tab shows. The counts hold the whole week under `7d`, but the second tab
 * lists only jobs posted 1-7 days ago, so it shows the week less the last 24 hours (never
 * below zero, for a cache that is one read behind).
 */
export const tabCount = (
  c: { '24h': number; '7d': number },
  tab: Tab,
): number => (tab === '24h' ? c['24h'] : Math.max(0, c['7d'] - c['24h']));

/** A tab's count as the tabs show it: `–` until the counts are read. */
export const tabText = (
  c: { '24h': number; '7d': number } | undefined,
  tab: Tab,
): number | string => (c ? tabCount(c, tab) : '–');
