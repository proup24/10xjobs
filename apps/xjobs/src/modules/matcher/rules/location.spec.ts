import type {
  FactOpening as Opening,
  HiringScope,
} from 'src/modules/facts/schema/facts';
import type { PlaceVocabulary } from 'src/modules/facts/places/resolver';
import { combineFacts } from 'src/modules/facts/rules/combine';
import { listingFacts } from 'src/modules/facts/rules/listing';
import { fixtureDocument } from 'src/modules/processor/schema/fixture.testing';
import { Channel } from 'src/common/enums';
import type { PlaceEntry } from 'src/modules/ingest/normalize/merge';
import { checkLocation } from './location';
import {
  BENGALURU,
  CASABLANCA,
  OWNER_ALSO_OK,
  PARIS,
  exampleProfile,
  tierIdx as idx,
} from './fixtures.testing';
import type { MatchProfile } from './types';

/** The owner: lives in MA, OK too with US, CA, Europe, EU, EMEA, LATAM; office in Casablanca. */
const owner = (edit?: (p: MatchProfile) => void): MatchProfile => {
  const p = exampleProfile();
  p.workPlaces = ['MA'];
  p.remoteAlsoOk = OWNER_ALSO_OK;
  p.locations = {
    hybrid: [{ kind: 'city', id: CASABLANCA }],
    onsite: [{ kind: 'city', id: CASABLANCA }],
  };
  edit?.(p);
  return p;
};

const opening = (edit: Partial<Opening>): Opening => ({
  arrangements: ['remote'],
  places: [],
  listedPlaces: [],
  scope: { kind: 'unstated', places: [], quote: '' },
  timezones: [],
  quote: '',
  confidence: 'sure',
  arrangementSource: 'description',
  placesSource: 'description',
  scopeSource: 'description',
  ...edit,
});
const scope = (
  kind: HiringScope['kind'],
  places: HiringScope['places'] = [],
  quote = '',
): HiringScope => ({ kind, places, quote });
const city = (name: string, countryCode: string, cityId: string | null) => ({
  kind: 'city' as const,
  name,
  countryCode,
  cityId,
});
const paris = city('Paris', 'FR', PARIS);
const casablanca = city('Casablanca', 'MA', CASABLANCA);
const berlin = city('Berlin', 'DE', null);
const bengaluru = city('Bengaluru', 'IN', BENGALURU);
const country = (code: string) => ({ kind: 'country' as const, code });
/** The location check with no company place. */
const locate = (
  openings: Opening[],
  profile: MatchProfile,
  placeIdx: typeof idx,
) => checkLocation(openings, [], profile, placeIdx);
const remote = (edit: Partial<Opening> = {}) => opening(edit);
const hybrid = (edit: Partial<Opening> = {}) =>
  opening({ arrangements: ['hybrid'], ...edit });
const unstated = scope('unstated');
const stated = (places: HiringScope['places'], quote = 'q') =>
  scope('stated', places, quote);
const region = (code: string) => ({ kind: 'region' as const, code });
const detailTier = (c: { detail?: unknown }) =>
  (c.detail as { tier: number }).tier;

