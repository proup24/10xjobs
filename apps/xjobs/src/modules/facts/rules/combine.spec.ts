import type {
  ExtractionDocument as ExtractionDocumentV5,
  Opening as OpeningV5,
} from '../../processor/schema/extraction';
// Most cases below read a version 4 extraction, translated by `translateOpening`.
import type {
  ExtractionDocumentV4 as ExtractionDocument,
  OpeningV4 as Opening,
} from '../../processor/schema/extraction-v4';
import { fixtureDocument as fixtureDocumentV5 } from '../../processor/schema/fixture.testing';
import { fixtureDocumentV4 as fixtureDocument } from '../../processor/schema/fixture-v4.testing';
import type { PlaceVocabulary, ResolvedPlace } from '../places/resolver';
import { jobFactsDocumentSchema } from '../schema/facts';
import { combineFacts, samePlace } from './combine';
import type { ListingFacts } from './listing';

const vocab: PlaceVocabulary = {
  regions: new Set(['EU', 'EMEA', 'NORTH_AMERICA']),
  countries: new Set(['FR', 'US', 'DE']),
  cities: new Map([
    ['FR|paris', 'c-paris'],
    ['FR|lyon', 'c-lyon'],
  ]),
  countryNames: new Map(),
  cityCountries: new Map(),
  cityNames: new Map([
    ['c-paris', 'Paris'],
    ['c-lyon', 'Lyon'],
  ]),
  regionCountries: new Map([
    ['EU', new Set(['FR', 'DE'])],
    ['EMEA', new Set(['FR', 'DE', 'MA'])],
    ['NORTH_AMERICA', new Set(['US'])],
  ]),
};

const NOW = new Date('2026-11-12T12:00:00Z');

/** `place` is the one listing place of a one-place job; `places` sets several. */
const listing = ({
  place = null,
  ...p
}: Partial<ListingFacts> & {
  place?: ResolvedPlace | null;
} = {}): ListingFacts => ({
  arrangement: null,
  places: place ? [place] : [],
  listingPlaces: [],
  locationText: null,
  salary: null,
  experienceLevel: null,
  contractText: null,
  expiresAt: null,
  ...p,
});

const opening = (p: Partial<Opening> = {}): Opening => ({
  arrangements: ['unstated'],
  places: [],
  placeStrictness: 'unstated',
  timezones: [],
  quote: '',
  confidence: 'sure',
  decidedBy: 'generator',
  ...p,
});

const paris: Opening['places'][number] = {
  kind: 'city',
  name: 'Paris',
  countryCode: 'FR',
  cityId: null,
};

function doc(
  p: Partial<ExtractionDocument> & { arrangementValue?: string } = {},
): ExtractionDocument {
  const base = fixtureDocument();
  const { arrangementValue, ...rest } = p;
  if (arrangementValue !== undefined)
    base.arrangement = {
      ...base.arrangement,
      value: arrangementValue,
      quote: `${arrangementValue} quote`,
    };
  return { ...base, ...rest };
}

const combine = (
  extraction: ExtractionDocument | ExtractionDocumentV5,
  l: ListingFacts,
) =>
  combineFacts({
    extraction,
    listing: l,
    vocab,
    now: NOW,
    descriptionText: null,
  });

