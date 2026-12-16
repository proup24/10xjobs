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

/** Case, spacing and accents never count ("Île" is "ile"). */
const fold = (v: string | null) =>
  v
    ? v
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .trim()
        .replace(/\s+/g, ' ')
        .toLowerCase()
    : '';

/** One entry as the grouping reads it. */
type Entry = {
  rawItemId: string;
  location: string | null;
  closed: boolean;
  postedAt: string | null;
  firstSeenAt: string | null;
  /** `country|city` when the source coded the place (harvestapi, Indeed); null otherwise. */
  coded: string | null;
  city: string;
  /** The location's first and last comma parts, folded. */
  first: string;
  last: string;
};

function toEntry(e: unknown): Entry | null {
  if (typeof e !== 'object' || e === null) return null;
  const o = e as Record<string, unknown>;
  const rawItemId = str(o.rawItemId);
  if (!rawItemId) return null;
  const country = fold(str(o.countryCode));
  const city = fold(str(o.city));
  const location = str(o.location);
  const parts = (location ?? '')
    .split(',')
    .map((p) => fold(p))
    .filter(Boolean);
  return {
    rawItemId,
    location,
    closed: o.closed === true,
    postedAt: str(o.postedAt),
    firstSeenAt: str(o.firstSeenAt),
    coded: country || city ? `${country}|${city}` : null,
    city,
    first: parts[0] ?? '',
    last: parts[parts.length - 1] ?? '',
  };
}

/**
 * Whether two sources name the same place. Only harvestapi and Indeed code the place (country
 * and city); Greenhouse, Ashby and the other LinkedIn actors give only the location text, worded
 * their own way ("Paris, France", "Paris, Île-de-France, France"). Two coded entries are one
 * place when country and city match; an uncoded one is the coded one's place when its first
 * location part is that city; two uncoded ones when their first and last location parts match
 * (so "Portland, OR, United States" and "Portland, ME, United States" read as one: a cosmetic
 * limit). A shared apply link never counts: one link can cover several metros.
 */
function samePlace(a: Entry, b: Entry): boolean {
  if (a.coded !== null && b.coded !== null) return a.coded === b.coded;
  if (a.coded !== null || b.coded !== null) {
    const [coded, plain] = a.coded !== null ? [a, b] : [b, a];
    return coded.city !== '' && plain.first === coded.city;
  }
  return a.first !== '' && a.first === b.first && a.last === b.last;
}

/**
 * The job's distinct places (first seen first), keeping well-formed entries. `places` holds one
 * entry per source, so the sources of one place (both LinkedIn actors' copies, a Greenhouse
 * posting and its LinkedIn listing) are one place here (`samePlace`, joined transitively), with
 * every source's raw item id: the place fits when any of them does. It is open while one
 * source is, posted at its earliest source, and named by its first source. Empty when the job
 * has no places list (a post, a job not rebuilt yet, an older database).
 */
export function jobPlaces(places: unknown): Place[] {
  if (!Array.isArray(places)) return [];
  const entries = places.flatMap((e) => toEntry(e) ?? []);
  // Union-find over the entries; a group's root is its first entry.
  const root = entries.map((_, i) => i);
  const find = (i: number): number =>
    root[i] === i ? i : (root[i] = find(root[i]));
  for (let i = 0; i < entries.length; i++)
    for (let j = i + 1; j < entries.length; j++)
      if (samePlace(entries[i], entries[j])) {
        const [x, y] = [find(i), find(j)];
        if (x !== y) root[Math.max(x, y)] = Math.min(x, y);
      }
  const byRoot = new Map<number, Place>();
  const out: Place[] = [];
  entries.forEach((e, i) => {
    const r = find(i);
    const same = byRoot.get(r);
    if (!same) {
      const place: Place = {
        rawItemIds: [e.rawItemId],
        location: e.location,
        closed: e.closed,
        postedAt: e.postedAt,
        firstSeenAt: e.firstSeenAt,
      };
      byRoot.set(r, place);
      out.push(place);
      return;
    }
    same.rawItemIds.push(e.rawItemId);
    same.closed &&= e.closed;
    if (time(e.postedAt) < time(same.postedAt)) same.postedAt = e.postedAt;
    if (time(e.firstSeenAt) < time(same.firstSeenAt))
      same.firstSeenAt = e.firstSeenAt;
    same.location ??= e.location;
  });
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