describe('checkLocation: tiers', () => {
  it('"hybrid or remote, Paris" for a profile with hybrid in MA is tier 2 through its remote part', () => {
    const p = owner((x) => {
      x.locations = { hybrid: [country('MA')], onsite: [] };
    });
    const c = locate(
      [opening({ arrangements: ['hybrid', 'remote'], places: [paris] })],
      p,
      idx,
    );
    expect(c).toMatchObject({
      outcome: 'pass',
      tier: 2,
      reason: 'Region not stated',
    });
    expect(detailTier(c)).toBe(2);
  });
  it('"Hybrid, Paris" fails, tier 4, naming the hybrid places', () => {
    const p = owner((x) => {
      x.locations = { hybrid: [country('MA')], onsite: [] };
    });
    const c = locate(
      [
        opening({
          arrangements: ['hybrid'],
          places: [paris],
          scope: scope('stated', [paris]),
        }),
      ],
      p,
      idx,
    );
    expect(c).toMatchObject({ outcome: 'fail', tier: 4, unsure: false });
    expect(c.reason).toBe(
      'job location (hybrid in Paris) is outside where you want to work (hybrid in MA)',
    );
  });
  it('"Onsite, Casablanca" is tier 1', () => {
    const c = locate(
      [opening({ arrangements: ['onsite'], places: [casablanca] })],
      owner(),
      idx,
    );
    expect(c).toMatchObject({
      outcome: 'pass',
      tier: 1,
      reason: 'onsite in Casablanca fits your onsite places',
    });
  });
  it('remote anywhere on CET ± 1 for a UTC+4 to UTC+5 profile fails on time zones, tier 4', () => {
    const p = owner((x) => {
      x.timezoneMin = 240;
      x.timezoneMax = 300;
    });
    const c = locate(
      [
        opening({
          scope: scope('anywhere'),
          timezones: [{ fromUtc: 0, toUtc: 2, label: 'CET ± 1 hour' }],
        }),
      ],
      p,
      idx,
    );
    expect(c).toMatchObject({ outcome: 'fail', tier: 4, unsure: false });
    expect(c.reason).toBe(
      'job location (remote, hiring anywhere) has time zones (UTC to UTC+2) outside yours (UTC+4 to UTC+5)',
    );
  });
  it('remote IN plus onsite Casablanca is tier 1, with no rejection reason (Review Focus 2)', () => {
    const c = locate(
      [
        opening({ scope: scope('stated', [country('IN')]) }),
        opening({ arrangements: ['onsite'], places: [casablanca] }),
      ],
      owner(),
      idx,
    );
    expect(c).toMatchObject({
      outcome: 'pass',
      tier: 1,
      reason: 'onsite in Casablanca fits your onsite places',
    });
    expect(c.detail).toMatchObject({
      tier: 1,
      openings: [
        { outcome: 'fail', tier: 4 },
        { outcome: 'pass', tier: 1 },
      ],
    });
  });
  it('an unsure description scope outside everything is an unsure tier-4 failure (Review Focus 3)', () => {
    const c = locate(
      [
        opening({
          scope: scope('stated', [country('IN')]),
          confidence: 'unsure',
        }),
      ],
      owner(),
      idx,
    );
    expect(c).toMatchObject({
      outcome: 'fail',
      unsure: true,
      unsureField: 'openings',
      tier: 4,
    });
  });
  it('a sure tier-4 failure names the scope and why it fails', () => {
    const c = locate(
      [
        opening({
          scope: scope('stated', [city('Bengaluru', 'IN', BENGALURU)]),
        }),
      ],
      owner(),
      idx,
    );
    expect(c).toMatchObject({ outcome: 'fail', tier: 4, unsure: false });
    expect(c.reason).toBe(
      'job location (remote, hiring in IN (Bengaluru)) hires only in Bengaluru; not where you live or can work',
    );
  });
  it('a stated scope in an OK-too place is still a tier-4 failure', () => {
    expect(
      locate(
        [opening({ scope: scope('stated', [country('US')]) })],
        owner(),
        idx,
      ),
    ).toMatchObject({
      outcome: 'fail',
      tier: 4,
      reason:
        'job location (remote, hiring in US) hires only in United States; not where you live or can work',
    });
  });
  it('the tier is the lowest among the openings that reach the outcome', () => {
    const c = locate(
      [opening({ scope: scope('stated', [country('US')]) }), opening({})],
      owner(),
      idx,
    );
    expect(c).toMatchObject({
      outcome: 'pass',
      tier: 2,
      reason: 'Region not stated',
    });
  });
  it('an unknown region is unknown, tier 2, never a failure', () => {
    expect(
      locate(
        [opening({ scope: scope('stated', [{ kind: 'region', code: 'XX' }]) })],
        owner(),
        idx,
      ),
    ).toMatchObject({
      outcome: 'unknown',
      tier: 2,
      reason: 'Region unclear',
    });
  });
  it('a LinkedIn scope is sure, whatever the opening confidence', () => {
    expect(
      locate(
        [
          opening({
            scope: scope('stated', [country('IN')]),
            scopeSource: 'linkedin',
            arrangementSource: 'linkedin',
            confidence: 'unsure',
          }),
        ],
        owner(),
        idx,
      ),
    ).toMatchObject({ outcome: 'fail', tier: 4, unsure: false });
  });
  it('a hinted scope says what hinted it', () => {
    expect(
      locate(
        [
          opening({
            scope: scope('hinted', [country('US')], '401(k) match'),
          }),
        ],
        owner(),
        idx,
      ).reason,
    ).toBe('Likely United States');
  });
  it('an opening with no arrangement and an anywhere scope reaches remote, tier 1', () => {
    // A v4 {["unstated"], [London; worldwide], mention} opening, translated.
    const c = locate(
      [
        opening({
          arrangements: ['unstated'],
          places: [city('London', 'GB', null)],
          scope: scope('anywhere'),
        }),
      ],
      owner(),
      idx,
    );
    expect(c).toMatchObject({
      outcome: 'pass',
      tier: 1,
      reason: 'open anywhere',
    });
  });
  it('a hybrid opening with no place is unknown, tier 2', () => {
    expect(
      locate([opening({ arrangements: ['hybrid'] })], owner(), idx),
    ).toMatchObject({ outcome: 'unknown', tier: 2 });
  });
  it('remote is always wanted, even with no office places', () => {
    const p = owner((x) => {
      x.locations = { hybrid: [], onsite: [] };
    });
    expect(locate([opening({})], p, idx)).toMatchObject({
      outcome: 'pass',
      tier: 2,
    });
  });
  it('an office opening fails on its arrangement alone when no office place is wanted', () => {
    const p = owner((x) => {
      x.locations = { hybrid: [], onsite: [] };
    });
    const c = locate(
      [
        opening({
          arrangements: ['onsite'],
          places: [casablanca],
          arrangementSource: 'linkedin',
        }),
      ],
      p,
      idx,
    );
    expect(c).toMatchObject({ outcome: 'fail', tier: 4, unsure: false });
    expect(c.reason).toBe(
      'job location (onsite in Casablanca) does not fit your wanted arrangements (remote)',
    );
  });
  it('stores the scope and tier per opening in the detail', () => {
    const c = locate(
      [opening({ scope: scope('hinted', [country('US')], '401(k)') })],
      owner(),
      idx,
    );
    expect(c.detail).toEqual({
      tier: 3,
      openings: [
        {
          arrangements: ['remote'],
          places: [],
          scope: scope('hinted', [country('US')], '401(k)'),
          timezones: [],
          decidedBy: 'remote',
          outcome: 'pass',
          tier: 3,
          unsure: false,
        },
      ],
    });
  });
});