describe('combineFacts', () => {
  it('description arrangement wins and a disagreement is a conflict', () => {
    const { facts, conflicts } = combine(
      doc({
        arrangementValue: 'hybrid',
        openings: [
          opening({ arrangements: ['hybrid'], quote: 'hybrid in Paris' }),
          opening({ arrangements: ['unstated'], quote: 'also hiring' }),
        ],
      }),
      listing({ arrangement: 'onsite' }),
    );
    expect(facts.arrangement).toMatchObject({
      value: 'hybrid',
      source: 'description',
    });
    expect(conflicts).toEqual([
      {
        field: 'arrangement',
        listingValue: 'onsite',
        descriptionValue: ['hybrid'],
        quote: 'hybrid in Paris',
        winner: 'description',
      },
    ]);
  });

  it('listing fills an unstated arrangement', () => {
    const { facts, conflicts } = combine(
      doc({ arrangementValue: 'unstated', openings: [opening()] }),
      listing({
        arrangement: 'remote',
        place: { kind: 'country', code: 'US' },
        locationText: 'United States',
      }),
    );
    expect(facts.openings).toEqual([
      {
        arrangements: ['remote'],
        places: [],
        listedPlaces: [{ kind: 'country', code: 'US' }],
        scope: { kind: 'unstated', places: [], quote: '' },
        timezones: [],
        arrangementSource: 'linkedin',
        placesSource: 'linkedin',
        scopeSource: 'linkedin',
        confidence: 'sure',
        quote: expect.stringContaining('Listing'),
      },
    ]);
    expect(facts.arrangement).toMatchObject({
      value: 'remote',
      source: 'linkedin',
      confidence: 'sure',
    });
    expect(conflicts).toEqual([]);
  });

  it('listing gives an unstated opening without a place when it has only an arrangement', () => {
    const { facts } = combine(
      doc({ arrangementValue: 'unstated', openings: [opening()] }),
      listing({ arrangement: 'remote' }),
    );
    expect(facts.openings).toMatchObject([
      {
        arrangements: ['remote'],
        places: [],
        scope: { kind: 'unstated' },
        arrangementSource: 'linkedin',
        placesSource: 'linkedin',
      },
    ]);
  });

  it('listing supplies only the place when the description states the arrangement', () => {
    const { facts, conflicts } = combine(
      doc({
        arrangementValue: 'remote',
        openings: [
          opening({
            arrangements: ['remote'],
            confidence: 'unsure',
            quote: 'remote-first',
          }),
        ],
      }),
      listing({
        arrangement: 'remote',
        place: { kind: 'country', code: 'US' },
      }),
    );
    expect(facts.openings).toEqual([
      {
        arrangements: ['remote'],
        places: [],
        listedPlaces: [{ kind: 'country', code: 'US' }],
        scope: { kind: 'unstated', places: [], quote: '' },
        timezones: [],
        arrangementSource: 'description',
        placesSource: 'description',
        scopeSource: 'description',
        confidence: 'unsure',
        quote: expect.stringContaining('remote-first'),
      },
    ]);
    expect(facts.arrangement).toMatchObject({
      value: 'remote',
      source: 'description',
    });
    expect(conflicts).toEqual([]);
  });

  it('keeps the description openings when the listing has no place', () => {
    const openings = [opening({ arrangements: ['remote'] })];
    const { facts } = combine(
      doc({ arrangementValue: 'remote', openings }),
      listing({ arrangement: 'remote' }),
    );
    expect(facts.openings).toMatchObject([
      {
        arrangements: ['remote'],
        places: [],
        arrangementSource: 'description',
        placesSource: 'description',
      },
    ]);
  });

  it('a description place elsewhere is a conflict, not a second opening', () => {
    const lyon = {
      kind: 'city' as const,
      name: 'Lyon',
      countryCode: 'FR',
      cityId: 'c-lyon',
    };
    const { facts, conflicts } = combine(
      doc({
        arrangementValue: 'onsite',
        openings: [
          opening({
            arrangements: ['onsite'],
            places: [paris],
            placeStrictness: 'limit',
            quote: 'based in Paris',
          }),
        ],
      }),
      listing({ arrangement: 'onsite', place: lyon }),
    );
    expect(facts.openings).toHaveLength(1);
    expect(facts.openings[0]).toMatchObject({
      places: [
        { kind: 'city', name: 'Paris', countryCode: 'FR', cityId: 'c-paris' },
      ],
      arrangementSource: 'description',
      placesSource: 'description',
    });
    expect(conflicts).toEqual([
      {
        field: 'places',
        listingValue: lyon,
        descriptionValue: [
          { kind: 'city', name: 'Paris', countryCode: 'FR', cityId: 'c-paris' },
        ],
        quote: 'based in Paris',
        winner: 'description',
      },
    ]);
  });

  it('a description place inside the listing country is no conflict', () => {
    const { conflicts } = combine(
      doc({
        arrangementValue: 'onsite',
        openings: [
          opening({
            arrangements: ['onsite'],
            places: [paris],
            placeStrictness: 'limit',
          }),
        ],
      }),
      listing({
        arrangement: 'onsite',
        place: { kind: 'country', code: 'FR' },
      }),
    );
    expect(conflicts).toEqual([]);
  });

  it('a country inside a listing region, and a region sharing countries, is no conflict', () => {
    for (const place of [
      { kind: 'country' as const, code: 'FR' },
      { kind: 'worldwide' as const },
    ]) {
      const { conflicts } = combine(
        doc({
          arrangementValue: 'remote',
          openings: [
            opening({
              arrangements: ['remote'],
              places: [place],
              placeStrictness: 'limit',
            }),
          ],
        }),
        listing({ place: { kind: 'region', code: 'EU' } }),
      );
      expect(conflicts).toEqual([]);
    }
  });

  it('the listing place fills an opening that has only a time zone (Mo Works)', () => {
    const tz = { fromUtc: 8, toUtc: 11, label: 'Australia' };
    const { facts, conflicts } = combine(
      doc({
        arrangementValue: 'unstated',
        openings: [opening({ timezones: [tz] })],
      }),
      listing({
        arrangement: 'onsite',
        place: { kind: 'country', code: 'EG' },
        locationText: 'Cairo, Egypt',
      }),
    );
    expect(facts.openings).toEqual([
      {
        arrangements: ['onsite'],
        places: [{ kind: 'country', code: 'EG' }],
        listedPlaces: [],
        scope: { kind: 'unstated', places: [], quote: '' },
        timezones: [tz],
        quote: 'Listing: Cairo, Egypt',
        confidence: 'sure',
        arrangementSource: 'linkedin',
        placesSource: 'linkedin',
        scopeSource: 'description',
      },
    ]);
    expect(conflicts.filter((c) => c.field === 'places')).toEqual([]);
  });

  it('the listing place fills a placeless opening beside a placed one (Nourish)', () => {
    const { facts } = combine(
      doc({
        arrangementValue: 'hybrid',
        openings: [
          opening({
            arrangements: ['hybrid'],
            places: [paris],
            placeStrictness: 'label',
            quote: 'hybrid out of Paris',
          }),
          opening({
            arrangements: ['remote'],
            quote: 'also welcomes remote candidacy',
          }),
        ],
      }),
      listing({
        arrangement: 'remote',
        place: { kind: 'country', code: 'US' },
        locationText: 'New York, NY',
      }),
    );
    expect(facts.openings).toMatchObject([
      {
        arrangements: ['hybrid'],
        places: [{ name: 'Paris' }],
        placesSource: 'description',
      },
      {
        arrangements: ['remote'],
        places: [],
        scope: { kind: 'unstated', places: [] },
        listedPlaces: [{ kind: 'country', code: 'US' }],
        scopeSource: 'description',
        quote: 'also welcomes remote candidacy',
      },
    ]);
  });

  it('a mentioned region is company-only, so the listing place becomes the office (01a207aa)', () => {
    const { facts } = combine(
      doc({
        arrangementValue: 'unstated',
        openings: [
          opening({
            places: [{ kind: 'region', code: 'EMEA' }],
            placeStrictness: 'mention',
            quote: 'deliver managed solutions across EMEA',
          }),
        ],
      }),
      listing({
        arrangement: 'hybrid',
        place: { kind: 'country', code: 'DK' },
        locationText: 'Copenhagen, Denmark',
      }),
    );
    expect(facts.openings).toEqual([
      expect.objectContaining({
        arrangements: ['hybrid'],
        places: [{ kind: 'country', code: 'DK' }],
        scope: { kind: 'unstated', places: [], quote: '' },
        arrangementSource: 'linkedin',
        placesSource: 'linkedin',
      }),
    ]);
    expect(facts.companyLocation).toEqual({
      places: [{ kind: 'region', code: 'EMEA' }],
      quote: 'deliver managed solutions across EMEA',
    });
  });

  it('a mentioned region goes to the company location, and a mentioned city stays on an office one', () => {
    const { facts } = combine(
      doc({
        arrangementValue: 'unstated',
        openings: [
          opening({
            arrangements: ['remote'],
            places: [{ kind: 'region', code: 'EMEA' }],
            placeStrictness: 'mention',
          }),
          opening({
            arrangements: ['onsite'],
            places: [paris],
            placeStrictness: 'mention',
          }),
        ],
      }),
      listing({
        arrangement: 'hybrid',
        place: { kind: 'country', code: 'DK' },
        locationText: 'Copenhagen, Denmark',
      }),
    );
    expect(facts.openings).toMatchObject([
      {
        places: [],
        scope: { kind: 'unstated', places: [] },
        listedPlaces: [{ kind: 'country', code: 'DK' }],
        scopeSource: 'description',
      },
      {
        places: [{ name: 'Paris' }],
        scope: { kind: 'unstated' },
        placesSource: 'description',
      },
    ]);
    expect(facts.companyLocation.places).toEqual([
      { kind: 'region', code: 'EMEA' },
    ]);
  });

  it('a time-zone-only opening stays placeless when the listing has no place', () => {
    const tz = { fromUtc: 0, toUtc: 2, label: 'European time zones' };
    const { facts, conflicts } = combine(
      doc({
        arrangementValue: 'remote',
        openings: [opening({ arrangements: ['remote'], timezones: [tz] })],
      }),
      listing({ arrangement: 'remote' }),
    );
    expect(facts.openings).toMatchObject([
      { places: [], scope: { kind: 'unstated' }, placesSource: 'description' },
    ]);
    expect(conflicts.filter((c) => c.field === 'places')).toEqual([]);
  });

  it('an unstated opening with places takes the listing arrangement and keeps its places', () => {
    const { facts } = combine(
      doc({
        arrangementValue: 'unstated',
        openings: [
          opening({
            places: [paris],
            placeStrictness: 'limit',
            quote: 'based in Paris',
            confidence: 'unsure',
          }),
          opening({
            arrangements: ['hybrid'],
            places: [paris],
            placeStrictness: 'label',
          }),
        ],
      }),
      listing({ arrangement: 'remote' }),
    );
    expect(facts.openings).toEqual([
      {
        arrangements: ['remote'],
        places: [{ ...paris, cityId: 'c-paris' }],
        listedPlaces: [],
        scope: {
          kind: 'stated',
          places: [{ ...paris, cityId: 'c-paris' }],
          quote: 'based in Paris',
        },
        timezones: [],
        quote: 'based in Paris',
        confidence: 'unsure',
        arrangementSource: 'linkedin',
        placesSource: 'description',
        scopeSource: 'description',
      },
      expect.objectContaining({
        arrangements: ['hybrid'],
        arrangementSource: 'description',
        placesSource: 'description',
      }),
    ]);
  });

  describe('place overlap', () => {
    const placesConflicts = (
      described: Opening['places'][number],
      listed: ResolvedPlace,
    ) =>
      combine(
        doc({
          arrangementValue: 'remote',
          openings: [
            opening({
              arrangements: ['remote'],
              places: [described],
              placeStrictness: 'limit',
            }),
          ],
        }),
        listing({ place: listed }),
      ).conflicts.filter((c) => c.field === 'places');

    it('regions overlap when they share a country, not when disjoint', () => {
      expect(
        placesConflicts(
          { kind: 'region', code: 'EMEA' },
          { kind: 'region', code: 'EU' },
        ),
      ).toEqual([]);
      expect(
        placesConflicts(
          { kind: 'region', code: 'NORTH_AMERICA' },
          { kind: 'region', code: 'EU' },
        ),
      ).toHaveLength(1);
    });

    it('a city with no id matches by country and folded name', () => {
      const listed = {
        kind: 'city' as const,
        name: 'Vélizy-Villacoublay',
        countryCode: 'FR',
        cityId: 'c-velizy',
      };
      expect(
        placesConflicts(
          {
            kind: 'city',
            name: 'velizy villacoublay',
            countryCode: 'FR',
            cityId: null,
          },
          listed,
        ),
      ).toEqual([]);
      expect(
        placesConflicts(
          { kind: 'city', name: 'Versailles', countryCode: 'FR', cityId: null },
          listed,
        ),
      ).toHaveLength(1);
      expect(
        placesConflicts(
          {
            kind: 'city',
            name: 'Vélizy-Villacoublay',
            countryCode: 'BE',
            cityId: null,
          },
          listed,
        ),
      ).toHaveLength(1);
    });

    it('a city with no country is not inside a country', () => {
      expect(
        placesConflicts(
          { kind: 'city', name: 'Paris', countryCode: null, cityId: null },
          { kind: 'country', code: 'FR' },
        ),
      ).toHaveLength(1);
    });
  });

  describe("the description's top-level arrangement", () => {
    const top = (
      value: string,
      confidence: 'sure' | 'unsure',
      quote: string,
    ): ExtractionDocument['arrangement'] => ({
      ...fixtureDocument().arrangement,
      value,
      confidence,
      quote,
    });

    it('fills unstated openings before the listing, and the listing disagreeing is a conflict', () => {
      const { facts, conflicts } = combine(
        doc({
          arrangement: top('hybrid', 'unsure', 'hybrid, 2 days a week'),
          openings: [opening()],
        }),
        listing({ arrangement: 'remote' }),
      );
      expect(facts.openings).toEqual([
        {
          arrangements: ['hybrid'],
          places: [],
          listedPlaces: [],
          scope: { kind: 'unstated', places: [], quote: '' },
          timezones: [],
          quote: '',
          confidence: 'unsure',
          arrangementSource: 'description',
          placesSource: 'description',
          scopeSource: 'description',
        },
      ]);
      expect(facts.arrangement).toMatchObject({
        value: 'hybrid',
        source: 'description',
      });
      expect(conflicts).toEqual([
        {
          field: 'arrangement',
          listingValue: 'remote',
          descriptionValue: ['hybrid'],
          quote: 'hybrid, 2 days a week',
          winner: 'description',
        },
      ]);
    });

    it('is the arrangement of the listing-built opening, which keeps the listing place', () => {
      const { facts, conflicts } = combine(
        doc({
          arrangement: top('onsite', 'sure', 'in the office'),
          openings: [opening()],
        }),
        listing({
          arrangement: 'remote',
          place: { kind: 'country', code: 'US' },
          locationText: 'United States',
        }),
      );
      expect(facts.openings).toEqual([
        {
          arrangements: ['onsite'],
          places: [{ kind: 'country', code: 'US' }],
          listedPlaces: [],
          scope: { kind: 'unstated', places: [], quote: '' },
          timezones: [],
          quote: expect.stringContaining('Listing: United States'),
          confidence: 'sure',
          arrangementSource: 'description',
          placesSource: 'linkedin',
          scopeSource: 'linkedin',
        },
      ]);
      expect(conflicts.map((c) => c.field)).toEqual(['arrangement']);
    });

    it('an opening that states its own arrangement keeps it', () => {
      const { facts } = combine(
        doc({
          arrangementValue: 'hybrid',
          openings: [
            opening({ arrangements: ['remote'] }),
            opening({ quote: 'other' }),
          ],
        }),
        listing({ arrangement: 'onsite' }),
      );
      expect(facts.openings.map((o) => o.arrangements)).toEqual([
        ['remote'],
        ['hybrid'],
      ]);
      expect(facts.openings.map((o) => o.arrangementSource)).toEqual([
        'description',
        'description',
      ]);
    });

    it("unstated at the top, the openings' stated arrangement is the arrangement, not the listing's", () => {
      const { facts } = combine(
        doc({
          arrangementValue: 'unstated',
          openings: [
            opening({
              arrangements: ['remote'],
              confidence: 'unsure',
              quote: 'fully remote',
            }),
            opening({ arrangements: ['remote'], quote: 'remote in EU' }),
          ],
        }),
        listing({ arrangement: 'onsite' }),
      );
      expect(facts.arrangement).toEqual({
        value: 'remote',
        source: 'description',
        confidence: 'unsure',
        quote: 'fully remote | remote in EU',
      });
    });

    it('unstated at the top, openings stating several arrangements leave it unstated, from the description', () => {
      const { facts } = combine(
        doc({
          arrangementValue: 'unstated',
          openings: [
            opening({ arrangements: ['remote'], quote: 'remote in EU' }),
            opening({ arrangements: ['onsite'], quote: 'onsite in Paris' }),
          ],
        }),
        listing({ arrangement: 'onsite' }),
      );
      expect(facts.arrangement).toEqual({
        value: 'unstated',
        source: 'description',
        confidence: 'sure',
        quote: 'remote in EU | onsite in Paris',
      });
    });
  });

  it('unstated at the top, openings stating several arrangements with one unsure leave it unstated, least sure', () => {
    const { facts } = combine(
      doc({
        arrangementValue: 'unstated',
        openings: [
          opening({ arrangements: ['remote'], quote: 'remote in EU' }),
          opening({
            arrangements: ['hybrid'],
            confidence: 'unsure',
            quote: 'hybrid in Paris',
          }),
        ],
      }),
      listing({ arrangement: 'onsite' }),
    );
    expect(facts.arrangement).toEqual({
      value: 'unstated',
      source: 'description',
      confidence: 'unsure',
      quote: 'remote in EU | hybrid in Paris',
    });
  });

  it('carries engagement and contract months from the description, for display', () => {
    const base = doc();
    const d = doc({
      engagement: { ...base.engagement, value: 'contractor', quote: 'B2B' },
      contractMonths: {
        ...base.contractMonths,
        value: 6,
        quote: '6-month contract',
      },
    });
    const { facts } = combine(d, listing());
    expect(facts.engagement).toEqual({
      value: 'contractor',
      confidence: d.engagement.confidence,
      source: 'description',
      quote: 'B2B',
    });
    expect(facts.contractMonths).toEqual({
      value: 6,
      confidence: d.contractMonths.confidence,
      source: 'description',
      quote: '6-month contract',
    });
    expect(jobFactsDocumentSchema.parse(facts)).toEqual(facts);
  });

  it('seniority is never filled from the listing', () => {
    const base = doc();
    const { facts, conflicts } = combine(
      doc({ seniority: { ...base.seniority, value: 'unstated' } }),
      listing({ experienceLevel: 'Mid-Senior level' }),
    );
    expect(facts.seniority).toMatchObject({
      value: 'unstated',
      source: 'description',
    });
    expect(conflicts).toEqual([]);
  });

  it('seniority junior against Mid-Senior level is a conflict, senior is not', () => {
    const base = doc();
    const junior = combine(
      doc({
        seniority: { ...base.seniority, value: 'junior', quote: 'junior dev' },
      }),
      listing({ experienceLevel: 'Mid-Senior level' }),
    );
    expect(junior.facts.seniority.value).toBe('junior');
    expect(junior.conflicts).toEqual([
      {
        field: 'seniority',
        listingValue: 'Mid-Senior level',
        descriptionValue: 'junior',
        quote: 'junior dev',
        winner: 'description',
      },
    ]);
    const senior = combine(
      doc({ seniority: { ...base.seniority, value: 'senior' } }),
      listing({ experienceLevel: 'Mid-Senior level' }),
    );
    expect(senior.conflicts).toEqual([]);
    const noEvidence = combine(
      doc({ seniority: { ...base.seniority, value: 'junior' } }),
      listing({ experienceLevel: 'Not Applicable' }),
    );
    expect(noEvidence.conflicts).toEqual([]);
  });

  it('contract type is never filled from the listing, but contract against Full-time is a conflict', () => {
    const base = doc();
    const unstated = combine(
      doc({ contractType: { ...base.contractType, value: null } }),
      listing({ contractText: 'Full-time' }),
    );
    expect(unstated.facts.contractType).toMatchObject({
      value: null,
      source: 'description',
    });
    expect(unstated.conflicts).toEqual([]);

    const contract = combine(
      doc({
        contractType: {
          ...base.contractType,
          value: 'contract',
          quote: '6-month contract',
        },
      }),
      listing({ contractText: 'Full-time' }),
    );
    expect(contract.facts.contractType.value).toBe('contract');
    expect(contract.conflicts).toEqual([
      {
        field: 'contractType',
        listingValue: 'Full-time',
        descriptionValue: 'contract',
        quote: '6-month contract',
        winner: 'description',
      },
    ]);
    const same = combine(
      doc({ contractType: { ...base.contractType, value: 'full_time' } }),
      listing({ contractText: 'Full-time' }),
    );
    expect(same.conflicts).toEqual([]);
  });

  it('salary: listing fills a null description salary; both stated and not overlapping is a conflict', () => {
    const base = doc();
    const listed = {
      min: 5000,
      max: 7000,
      currency: 'EUR',
      period: 'month' as const,
    };

    const filled = combine(
      doc({ salary: { ...base.salary, value: null } }),
      listing({ salary: listed }),
    );
    expect(filled.facts.salary).toMatchObject({
      value: listed,
      source: 'linkedin',
      confidence: 'sure',
    });
    expect(filled.conflicts).toEqual([]);

    const apart = combine(
      doc({
        salary: {
          ...base.salary,
          value: { min: 8000, max: 9000, currency: 'EUR', period: 'month' },
          quote: '8-9k a month',
        },
      }),
      listing({ salary: listed }),
    );
    expect(apart.facts.salary).toMatchObject({
      value: { min: 8000, max: 9000, currency: 'EUR', period: 'month' },
      source: 'description',
    });
    expect(apart.conflicts).toEqual([
      {
        field: 'salary',
        listingValue: listed,
        descriptionValue: {
          min: 8000,
          max: 9000,
          currency: 'EUR',
          period: 'month',
        },
        quote: '8-9k a month',
        winner: 'description',
      },
    ]);

    const otherCurrency = combine(
      doc({
        salary: {
          ...base.salary,
          value: { min: 5000, max: 7000, currency: 'USD', period: 'month' },
        },
      }),
      listing({ salary: listed }),
    );
    expect(otherCurrency.conflicts.map((c) => c.field)).toEqual(['salary']);

    const overlapping = combine(
      doc({
        salary: {
          ...base.salary,
          value: { min: 6000, max: null, currency: 'EUR', period: 'month' },
        },
      }),
      listing({ salary: listed }),
    );
    expect(overlapping.conflicts).toEqual([]);

    const otherPeriod = combine(
      doc({
        salary: {
          ...base.salary,
          value: { min: 80000, max: 90000, currency: 'EUR', period: 'year' },
        },
      }),
      listing({ salary: listed }),
    );
    expect(otherPeriod.conflicts).toEqual([]);
  });

  describe('bare $ in a description salary', () => {
    const toronto: Opening['places'][number] = {
      kind: 'city',
      name: 'Toronto',
      countryCode: 'CA',
      cityId: null,
    };
    const withSalary = (currency: string, places: Opening['places']) => {
      const base = doc();
      return doc({
        openings: [
          opening({
            arrangements: ['onsite'],
            places,
            placeStrictness: places.length ? 'limit' : 'unstated',
            quote: 'in office',
          }),
        ],
        salary: {
          ...base.salary,
          value: { min: 100000, max: 120000, currency, period: 'year' },
          quote: '$100k-$120k',
        },
      });
    };

    it('bare $ on a Toronto job read as USD becomes unsure', () => {
      const { facts } = combine(withSalary('USD', [toronto]), listing());
      expect(facts.salary).toMatchObject({
        confidence: 'unsure',
        source: 'description',
      });
    });
    it('bare $ read as CAD stays sure', () => {
      const { facts } = combine(withSalary('CAD', [toronto]), listing());
      expect(facts.salary.confidence).toBe('sure');
    });
    it('a marker in the quote keeps the salary sure', () => {
      const d = withSalary('USD', [toronto]);
      d.salary.quote = 'C$100k';
      const { facts } = combine(d, listing());
      expect(facts.salary.confidence).toBe('sure');
    });
    it('bare $ on a US job stays sure', () => {
      const us: Opening['places'][number] = {
        kind: 'country',
        code: 'US',
      };
      const { facts } = combine(withSalary('USD', [us]), listing());
      expect(facts.salary.confidence).toBe('sure');
    });
    it('bare $ with no place stays sure', () => {
      const { facts } = combine(withSalary('USD', []), listing());
      expect(facts.salary.confidence).toBe('sure');
    });
    it('listing salary (LinkedIn) is never changed by the $ rule', () => {
      const base = doc();
      const { facts } = combine(
        doc({
          openings: [
            opening({
              arrangements: ['onsite'],
              places: [toronto],
              placeStrictness: 'limit',
              quote: 'in office',
            }),
          ],
          salary: { ...base.salary, value: null },
        }),
        listing({
          salary: { min: 90000, max: 100000, currency: 'USD', period: 'year' },
        }),
      );
      expect(facts.salary).toMatchObject({
        source: 'linkedin',
        confidence: 'sure',
      });
    });
  });

  it('closed when expiresAt is before now', () => {
    const d = doc();
    expect(
      combine(d, listing({ expiresAt: new Date('2026-11-11T00:00:00Z') })).facts
        .closed,
    ).toBe(true);
    expect(combine(d, listing({ expiresAt: NOW })).facts.closed).toBe(true);
    expect(
      combine(d, listing({ expiresAt: new Date('2026-11-13T00:00:00Z') })).facts
        .closed,
    ).toBe(false);
    expect(combine(d, listing()).facts.closed).toBe(false);
  });

  it('detects the posting languages from the description text', () => {
    const text = [
      'We are looking for a senior backend engineer to join our payments team. You will design and build the services that move money between our customers and their banks.',
      'You have at least five years of experience with Go or Python, and you enjoy working closely with product managers and designers.',
    ].join('\n\n');
    const withText = combineFacts({
      extraction: doc(),
      listing: listing(),
      vocab,
      now: NOW,
      descriptionText: text,
    }).facts;
    expect(withText.postingLanguages).toEqual({
      codes: ['en'],
      closeCalls: [],
      confident: true,
    });
    expect(jobFactsDocumentSchema.safeParse(withText).success).toBe(true);
    // Facts stored before closeCalls existed still parse.
    const { codes, confident } = withText.postingLanguages;
    const old = { ...withText, postingLanguages: { codes, confident } };
    const parsed = jobFactsDocumentSchema.safeParse(old);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.postingLanguages.closeCalls).toEqual([]);
    expect(combine(doc(), listing()).facts.postingLanguages).toEqual({
      codes: [],
      closeCalls: [],
      confident: false,
    });
  });

  it('copies the other matcher facts from the description', () => {
    const d = doc();
    const { facts } = combine(d, listing());
    expect(facts.version).toBe(17);
    for (const key of [
      'position',
      'isSoftwareEngineeringRole',
      'yearsRequired',
      'requiredLanguages',
      'workAuthorization',
      'techStack',
    ] as const) {
      expect(facts[key]).toEqual({
        value: d[key].value,
        confidence: d[key].confidence,
        source: 'description',
        quote: d[key].quote,
      });
    }
  });

  it('carries no derived requirement for sponsorship no', () => {
    const d = doc({
      workAuthorization: {
        ...fixtureDocument().workAuthorization,
        value: { requirements: [], sponsorship: 'no' },
        quote: 'no sponsorship available',
        confidence: 'sure',
      },
      openings: [
        opening({
          timezones: [{ fromUtc: -8, toUtc: -5, label: 'US time zones' }],
        }),
      ],
    });
    const { facts } = combine(
      d,
      listing({ place: { kind: 'country', code: 'US' } }),
    );
    expect(facts.workAuthorization).toEqual({
      value: { requirements: [], sponsorship: 'no' },
      quote: 'no sponsorship available',
      confidence: 'sure',
      source: 'description',
    });
    expect(jobFactsDocumentSchema.parse(facts)).toEqual(facts);
  });

  it('parses requirements with no derived key', () => {
    const { facts } = combine(
      doc({
        workAuthorization: {
          ...fixtureDocument().workAuthorization,
          value: {
            requirements: [{ kind: 'citizenship', place: 'US' }],
            sponsorship: 'no',
          },
          quote: 'q',
          confidence: 'sure',
        },
      }),
      listing(),
    );
    expect(jobFactsDocumentSchema.parse(facts)).toEqual(facts);
  });

  it('the result parses with jobFactsDocumentSchema', () => {
    const cases = [
      combine(doc(), listing()),
      combine(
        doc({ arrangementValue: 'unstated', openings: [opening()] }),
        listing({
          arrangement: 'remote',
          place: { kind: 'country', code: 'US' },
          salary: { min: 1, max: 2, currency: null, period: 'hour' },
          expiresAt: NOW,
        }),
      ),
    ];
    for (const { facts } of cases) {
      expect(jobFactsDocumentSchema.parse(facts)).toEqual(facts);
    }
    const bad = { ...cases[0].facts, extra: 1 };
    expect(jobFactsDocumentSchema.safeParse(bad).success).toBe(false);
  });

  it('a remote opening with no scope keeps it unstated and records the listing place', () => {
    const { facts } = combine(
      doc({
        arrangementValue: 'remote',
        openings: [opening({ arrangements: ['remote'], quote: 'remote' })],
      }),
      listing({
        arrangement: 'remote',
        place: { kind: 'country', code: 'US' },
        locationText: 'United States',
      }),
    );
    expect(facts.openings).toMatchObject([
      {
        places: [],
        scope: { kind: 'unstated', places: [], quote: '' },
        listedPlaces: [{ kind: 'country', code: 'US' }],
        scopeSource: 'description',
      },
    ]);
  });

  it('a silent description with a remote listing in India gives an unstated scope', () => {
    const { facts } = combine(
      doc({ arrangementValue: 'unstated', openings: [opening()] }),
      listing({
        arrangement: 'remote',
        place: { kind: 'country', code: 'IN' },
        locationText: 'India',
      }),
    );
    expect(facts.openings).toHaveLength(1);
    expect(facts.openings[0]).toMatchObject({
      arrangements: ['remote'],
      places: [],
      scope: { kind: 'unstated', places: [], quote: '' },
      listedPlaces: [{ kind: 'country', code: 'IN' }],
      scopeSource: 'linkedin',
    });
  });

  it('scope: a worldwide listing place is a listed place, never a scope, on the silent and the non-silent branch', () => {
    const worldwide = { kind: 'worldwide' as const };
    const silent = combine(
      doc({ arrangementValue: 'unstated', openings: [opening()] }),
      listing({ arrangement: 'remote', place: worldwide }),
    ).facts;
    expect(silent.openings[0]).toMatchObject({
      places: [],
      scope: { kind: 'unstated', places: [] },
      listedPlaces: [worldwide],
      scopeSource: 'linkedin',
    });
    const nonSilent = combine(
      doc({
        arrangementValue: 'remote',
        openings: [opening({ arrangements: ['remote'], quote: 'remote' })],
      }),
      listing({ arrangement: 'remote', place: worldwide }),
    ).facts;
    expect(nonSilent.openings[0]).toMatchObject({
      places: [],
      scope: { kind: 'unstated', places: [] },
      listedPlaces: [worldwide],
      scopeSource: 'description',
    });
    expect(jobFactsDocumentSchema.parse(silent)).toEqual(silent);
    expect(jobFactsDocumentSchema.parse(nonSilent)).toEqual(nonSilent);
  });

  it('scope: a remote-only opening with a stated or anywhere scope keeps it', () => {
    for (const placeStrictness of ['limit', 'implied'] as const) {
      const { facts } = combine(
        doc({
          arrangementValue: 'remote',
          openings: [
            opening({
              arrangements: ['remote'],
              places: [{ kind: 'country', code: 'IN' }],
              placeStrictness,
              quote: 'remote in India',
            }),
          ],
        }),
        listing({ place: { kind: 'country', code: 'US' } }),
      );
      expect(facts.openings[0].scope.places).toEqual([
        { kind: 'country', code: 'IN' },
      ]);
      expect(facts.openings[0].scopeSource).toBe('description');
    }
    const anywhere = combine(
      doc({
        arrangementValue: 'remote',
        openings: [
          opening({
            arrangements: ['remote'],
            places: [{ kind: 'worldwide' }],
            placeStrictness: 'label',
          }),
        ],
      }),
      listing({ place: { kind: 'country', code: 'US' } }),
    ).facts;
    expect(anywhere.openings[0].scope.kind).toBe('anywhere');
  });

  it('scope: a hybrid-or-remote opening with no places takes the listing place as its office, scope unstated', () => {
    const { facts } = combine(
      doc({
        arrangementValue: 'unstated',
        openings: [opening({ arrangements: ['hybrid', 'remote'] })],
      }),
      listing({
        place: {
          kind: 'city',
          name: 'Paris',
          countryCode: 'FR',
          cityId: 'c-paris',
        },
      }),
    );
    expect(facts.openings).toMatchObject([
      {
        places: [{ name: 'Paris' }],
        scope: { kind: 'unstated', places: [] },
        placesSource: 'linkedin',
        scopeSource: 'description',
      },
    ]);
  });

  it('scope: a silent description with an onsite listing builds an opening with the place as office', () => {
    const { facts } = combine(
      doc({ arrangementValue: 'unstated', openings: [opening()] }),
      listing({
        arrangement: 'onsite',
        place: {
          kind: 'city',
          name: 'Rabat',
          countryCode: 'MA',
          cityId: 'c-rabat',
        },
      }),
    );
    expect(facts.openings).toHaveLength(1);
    expect(facts.openings[0]).toMatchObject({
      arrangements: ['onsite'],
      places: [{ name: 'Rabat' }],
      scope: { kind: 'unstated', places: [] },
    });
  });

  it('companyLocation collects every opening, deduplicated, quotes joined', () => {
    const emea = { kind: 'region' as const, code: 'EMEA' };
    const { facts } = combine(
      doc({
        arrangementValue: 'unstated',
        openings: [
          opening({ places: [emea], placeStrictness: 'mention', quote: 'a' }),
          opening({
            places: [emea, { kind: 'region', code: 'EU' }],
            placeStrictness: 'mention',
            quote: 'b',
          }),
          opening({ quote: 'c' }),
        ],
      }),
      listing(),
    );
    expect(facts.companyLocation).toEqual({
      places: [emea, { kind: 'region', code: 'EU' }],
      quote: 'a | b',
    });
    expect(jobFactsDocumentSchema.parse(facts)).toEqual(facts);
  });

  it('the schema rejects scope places on an unstated scope, and a worldwide scope place', () => {
    const { facts } = combine(doc(), listing());
    const bad = (scope: unknown) =>
      jobFactsDocumentSchema.safeParse({
        ...facts,
        openings: [{ ...facts.openings[0], scope }],
      }).success;
    expect(
      bad({
        kind: 'unstated',
        places: [{ kind: 'country', code: 'US' }],
        quote: '',
      }),
    ).toBe(false);
    expect(bad({ kind: 'stated', places: [], quote: 'x' })).toBe(false);
    expect(
      bad({ kind: 'stated', places: [{ kind: 'worldwide' }], quote: 'x' }),
    ).toBe(false);
    expect(bad({ kind: 'anywhere', places: [], quote: 'x' })).toBe(true);
  });
});

