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