describe('checkLocation: arrangements and office places', () => {
  it('an opening with no arrangement passes on an office place that fits', () => {
    expect(
      locate(
        [
          opening({
            arrangements: ['unstated'],
            places: [casablanca],
            placesSource: 'linkedin',
          }),
        ],
        owner(),
        idx,
      ),
    ).toMatchObject({ outcome: 'pass', tier: 1 });
  });
  it('an opening with no arrangement fails surely outside the office places, with its cause', () => {
    const c = locate(
      [
        opening({
          arrangements: ['unstated'],
          places: [berlin],
          placesSource: 'linkedin',
          confidence: 'unsure',
        }),
      ],
      owner(),
      idx,
    );
    expect(c).toMatchObject({ outcome: 'fail', unsure: false, tier: 4 });
    expect(c.reason).toBe(
      'no source states the arrangement, so it is checked as office-based: job location (unstated in Berlin) is outside where you want to work (hybrid or onsite in Casablanca)',
    );
  });
  it('stated plus unstated keeps every arrangement, so remote is reached', () => {
    expect(
      locate(
        [opening({ arrangements: ['onsite', 'unstated'], places: [berlin] })],
        owner(),
        idx,
      ),
    ).toMatchObject({ outcome: 'pass', tier: 2 });
  });
  it('hybrid and onsite read apart when their places differ, with time zones too', () => {
    const p = owner((x) => {
      x.locations.onsite = [country('FR')];
      x.timezoneMin = 0;
      x.timezoneMax = 90;
    });
    const c = locate(
      [
        opening({ arrangements: ['hybrid', 'onsite'], places: [berlin] }),
        opening({
          scope: scope('anywhere'),
          timezones: [{ fromUtc: -5.5, toUtc: -4, label: 'Americas' }],
        }),
      ],
      p,
      idx,
    );
    expect(c.outcome).toBe('fail');
    expect(c.reason).toBe(
      'job location (hybrid/onsite in Berlin; remote, hiring anywhere) is outside where you want to work (hybrid in Casablanca; onsite in FR) and has time zones (UTC-5:30 to UTC-4) outside yours (UTC to UTC+1:30)',
    );
  });
});

