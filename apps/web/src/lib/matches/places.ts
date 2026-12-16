import type { MatchedJob } from './group';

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

const time = (v: string | null) => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? Infinity : t;
};

const fold = (v: string | null) =>
  v ? v.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase() : '';

/**
 * Which place an entry is: its country and city when it has either (two sources of one posting
 * often word the same place differently: "Paris, France" and "Paris, Île-de-France, France"),
 * else its location text. Case and spacing never count.
 */
function placeKey(o: Record<string, unknown>): string {
  const country = fold(str(o.countryCode));
  const city = fold(str(o.city));
  if (country || city) return `c:${country}|${city}`;
  return `l:${fold(str(o.location))}`;
}

/**
 * The job's distinct places (first seen first), keeping well-formed entries. `places` holds one
 * entry per source, so the sources of one place (both LinkedIn actors' copies, a Greenhouse
 * posting and its LinkedIn listing) are one place here, with every source's raw item id: the
 * place fits when any of them does. Empty when the job has no places list (a post, a job not
 * rebuilt yet, an older database).
 */
export function jobPlaces(places: unknown): Place[] {
  if (!Array.isArray(places)) return [];
  const out: Place[] = [];
  const byKey = new Map<string, Place>();
  for (const e of places) {
    if (typeof e !== 'object' || e === null) continue;
    const o = e as Record<string, unknown>;
    const rawItemId = str(o.rawItemId);
    if (!rawItemId) continue;
    const key = placeKey(o);
    const closed = o.closed === true;
    const postedAt = str(o.postedAt);
    const firstSeenAt = str(o.firstSeenAt);
    const same = byKey.get(key);
    if (same) {
      same.rawItemIds.push(rawItemId);
      // The place is open while one source is, and posted at its earliest source.
      same.closed &&= closed;
      if (time(postedAt) < time(same.postedAt)) same.postedAt = postedAt;
      if (time(firstSeenAt) < time(same.firstSeenAt))
        same.firstSeenAt = firstSeenAt;
      same.location ??= str(o.location);
      continue;
    }
    const place: Place = {
      rawItemIds: [rawItemId],
      location: str(o.location),
      closed,
      postedAt,
      firstSeenAt,
    };
    byKey.set(key, place);
    out.push(place);
  }
  return out;
}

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

/**
 * Whether the job is posted in more than one place, by the same place grouping as the card
 * (`jobPlaces`); null when the job has no places list, for the caller to judge otherwise.
 */
export function severalPlaces(places: unknown): boolean | null {
  const list = jobPlaces(places);
  return list.length === 0 ? null : list.length > 1;
}