describe('combineFacts of a version 5 extraction', () => {
  const v5opening = (p: Partial<OpeningV5> = {}): OpeningV5 => ({
    arrangements: ['remote'],
    places: [],
    scope: { kind: 'unstated', places: [], quote: '' },
    timezones: [],
    quote: '',
    confidence: 'sure',
    decidedBy: 'generator',
    ...p,
  });
  const v5doc = (
    openings: OpeningV5[],
    companyLocation: ExtractionDocumentV5['companyLocation'] = {
      places: [],
      quote: '',
    },
  ): ExtractionDocumentV5 => ({
    ...fixtureDocumentV5(),
    openings,
    companyLocation,
  });

  it('keeps its scope unchanged, places resolved', () => {
    const scope = {
      kind: 'hinted' as const,
      places: [
        {
          kind: 'city' as const,
          name: 'Paris',
          countryCode: 'FR',
          cityId: null,
        },
      ],
      quote: 'in-person interview in Paris',
    };
    const { facts } = combine(
      v5doc([v5opening({ scope, quote: 'Remote' })]),
      listing({ place: { kind: 'country', code: 'US' } }),
    );
    expect(facts.openings).toEqual([
      {
        arrangements: ['remote'],
        places: [],
        listedPlaces: [],
        scope: {
          ...scope,
          places: [{ ...scope.places[0], cityId: 'c-paris' }],
        },
        timezones: [],
        quote: 'Remote',
        confidence: 'sure',
        arrangementSource: 'description',
        placesSource: 'description',
        scopeSource: 'description',
      },
    ]);
    expect(jobFactsDocumentSchema.parse(facts)).toEqual(facts);
  });

  it('keeps a stated and an anywhere scope as read', () => {
    for (const scope of [
      {
        kind: 'stated' as const,
        places: [{ kind: 'region' as const, code: 'EMEA' }],
        quote: 'Remote, EMEA',
      },
      { kind: 'anywhere' as const, places: [], quote: 'work from anywhere' },
    ]) {
      const { facts } = combine(
        v5doc([v5opening({ scope })]),
        listing({ place: { kind: 'country', code: 'US' } }),
      );
      expect(facts.openings[0].scope).toEqual(scope);
      expect(facts.openings[0].scopeSource).toBe('description');
    }
  });

  it('keeps the office places of a hybrid-or-remote opening, scope unstated', () => {
    const paris = {
      kind: 'city' as const,
      name: 'Paris',
      countryCode: 'FR',
      cityId: null,
    };
    const { facts } = combine(
      v5doc([
        v5opening({ arrangements: ['hybrid', 'remote'], places: [paris] }),
      ]),
      listing(),
    );
    expect(facts.openings[0]).toMatchObject({
      places: [{ ...paris, cityId: 'c-paris' }],
      scope: { kind: 'unstated', places: [] },
      placesSource: 'description',
    });
  });

  it('a remote-only unstated scope records the listing place and stays unstated', () => {
    const { facts } = combine(
      v5doc([v5opening()]),
      listing({ place: { kind: 'country', code: 'US' } }),
    );
    expect(facts.openings[0]).toMatchObject({
      scope: { kind: 'unstated', places: [], quote: '' },
      listedPlaces: [{ kind: 'country', code: 'US' }],
      scopeSource: 'description',
    });
  });

  it('a hybrid listing place is still the office', () => {
    const { facts } = combine(
      v5doc([v5opening({ arrangements: ['hybrid'], quote: 'Hybrid' })]),
      listing({
        place: {
          kind: 'city',
          name: 'London',
          countryCode: 'GB',
          cityId: 'c-london',
        },
      }),
    );
    expect(facts.openings[0].places).toEqual([
      expect.objectContaining({ kind: 'city', name: 'London' }),
    ]);
    expect(facts.openings[0].listedPlaces).toEqual([]);
  });

  it('a stated scope is untouched and widens on a folded job', () => {
    const { facts } = combine(
      v5doc([
        v5opening({
          quote: 'based in Kenya',
          scope: {
            kind: 'stated',
            places: [{ kind: 'country', code: 'KE' }],
            quote: 'based in Kenya',
          },
        }),
      ]),
      listing({
        places: [
          { kind: 'country', code: 'KE' },
          { kind: 'country', code: 'CA' },
        ],
      }),
    );
    expect(facts.openings[0].scope).toMatchObject({
      kind: 'stated',
      places: [{ code: 'KE' }, { code: 'CA' }],
    });
    expect(facts.openings[0].listedPlaces).toEqual([]);
  });

  it.each(['', '   '])(
    'a hinted scope with quote %j becomes unstated',
    (quote) => {
      const { facts } = combine(
        v5doc([
          v5opening({
            scope: {
              kind: 'hinted',
              places: [{ kind: 'country', code: 'FR' }],
              quote,
            },
          }),
        ]),
        listing(),
      );
      expect(facts.openings[0].scope).toEqual({
        kind: 'unstated',
        places: [],
        quote: '',
      });
      expect(jobFactsDocumentSchema.parse(facts)).toEqual(facts);
    },
  );

  it('a hinted scope with a quote is kept', () => {
    const { facts } = combine(
      v5doc([
        v5opening({
          scope: {
            kind: 'hinted',
            places: [{ kind: 'country', code: 'FR' }],
            quote: '401(k) match',
          },
        }),
      ]),
      listing(),
    );
    expect(facts.openings[0].scope).toMatchObject({
      kind: 'hinted',
      quote: '401(k) match',
    });
  });

  it('carries its companyLocation, places resolved', () => {
    const { facts } = combine(
      v5doc([v5opening()], {
        places: [
          { kind: 'city', name: 'Lyon', countryCode: 'FR', cityId: null },
          { kind: 'country', code: 'DE' },
        ],
        quote: 'offices in Lyon and Germany',
      }),
      listing(),
    );
    expect(facts.companyLocation).toEqual({
      places: [
        { kind: 'city', name: 'Lyon', countryCode: 'FR', cityId: 'c-lyon' },
        { kind: 'country', code: 'DE' },
      ],
      quote: 'offices in Lyon and Germany',
    });
  });
});