describe('checkLocation: unsure', () => {
  const onsiteBerlin = (edit: Partial<Opening>) =>
    opening({
      arrangements: ['onsite'],
      places: [berlin],
      scope: scope('stated', [berlin]),
      ...edit,
    });

  it('an unsure description office place that does not fit is unsure', () => {
    expect(
      locate([onsiteBerlin({ confidence: 'unsure' })], owner(), idx),
    ).toMatchObject({ outcome: 'fail', unsure: true, unsureField: 'openings' });
  });
  it('a sure opening that does not fit is sure', () => {
    expect(locate([onsiteBerlin({})], owner(), idx)).toMatchObject({
      outcome: 'fail',
      unsure: false,
      unsureField: null,
    });
  });
  it('an unsure description arrangement is sure when no arrangement would fit the LinkedIn place', () => {
    expect(
      locate(
        [
          onsiteBerlin({
            places: [bengaluru],
            scope: scope('stated', [bengaluru]),
            confidence: 'unsure',
            placesSource: 'linkedin',
            scopeSource: 'linkedin',
          }),
        ],
        owner(),
        idx,
      ),
    ).toMatchObject({ outcome: 'fail', unsure: false });
  });
  it('the same opening in Berlin is sure: remote from Berlin no longer fits through an OK-too place', () => {
    expect(
      locate(
        [
          onsiteBerlin({
            confidence: 'unsure',
            placesSource: 'linkedin',
            scopeSource: 'linkedin',
          }),
        ],
        owner(),
        idx,
      ),
    ).toMatchObject({ outcome: 'fail', unsure: false });
  });
  it('an unsure description arrangement ruling out remote is unsure when remote might fit', () => {
    expect(
      locate(
        [
          onsiteBerlin({
            confidence: 'unsure',
            placesSource: 'linkedin',
            scope: scope('unstated'),
          }),
        ],
        owner(),
        idx,
      ),
    ).toMatchObject({ outcome: 'fail', unsure: true });
  });
  it('an unsure remote time zone that does not fit is unsure', () => {
    expect(
      locate(
        [
          opening({
            scope: scope('anywhere'),
            timezones: [{ fromUtc: -8, toUtc: -6, label: 'x' }],
            confidence: 'unsure',
          }),
        ],
        owner(),
        idx,
      ),
    ).toMatchObject({ outcome: 'fail', unsure: true, tier: 4 });
  });
  it('any unsure failing opening makes the failure unsure', () => {
    expect(
      locate(
        [onsiteBerlin({}), onsiteBerlin({ confidence: 'unsure' })],
        owner(),
        idx,
      ),
    ).toMatchObject({ outcome: 'fail', unsure: true });
  });
  const unsureAnywhere = (edit: Partial<Opening> = {}) =>
    opening({
      arrangements: ['unstated'],
      places: [city('London', 'GB', null)],
      scope: scope('anywhere'),
      confidence: 'unsure',
      ...edit,
    });
  it('an unsure opening with no arrangement, open anywhere, failing on time zones is unsure, tier 4', () => {
    expect(
      locate(
        [
          unsureAnywhere({
            timezones: [{ fromUtc: -8, toUtc: -6, label: 'x' }],
          }),
        ],
        owner(),
        idx,
      ),
    ).toMatchObject({
      outcome: 'fail',
      unsure: true,
      unsureField: 'openings',
      tier: 4,
    });
  });
  it('an unsure opening with no arrangement, open anywhere, that passes is unsure', () => {
    expect(locate([unsureAnywhere()], owner(), idx)).toMatchObject({
      outcome: 'pass',
      unsure: true,
      tier: 1,
    });
  });
  it('a sure such opening stays sure', () => {
    expect(
      locate(
        [
          unsureAnywhere({
            confidence: 'sure',
            timezones: [{ fromUtc: -8, toUtc: -6, label: 'x' }],
          }),
        ],
        owner(),
        idx,
      ),
    ).toMatchObject({ outcome: 'fail', unsure: false });
  });
  it('a pass resting on an unsure description part is unsure', () => {
    expect(
      locate(
        [opening({ scope: scope('anywhere'), confidence: 'unsure' })],
        owner(),
        idx,
      ),
    ).toMatchObject({ outcome: 'pass', unsure: true, tier: 1 });
  });
});

