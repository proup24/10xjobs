import { Arrangement, Channel } from 'src/common/enums';
import type { PlaceEntry } from 'src/modules/ingest/normalize/merge';
import type { JobFactsDocument } from 'src/modules/facts/schema/facts';
import { exampleProfile, tierIdx } from './fixtures.testing';
import { fitArrangements, fitPlaces } from './fit-places';
import type { Check, MatchProfile } from './types';

const US_ID = '00000000-0000-4000-8000-0000000000e1';
const CA_ID = '00000000-0000-4000-8000-0000000000e2';
const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

type ListingPlace = JobFactsDocument['listingPlaces'][number];

function entry(rawItemId: string, over: Partial<PlaceEntry> = {}): PlaceEntry {
  return {
    rawItemId,
    channel: Channel.LINKEDIN_JOB_BOARD,
    location: null,
    city: null,
    state: null,
    countryCode: null,
    regionCode: null,
    geoId: null,
    applyUrl: null,
    postingUrl: `https://www.linkedin.com/jobs/view/${rawItemId}`,
    closed: false,
    postedAt: null,
    firstSeenAt: iso(NOW),
    ...over,
  };
}

/** US posted three weeks ago, Canada posted today. */
const entries = [
  entry(US_ID, {
    countryCode: 'US',
    postedAt: iso(NOW - 21 * DAY),
    firstSeenAt: iso(NOW - 21 * DAY),
  }),
  entry(CA_ID, {
    countryCode: 'CA',
    postedAt: iso(NOW - 2 * 3_600_000),
    firstSeenAt: iso(NOW - 3_600_000),
  }),
];
const listingPlaces: ListingPlace[] = [
  { rawItemId: US_ID, place: { kind: 'country', code: 'US' } },
  { rawItemId: CA_ID, place: { kind: 'country', code: 'CA' } },
];

const remoteProfile = (workPlaces: string[]): MatchProfile => ({
  ...exampleProfile(),
  workPlaces,
});