describe('samePlace', () => {
  it('compares kind and code, a city by id else by country and folded name', () => {
    expect(samePlace({ kind: 'worldwide' }, { kind: 'worldwide' })).toBe(true);
    expect(
      samePlace(
        { kind: 'country', code: 'KE' },
        { kind: 'country', code: 'KE' },
      ),
    ).toBe(true);
    expect(
      samePlace(
        { kind: 'country', code: 'KE' },
        { kind: 'country', code: 'CA' },
      ),
    ).toBe(false);
    expect(
      samePlace(
        { kind: 'region', code: 'EU' },
        { kind: 'country', code: 'FR' },
      ),
    ).toBe(false);
    expect(
      samePlace({ kind: 'region', code: 'EU' }, { kind: 'region', code: 'EU' }),
    ).toBe(true);
    const city = (
      name: string,
      countryCode: string | null,
      cityId: string | null,
    ) => ({ kind: 'city', name, countryCode, cityId }) as const;
    expect(
      samePlace(
        city('Paris', 'FR', 'c-paris'),
        city('Paname', 'FR', 'c-paris'),
      ),
    ).toBe(true);
    expect(
      samePlace(city('Paris', 'FR', 'c-paris'), city('Paris', 'FR', 'c-other')),
    ).toBe(false);
    expect(
      samePlace(city('Vélizy', 'FR', null), city('velizy', 'FR', 'c-v')),
    ).toBe(true);
    expect(
      samePlace(city('Paris', 'FR', null), city('Paris', 'US', null)),
    ).toBe(false);
  });
});

