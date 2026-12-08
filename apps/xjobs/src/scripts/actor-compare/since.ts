import { RETENTION } from 'src/modules/retention/config/retention.config';

/**
 * The default report start: the later of the first trial batch and the start
 * of the retention window, since sightings older than that are deleted.
 * Null when there is no trial batch.
 */
export function defaultSince(first: Date | null, now: Date): Date | null {
  if (!first) return null;
  const floor = new Date(now.getTime() - RETENTION.windowDays * 86_400_000);
  return first > floor ? first : floor;
}