describe('fitPlaces', () => {
  it("a Canada-only profile reads the Canada place's times", () => {
    expect(
      fitPlaces(listingPlaces, entries, remoteProfile(['CA']), tierIdx, [
        Arrangement.remote,
      ]),
    ).toEqual({
      fitSources: [CA_ID],
      placePostedAt: new Date(NOW - 2 * 3_600_000),
      placeFirstSeenAt: new Date(NOW - 3_600_000),
    });
  });

  it('a profile every place fits is null: the job behaves as today', () => {
    expect(
      fitPlaces(listingPlaces, entries, remoteProfile(['US', 'CA']), tierIdx, [
        Arrangement.remote,
      ]),
    ).toBeNull();
  });

  describe('several fitting places', () => {
    const CA2_ID = '00000000-0000-4000-8000-0000000000e3';
    /** A second Canada place, posted and first seen a week ago. */
    const ca2 = (closed: boolean) =>
      entry(CA2_ID, {
        countryCode: 'CA',
        postedAt: iso(NOW - 7 * DAY),
        firstSeenAt: iso(NOW - 7 * DAY),
        closed,
      });
    const three: ListingPlace[] = [
      ...listingPlaces,
      { rawItemId: CA2_ID, place: { kind: 'country', code: 'CA' } },
    ];
    const run = (list: PlaceEntry[]) =>
      fitPlaces(three, list, remoteProfile(['CA']), tierIdx, [
        Arrangement.remote,
      ]);

    it('reads the earliest of the fitting places', () => {
      expect(run([...entries, ca2(false)])).toEqual({
        fitSources: [CA_ID, CA2_ID],
        placePostedAt: new Date(NOW - 7 * DAY),
        placeFirstSeenAt: new Date(NOW - 7 * DAY),
      });
    });

    it('a closed place gives no posted time while one is open, but counts as seen', () => {
      expect(run([...entries, ca2(true)])).toEqual({
        fitSources: [CA_ID, CA2_ID],
        placePostedAt: new Date(NOW - 2 * 3_600_000),
        placeFirstSeenAt: new Date(NOW - 7 * DAY),
      });
    });

    it('every fitting place closed reads them all', () => {
      const closedCa = { ...entries[1], closed: true };
      expect(run([entries[0], closedCa, ca2(true)])).toEqual({
        fitSources: [CA_ID, CA2_ID],
        placePostedAt: new Date(NOW - 7 * DAY),
        placeFirstSeenAt: new Date(NOW - 7 * DAY),
      });
    });
  });

  it("an office arrangement reads the profile's places for it", () => {
    const profile: MatchProfile = {
      ...exampleProfile(),
      locations: { hybrid: [], onsite: [{ kind: 'country', code: 'CA' }] },
    };
    expect(
      fitPlaces(listingPlaces, entries, profile, tierIdx, [Arrangement.onsite])
        ?.fitSources,
    ).toEqual([CA_ID]);
    // Hybrid names no places: nothing fits.
    expect(
      fitPlaces(listingPlaces, entries, profile, tierIdx, [Arrangement.hybrid]),
    ).toBeNull();
  });

  it('an "OK too" place fits, as the location rule passes it', () => {
    const profile: MatchProfile = {
      ...remoteProfile(['MA']),
      remoteAlsoOk: [{ kind: 'country', code: 'CA' }],
    };
    expect(
      fitPlaces(listingPlaces, entries, profile, tierIdx, [Arrangement.remote])
        ?.fitSources,
    ).toEqual([CA_ID]);
  });

  it('no posted time among the fitting places leaves it null', () => {
    const undated = entries.map((e) => ({ ...e, postedAt: null }));
    expect(
      fitPlaces(listingPlaces, undated, remoteProfile(['CA']), tierIdx, [
        Arrangement.remote,
      ]),
    ).toEqual({
      fitSources: [CA_ID],
      placePostedAt: null,
      placeFirstSeenAt: new Date(NOW - 3_600_000),
    });
  });

  it('a job with one place is null', () => {
    expect(
      fitPlaces(
        listingPlaces.slice(1),
        entries.slice(1),
        remoteProfile(['CA']),
        tierIdx,
        [Arrangement.remote],
      ),
    ).toBeNull();
  });

  it('no listing places (facts of a job without a list) is null', () => {
    expect(
      fitPlaces([], entries, remoteProfile(['CA']), tierIdx, [
        Arrangement.remote,
      ]),
    ).toBeNull();
  });

  it('a profile that matches only through anywhere is null', () => {
    // Open anywhere, the job fits a Moroccan profile, but no listing place does.
    expect(
      fitPlaces(listingPlaces, entries, remoteProfile(['MA']), tierIdx, [
        Arrangement.remote,
      ]),
    ).toBeNull();
    // A profile wanting an office place worldwide fits every place: the job's times apply.
    const worldwide: MatchProfile = {
      ...exampleProfile(),
      locations: { hybrid: [], onsite: [{ kind: 'worldwide' }] },
    };
    expect(
      fitPlaces(listingPlaces, entries, worldwide, tierIdx, [
        Arrangement.onsite,
      ]),
    ).toBeNull();
  });

  it('a listing place that resolved to nothing fits: it could be the wanted one', () => {
    const unresolved: ListingPlace[] = [
      { rawItemId: US_ID, place: { kind: 'country', code: 'US' } },
      { rawItemId: CA_ID, place: null },
    ];
    // The US surely misses Canada; the unresolved place is kept.
    expect(
      fitPlaces(unresolved, entries, remoteProfile(['CA']), tierIdx, [
        Arrangement.remote,
      ])?.fitSources,
    ).toEqual([CA_ID]);
    // One fitting place and one unresolved: every place fits, the job's times apply.
    expect(
      fitPlaces(unresolved, entries, remoteProfile(['US']), tierIdx, [
        Arrangement.remote,
      ]),
    ).toBeNull();
  });

  it("a place that may overlap (a city with no id) fits: with one sure place it's null", () => {
    const maybe: ListingPlace[] = [
      { rawItemId: US_ID, place: { kind: 'country', code: 'CA' } },
      {
        rawItemId: CA_ID,
        place: {
          kind: 'city',
          name: 'Vancouver',
          countryCode: 'CA',
          cityId: null,
        },
      },
    ];
    expect(
      fitPlaces(maybe, entries, remoteProfile(['CA']), tierIdx, [
        Arrangement.remote,
      ]),
    ).toBeNull();
  });

  it('an entry with no listing place fits', () => {
    expect(
      fitPlaces(
        listingPlaces.slice(1),
        entries,
        remoteProfile(['CA']),
        tierIdx,
        [Arrangement.remote],
      ),
    ).toBeNull();
  });
});

describe('fitArrangements', () => {
  const opening = (
    arrangements: string[],
  ): JobFactsDocument['openings'][number] =>
    ({ arrangements }) as JobFactsDocument['openings'][number];
  const location = (
    openings: { decidedBy: string | null; outcome: string }[],
  ): Check =>
    ({
      rule: 'location',
      outcome: 'pass',
      detail: { tier: 1, openings },
    }) as unknown as Check;

  it('reads the arrangements that decided the passing openings', () => {
    expect(
      fitArrangements(
        [
          location([
            { decidedBy: 'onsite', outcome: 'pass' },
            { decidedBy: 'remote', outcome: 'fail' },
          ]),
        ],
        [opening(['onsite']), opening(['remote'])],
      ),
    ).toEqual(['onsite']);
  });

  it("falls back to the openings' arrangements, unstated as every one", () => {
    expect(
      fitArrangements(
        [location([{ decidedBy: null, outcome: 'fail' }])],
        [opening(['remote', 'hybrid'])],
      ),
    ).toEqual(['remote', 'hybrid']);
    expect(fitArrangements([], [opening(['unstated'])])).toEqual([
      'remote',
      'hybrid',
      'onsite',
    ]);
  });
});