describe('combineFacts with several listing places', () => {
  const kenya = { kind: 'country' as const, code: 'KE' };
  const canada = { kind: 'country' as const, code: 'CA' };
  const silent = () =>
    doc({ arrangementValue: 'unstated', openings: [opening()] });
  const several = (p: Partial<ListingFacts> = {}) =>
    listing({
      places: [kenya, canada],
      locationText: 'Kenya; Canada',
      ...p,
    });

  it('a silent description with an onsite listing builds one opening with every place', () => {
    const { facts } = combine(silent(), several({ arrangement: 'onsite' }));
    expect(facts.openings).toHaveLength(1);
    expect(facts.openings[0]).toMatchObject({
      arrangements: ['onsite'],
      places: [kenya, canada],
      scope: { kind: 'unstated', places: [] },
      placesSource: 'linkedin',
    });
  });

  it('a silent description with a remote listing lists every place, scope unstated', () => {
    const { facts } = combine(silent(), several({ arrangement: 'remote' }));
    expect(facts.openings[0]).toMatchObject({
      arrangements: ['remote'],
      places: [],
      scope: { kind: 'unstated', places: [] },
      listedPlaces: [kenya, canada],
      scopeSource: 'linkedin',
    });
    expect(jobFactsDocumentSchema.parse(facts)).toEqual(facts);
  });

  it('a worldwide listing place is listed, not an anywhere scope', () => {
    const { facts } = combine(
      silent(),
      several({
        arrangement: 'remote',
        places: [kenya, { kind: 'worldwide' }],
      }),
    );
    expect(facts.openings[0].scope).toMatchObject({
      kind: 'unstated',
      places: [],
    });
    expect(facts.openings[0].listedPlaces).toEqual([
      kenya,
      { kind: 'worldwide' },
    ]);
    expect(jobFactsDocumentSchema.parse(facts)).toEqual(facts);
  });

  it('a remote-only opening with no scope lists every place', () => {
    const { facts } = combine(
      doc({
        arrangementValue: 'remote',
        openings: [opening({ arrangements: ['remote'], quote: 'remote' })],
      }),
      several({ arrangement: 'remote' }),
    );
    expect(facts.openings[0]).toMatchObject({
      scope: { kind: 'unstated', places: [] },
      listedPlaces: [kenya, canada],
      scopeSource: 'description',
    });
  });

  const v5 = (o: Partial<OpeningV5>): ExtractionDocumentV5 => ({
    ...fixtureDocumentV5(),
    openings: [
      {
        arrangements: ['remote'],
        places: [],
        scope: { kind: 'unstated', places: [], quote: '' },
        timezones: [],
        quote: '',
        confidence: 'sure',
        decidedBy: 'generator',
        ...o,
      },
    ],
    companyLocation: { places: [], quote: '' },
  });

  it('a described scope place that is a listing place becomes every listing place', () => {
    const { facts, conflicts } = combine(
      v5({
        quote: 'based in Kenya',
        scope: { kind: 'stated', places: [kenya], quote: 'based in Kenya' },
      }),
      several({ arrangement: 'remote' }),
    );
    expect(facts.openings[0]).toMatchObject({
      scope: { kind: 'stated', places: [kenya, canada] },
      scopeSource: 'description',
      quote: 'based in Kenya | Listing: Kenya; Canada',
    });
    expect(conflicts.filter((c) => c.field === 'places')).toEqual([]);
  });

  it('a described office place that is a listing place keeps itself first, then every listing place', () => {
    const { facts } = combine(
      v5({
        arrangements: ['hybrid'],
        places: [canada],
        quote: 'office in Canada',
      }),
      several({ arrangement: 'hybrid' }),
    );
    expect(facts.openings[0]).toMatchObject({
      places: [canada, kenya],
      placesSource: 'description',
      quote: 'office in Canada | Listing: Kenya; Canada',
    });
  });

  it('a described place that is no listing place is left alone, and is a conflict', () => {
    const lisbon = {
      kind: 'city' as const,
      name: 'Lisbon',
      countryCode: 'PT',
      cityId: null,
    };
    const { facts, conflicts } = combine(
      v5({
        arrangements: ['hybrid'],
        places: [lisbon],
        quote: 'office in Lisbon',
      }),
      several({ arrangement: 'hybrid' }),
    );
    expect(facts.openings[0]).toMatchObject({
      places: [lisbon],
      quote: 'office in Lisbon',
    });
    expect(conflicts.filter((c) => c.field === 'places')).toEqual([
      {
        field: 'places',
        listingValue: kenya,
        descriptionValue: [lisbon],
        quote: 'office in Lisbon',
        winner: 'description',
      },
    ]);
  });

  it('a described place overlapping any listing place is no conflict', () => {
    const { conflicts } = combine(
      v5({
        arrangements: ['hybrid'],
        places: [canada],
        quote: 'office in Canada',
      }),
      several({ arrangement: 'hybrid' }),
    );
    expect(conflicts.filter((c) => c.field === 'places')).toEqual([]);
  });

  const nairobi = {
    kind: 'city' as const,
    name: 'Nairobi',
    countryCode: 'KE',
    cityId: 'c-nairobi',
  };
  const toronto = {
    kind: 'city' as const,
    name: 'Toronto',
    countryCode: 'CA',
    cityId: 'c-toronto',
  };

  it('a described country holding a listing city keeps itself and gains every listing place', () => {
    const { facts } = combine(
      v5({
        quote: 'based in Kenya',
        scope: { kind: 'stated', places: [kenya], quote: 'based in Kenya' },
      }),
      several({ arrangement: 'remote', places: [nairobi, toronto] }),
    );
    expect(facts.openings[0].scope).toMatchObject({
      kind: 'stated',
      places: [kenya, nairobi, toronto],
    });
  });

  it('a described city inside a listing country keeps itself and gains every listing place not wider than it', () => {
    const { facts } = combine(
      v5({
        arrangements: ['hybrid'],
        places: [{ ...nairobi, cityId: null }],
        quote: 'office in Nairobi',
      }),
      several({ arrangement: 'hybrid' }),
    );
    // Kenya holds Nairobi, so it is not added beside it.
    expect(facts.openings[0].places).toEqual([
      { ...nairobi, cityId: null },
      canada,
    ]);
  });

  it('a hybrid-or-remote opening with no office widens its scope places', () => {
    const { facts } = combine(
      v5({
        arrangements: ['remote', 'hybrid'],
        quote: 'based in Kenya',
        scope: { kind: 'stated', places: [kenya], quote: 'based in Kenya' },
      }),
      several({ places: [nairobi, toronto] }),
    );
    expect(facts.openings[0].scope).toMatchObject({
      kind: 'stated',
      places: [kenya, nairobi, toronto],
    });
    expect(facts.openings[0].places).toEqual([nairobi, toronto]);
  });

  it('a hybrid-or-remote opening with one listing place keeps its scope', () => {
    const { facts } = combine(
      v5({
        arrangements: ['remote', 'hybrid'],
        quote: 'based in Kenya',
        scope: { kind: 'stated', places: [kenya], quote: 'based in Kenya' },
      }),
      listing({ places: [nairobi], locationText: 'Nairobi' }),
    );
    expect(facts.openings[0].scope.places).toEqual([kenya]);
  });

  it('a described region is never widened', () => {
    const berlin = {
      kind: 'city' as const,
      name: 'Berlin',
      countryCode: 'DE',
      cityId: 'c-berlin',
    };
    const europe = { kind: 'region' as const, code: 'EU' };
    const { facts, conflicts } = combine(
      v5({
        quote: 'remote in Europe',
        scope: { kind: 'stated', places: [europe], quote: 'remote in Europe' },
      }),
      several({ arrangement: 'remote', places: [berlin, toronto] }),
    );
    expect(facts.openings[0]).toMatchObject({
      scope: { kind: 'stated', places: [europe] },
      quote: 'remote in Europe',
    });
    expect(conflicts.filter((c) => c.field === 'places')).toEqual([]);
  });

  describe('one posting named at different granularity', () => {
    const berlin = {
      kind: 'city' as const,
      name: 'Berlin',
      countryCode: 'DE',
      cityId: 'c-berlin',
    };
    const germany = { kind: 'country' as const, code: 'DE' };
    /** The description names Berlin; the test vocabulary has no Berlin id. */
    const saidBerlin = { ...berlin, cityId: null };

    it('an onsite listing in Berlin and Germany offers Berlin only', () => {
      const { facts } = combine(
        silent(),
        several({ arrangement: 'onsite', places: [berlin, germany] }),
      );
      expect(facts.openings).toHaveLength(1);
      expect(facts.openings[0].places).toEqual([berlin]);
    });

    it('a described Berlin with listing places Berlin and Germany adds nothing wider', () => {
      const { facts } = combine(
        v5({
          arrangements: ['onsite'],
          places: [saidBerlin],
          quote: 'office in Berlin',
        }),
        several({ arrangement: 'onsite', places: [berlin, germany] }),
      );
      expect(facts.openings[0]).toMatchObject({
        places: [saidBerlin],
        quote: 'office in Berlin',
      });
    });

    it('a described Berlin with listing places Germany and Canada gains Canada, not Germany', () => {
      const { facts } = combine(
        v5({
          arrangements: ['onsite'],
          places: [saidBerlin],
          quote: 'office in Berlin',
        }),
        several({ arrangement: 'onsite', places: [germany, canada] }),
      );
      expect(facts.openings[0].places).toEqual([saidBerlin, canada]);
    });
  });

  it('a remote listing in the EU and France lists both', () => {
    const eu = { kind: 'region' as const, code: 'EU' };
    const france = { kind: 'country' as const, code: 'FR' };
    const { facts } = combine(
      silent(),
      several({ arrangement: 'remote', places: [eu, france] }),
    );
    expect(facts.openings[0].scope.kind).toBe('unstated');
    expect(facts.openings[0].listedPlaces).toEqual([eu, france]);
  });

  it('a described country with listing places EU and Canada gains the EU and Canada', () => {
    const eu = { kind: 'region' as const, code: 'EU' };
    const france = { kind: 'country' as const, code: 'FR' };
    const { facts } = combine(
      v5({
        quote: 'based in France',
        scope: { kind: 'stated', places: [france], quote: 'based in France' },
      }),
      several({ arrangement: 'remote', places: [eu, canada] }),
    );
    expect(facts.openings[0].scope).toMatchObject({
      kind: 'stated',
      places: [france, eu, canada],
    });
  });

  it('carries the listing places with their raw items', () => {
    const listingPlaces = [
      { rawItemId: 'r1', place: kenya },
      { rawItemId: 'r2', place: null },
    ];
    const { facts } = combine(silent(), several({ listingPlaces }));
    expect(facts.listingPlaces).toEqual(listingPlaces);
    expect(jobFactsDocumentSchema.parse(facts)).toEqual(facts);
  });

  it('facts stored before listingPlaces still parse, with none', () => {
    const { facts } = combine(silent(), several());
    const old: Partial<typeof facts> = { ...facts };
    delete old.listingPlaces;
    const parsed = jobFactsDocumentSchema.safeParse(old);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.listingPlaces).toEqual([]);
  });
});