describe('checkLocation: one posting listed in a city and its country', () => {
  const BERLIN = '00000000-0000-4000-8000-0000000000f1';
  const MUNICH = '00000000-0000-4000-8000-0000000000f2';
  const vocab: PlaceVocabulary = {
    regions: new Set(),
    countries: new Set(['DE']),
    cities: new Map([
      ['DE|berlin', BERLIN],
      ['DE|munich', MUNICH],
    ]),
    countryNames: new Map(),
    cityCountries: new Map(),
    cityNames: new Map([
      [BERLIN, 'Berlin'],
      [MUNICH, 'Munich'],
    ]),
    regionCountries: new Map(),
  };
  const placeIdx = {
    ...idx,
    countryOfCity: new Map([
      ...idx.countryOfCity,
      [BERLIN, 'DE'],
      [MUNICH, 'DE'],
    ]),
  };
  const entry = (rawItemId: string, city: string | null): PlaceEntry => ({
    rawItemId,
    channel: Channel.LINKEDIN_JOB_BOARD,
    location: null,
    city,
    state: null,
    countryCode: 'DE',
    regionCode: null,
    geoId: null,
    applyUrl: null,
    postingUrl: `https://example.com/${rawItemId}`,
    closed: false,
    postedAt: null,
    firstSeenAt: '2026-12-16T00:00:00.000Z',
  });

  it('a profile wanting onsite only in Munich is not qualified by the Germany source', () => {
    const silent = {
      ...fixtureDocument(),
      arrangement: { ...fixtureDocument().arrangement, value: 'unstated' },
      openings: [
        {
          arrangements: ['unstated'],
          places: [],
          scope: { kind: 'unstated' as const, places: [], quote: '' },
          timezones: [],
          quote: '',
          confidence: 'sure' as const,
          decidedBy: 'generator' as const,
        },
      ],
    };
    const { facts } = combineFacts({
      extraction: silent,
      listing: listingFacts(
        {
          workplaceType: 'onsite',
          countryCode: 'DE',
          regionCode: null,
          city: 'Berlin',
          geoId: null,
          location: null,
          salaryMin: null,
          salaryMax: null,
          salaryCurrency: null,
          salaryPeriod: null,
          salaryProvidedByEmployer: null,
          experienceLevel: null,
          contractType: null,
          expiresAt: null,
          places: [entry('r1', 'Berlin'), entry('r2', null)],
        },
        vocab,
      ),
      vocab,
      now: new Date('2026-12-16T00:00:00Z'),
      descriptionText: null,
    });
    expect(facts.openings.map((o) => o.places)).toEqual([
      [{ kind: 'city', name: 'Berlin', countryCode: 'DE', cityId: BERLIN }],
    ]);
    const munich = owner((x) => {
      x.locations = { hybrid: [], onsite: [{ kind: 'city', id: MUNICH }] };
    });
    expect(locate(facts.openings, munich, placeIdx).outcome).toBe('fail');
  });
});

