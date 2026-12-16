import type { MatchedJob } from './group';
import { isLinkedinJobBoard } from './sources';

/** One place of a job as `normalized_jobs.places` stores it, with what the card reads. */
type Place = {
  rawItemIds: string[];
  location: string | null;
  closed: boolean;
  postedAt: string | null;
  firstSeenAt: string | null;
};

const str = (v: unknown): string | null =>
  typeof v === 'string' && v !== '' ? v : null;

/**
 * The job's places (first seen first), keeping well-formed entries. Every LinkedIn job-board
 * actor's copy of one LinkedIn job (same posting URL) is one place, as in the postings list.
 * Empty when the job has no places list (a post, a job not rebuilt yet, an older database).
 */
export function jobPlaces(places: unknown): Place[] {
  if (!Array.isArray(places)) return [];
  const out: Place[] = [];
  const byUrl = new Map<string, Place>();
  for (const e of places) {
    if (typeof e !== 'object' || e === null) continue;
    const o = e as Record<string, unknown>;
    const rawItemId = str(o.rawItemId);
    if (!rawItemId) continue;
    const channel = str(o.channel);
    const url = str(o.postingUrl);
    const key = channel && isLinkedinJobBoard(channel) ? url : null;
    const same = key ? byUrl.get(key) : undefined;
    if (same) {
      same.rawItemIds.push(rawItemId);
      continue;
    }
    const place: Place = {
      rawItemIds: [rawItemId],
      location: str(o.location),
      closed: o.closed === true,
      postedAt: str(o.postedAt),
      firstSeenAt: str(o.firstSeenAt),
    };
    if (key) byUrl.set(key, place);
    out.push(place);
  }
  return out;
}

const time = (v: string | null) => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? Infinity : t;
};

/**
 * The card's place: the job's location, or for a job posted in several places the first place
 * that fits (an open one before a closed one, then the earliest posted, then the earliest first
 * seen, as the list times it) with "+N places" for the others. A row with no place list
 * (`fitSources` null) means every place fits that profile: the job's own location stands.
 */
export function placeLine(job: MatchedJob): string | null {
  const first = job.rows[0];
  const places = jobPlaces(first.places);
  if (places.length < 2) return first.location ?? null;
  const fitLists = job.rows.map((r) => r.fitSources ?? null);
  let location: string | null = first.location ?? null;
  if (fitLists.every((l) => l !== null)) {
    const fit = new Set(fitLists.flat());
    const [best] = places
      .filter((p) => p.rawItemIds.some((id) => fit.has(id)))
      .sort(
        (a, b) =>
          Number(a.closed) - Number(b.closed) ||
          time(a.postedAt) - time(b.postedAt) ||
          time(a.firstSeenAt) - time(b.firstSeenAt),
      );
    location = best?.location ?? location;
  }
  const more = places.length - 1;
  const tail = `+${more} ${more === 1 ? 'place' : 'places'}`;
  return location ? `${location} ${tail}` : tail;
}
