import { describe, expect, it } from 'vitest';
import { matchRow, P1, P2 } from '@/components/matches/test-fixtures';
import { groupByJob } from './group';
import { jobPlaces, placeLine } from './places';

const place = (
  rawItemId: string,
  location: string,
  over: Record<string, unknown> = {},
) => ({
  rawItemId,
  channel: 'LINKEDIN_JOB_BOARD',
  location,
  postingUrl: `https://www.linkedin.com/jobs/view/${rawItemId}`,
  applyUrl: null,
  closed: false,
  postedAt: '2026-11-10T09:00:00.000Z',
  firstSeenAt: '2026-11-10T10:00:00.000Z',
  ...over,
});

const THREE = [
  place('us', 'United States', { postedAt: '2026-11-01T09:00:00.000Z' }),
  place('ca', 'Canada', { postedAt: '2026-11-10T09:00:00.000Z' }),
  place('mx', 'Mexico', { postedAt: '2026-11-09T09:00:00.000Z' }),
];

const line = (rows: Parameters<typeof groupByJob>[0]) =>
  placeLine(groupByJob(rows)[0]);

describe('placeLine', () => {
  it('reads the job location for a job with one place or no place list', () => {
    expect(line([matchRow()])).toBe('Paris, France');
    expect(line([matchRow({ places: [place('a', 'Paris')] })])).toBe(
      'Paris, France',
    );
  });

  it('reads the first fitting place and "+N places"', () => {
    expect(
      line([
        matchRow({
          location: 'United States',
          places: THREE,
          fitSources: ['ca'],
        }),
      ]),
    ).toBe('Canada +2 places');
  });

  it('picks an open place, then the earliest posted, among those that fit', () => {
    const places = [
      ...THREE,
      place('br', 'Brazil', {
        postedAt: '2026-11-08T09:00:00.000Z',
        closed: true,
      }),
    ];
    expect(line([matchRow({ places, fitSources: ['ca', 'mx', 'br'] })])).toBe(
      'Mexico +3 places',
    );
  });

  it("keeps the job's location when every place fits", () => {
    expect(
      line([
        matchRow({
          location: 'United States',
          places: THREE,
          fitSources: null,
        }),
      ]),
    ).toBe('United States +2 places');
  });

  it('reads the places that fit any profile shown', () => {
    expect(
      line([
        matchRow({ profileId: P1, places: THREE, fitSources: ['mx'] }),
        matchRow({ profileId: P2, places: THREE, fitSources: ['ca'] }),
      ]),
    ).toBe('Mexico +2 places');
  });

  it('says "+1 place" for two places', () => {
    expect(
      line([matchRow({ places: THREE.slice(0, 2), fitSources: ['ca'] })]),
    ).toBe('Canada +1 place');
  });
});

describe('one place seen through several sources', () => {
  // Real shapes: Greenhouse and the cheap LinkedIn actor give only the location text;
  // harvestapi codes the country and city.
  const gh = place('gh', 'Paris, France', {
    channel: 'GREENHOUSE',
    postingUrl: 'https://boards.greenhouse.io/acme/jobs/1',
  });
  const cheap = place('ch', 'Paris, Île-de-France, France', {
    channel: 'LINKEDIN_JOB_BOARD_CHEAP',
    postingUrl: 'https://www.linkedin.com/jobs/view/9',
  });
  const harvest = (id: string, city: string, location: string) =>
    place(id, location, { countryCode: 'FR', city });
  const paris = harvest('hp', 'Paris', 'Paris, Île-de-France, France');
  const lyon = harvest('hl', 'Lyon', 'Lyon, Auvergne-Rhône-Alpes, France');
  const ids = (places: unknown[]) => jobPlaces(places).map((p) => p.rawItemIds);
  const card = (places: ReturnType<typeof place>[]) =>
    line([matchRow({ location: 'Paris, France', places, fitSources: null })]);

  it('reads a Greenhouse posting with no codes and its coded harvestapi listing as one place', () => {
    expect(ids([gh, paris])).toEqual([['gh', 'hp']]);
    expect(card([gh, paris])).toBe('Paris, France');
  });

  it("reads the cheap actor's uncoded copy and harvestapi's coded one as one place", () => {
    expect(ids([cheap, paris])).toEqual([['ch', 'hp']]);
  });

  it('reads two uncoded sources with the same first and last parts as one place', () => {
    expect(ids([gh, cheap])).toEqual([['gh', 'ch']]);
  });

  it('reads a Greenhouse Paris and a harvestapi Lyon as two places', () => {
    expect(ids([gh, lyon])).toEqual([['gh'], ['hl']]);
    expect(card([gh, lyon])).toBe('Paris, France +1 place');
  });

  it('joins sources transitively and fits a place through any of them', () => {
    expect(ids([gh, lyon, cheap, paris])).toEqual([['gh', 'ch', 'hp'], ['hl']]);
    expect(
      line([
        matchRow({
          location: 'Lyon, France',
          places: [lyon, gh, paris],
          fitSources: ['hp'],
        }),
      ]),
    ).toBe('Paris, France +1 place');
  });

  it('never joins by a shared apply link', () => {
    const apply = 'https://boards.greenhouse.io/acme/jobs/1';
    expect(
      ids([
        { ...gh, applyUrl: apply },
        { ...lyon, applyUrl: apply },
      ]),
    ).toEqual([['gh'], ['hl']]);
  });

  it('reads Portland, OR and Portland, ME (uncoded) as one place: a known cosmetic limit', () => {
    expect(
      ids([
        place('or', 'Portland, OR, United States'),
        place('me', 'Portland, ME, United States'),
      ]),
    ).toEqual([['or', 'me']]);
  });
});

describe('jobPlaces', () => {
  it("counts both LinkedIn actors' copies of one job as one place", () => {
    const copies = jobPlaces([
      place('h', 'Berlin', {
        postingUrl: 'https://www.linkedin.com/jobs/view/1',
      }),
      place('c', 'Berlin', {
        channel: 'LINKEDIN_JOB_BOARD_CHEAP',
        postingUrl: 'https://www.linkedin.com/jobs/view/1',
      }),
      place('i', 'Munich', { channel: 'INDEED' }),
    ]);
    expect(copies.map((p) => p.rawItemIds)).toEqual([['h', 'c'], ['i']]);
  });

  it('is empty for no list and skips malformed entries', () => {
    expect(jobPlaces(null)).toEqual([]);
    expect(jobPlaces([null, 1, {}, place('a', 'X')])).toHaveLength(1);
  });
});
