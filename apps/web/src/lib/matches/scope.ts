import { isLinkedinJobBoard } from './sources';

/** The Matches tabs that list jobs (post roles live on the posts tab). */
export type ListScope = 'board' | 'indeed';

/**
 * Whether a job belongs to a tab: a job found on several channels belongs to every tab one
 * of its channels maps to. Board is LinkedIn's job board (and its trial actors), Greenhouse
 * and Ashby; Indeed is Indeed.
 */
export function inScope(
  job: { channels: string[] },
  scope: ListScope,
): boolean {
  return job.channels.some((c) =>
    scope === 'indeed'
      ? c === 'INDEED'
      : isLinkedinJobBoard(c) || c === 'GREEN_HOUSE' || c === 'ASHBY',
  );
}