describe('checkLocation: short labels and the tier-2 rank', () => {
  it('Codebase: remote, unstated, listed in US is tier 2 rank 1', () => {
    const r = checkLocation(
      [remote({ scope: unstated, listedPlaces: [country('US')] })],
      [],
      owner(),
      idx,
    );
    expect(r).toMatchObject({
      outcome: 'pass',
      tier: 2,
      rank: 1,
      reason: 'Region not stated',
    });
  });
  it('remote, unstated, listed in India is tier 2 rank 2', () =>
    expect(
      checkLocation(
        [remote({ scope: unstated, listedPlaces: [country('IN')] })],
        [],
        owner(),
        idx,
      ),
    ).toMatchObject({ tier: 2, rank: 2 }));
  it('company location in an OK-too place gives rank 1', () =>
    expect(
      checkLocation(
        [remote({ scope: unstated })],
        [region('EUROPE')],
        owner(),
        idx,
      ).rank,
    ).toBe(1));
  it('a hybrid opening with no office does not take rank 1 from the company place', () =>
    expect(
      checkLocation([hybrid({ places: [] })], [region('EUROPE')], owner(), idx),
    ).toMatchObject({ tier: 2, rank: 2 }));
  it('a stated scope never gets rank 1 from the company place', () =>
    expect(
      checkLocation(
        [remote({ scope: stated([country('IN')]) })],
        [country('US')],
        owner(),
        idx,
      ),
    ).toMatchObject({ tier: 4, rank: 2 }));
  it('Qualio: stated Ireland is rejected, tier 4', () =>
    expect(
      checkLocation(
        [remote({ scope: stated([country('IE')]) })],
        [],
        owner(),
        idx,
      ),
    ).toMatchObject({ outcome: 'fail', tier: 4, rank: 2 }));
  it('one opening stated outside and one unstated: tier 2, not rejected', () =>
    expect(
      checkLocation(
        [
          remote({ scope: stated([country('US')]) }),
          remote({ scope: unstated }),
        ],
        [],
        owner(),
        idx,
      ),
    ).toMatchObject({ outcome: 'pass', tier: 2 }));
  it('hybrid with no office place: Office not stated', () =>
    expect(
      checkLocation([hybrid({ places: [] })], [], owner(), idx).reason,
    ).toBe('Office not stated'));
  it('hybrid in a region that may hold Morocco: May fit: <names>', () =>
    expect(
      checkLocation([hybrid({ places: [region('AFRICA')] })], [], owner(), idx)
        .reason,
    ).toBe('May fit: Africa'));
  it('an unsure stated scope that would reject still goes to review', () =>
    expect(
      checkLocation(
        [remote({ scope: stated([country('US')]), confidence: 'unsure' })],
        [],
        owner(),
        idx,
      ),
    ).toMatchObject({ outcome: 'fail', unsure: true }));
  it('an opening that failed on time zones does not lend its listed place to another opening', () =>
    expect(
      checkLocation(
        [
          remote({
            scope: unstated,
            listedPlaces: [country('US')],
            timezones: [{ fromUtc: 8, toUtc: 10, label: 'far east' }],
          }),
          remote({ scope: unstated }),
        ],
        [],
        owner(),
        idx,
      ),
    ).toMatchObject({ outcome: 'pass', tier: 2, rank: 2 }));
  it('a hybrid opening listed in an OK-too place does not rank a plain remote opening', () =>
    expect(
      checkLocation(
        [
          hybrid({ scope: unstated, listedPlaces: [country('US')] }),
          remote({ scope: unstated }),
        ],
        [],
        owner(),
        idx,
      ),
    ).toMatchObject({ tier: 2, rank: 2 }));
});
