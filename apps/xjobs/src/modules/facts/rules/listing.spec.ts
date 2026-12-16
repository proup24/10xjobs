import { mapHarvestJob } from '../../ingest/normalize/mappers/harvest-job.mapper';
import harvest from '../../ingest/utils/fixtures/linkedin-job-harvest.json';
import type { PlaceVocabulary } from '../places/resolver';
import { cleanCurrency, ISO_4217 } from './currency';
import { fixtureDocumentV4 } from '../../processor/schema/fixture-v4.testing';
import { Channel } from 'src/common/enums';
import type { PlaceEntry } from '../../ingest/normalize/merge';
import { combineFacts } from './combine';
import { listingFacts, type ListingRow } from './listing';

const vocab: PlaceVocabulary = {
  regions: new Set(['EU']),
  countries: new Set(['FR', 'US', 'MA']),
  cities: new Map([['FR|paris', 'c-paris']]),
  countryNames: new Map(),
  cityCountries: new Map(),
  cityNames: new Map([['c-paris', 'Paris']]),
  regionCountries: new Map([['EU', new Set(['FR'])]]),
};

const row = (p: Partial<ListingRow> = {}): ListingRow => ({
  workplaceType: null,
  countryCode: null,
  regionCode: null,
  city: null,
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
  places: null,
  ...p,
});

const employerSalary = {
  salaryMin: 5000,
  salaryMax: 7000,
  salaryCurrency: 'EUR',
  salaryPeriod: 'MONTHLY',
  salaryProvidedByEmployer: true,
};

describe('currency', () => {
  it('knows the active codes we rely on', () => {
    for (const code of ['MAD', 'EUR', 'USD', 'GBP']) {
      expect(ISO_4217.has(code)).toBe(true);
    }
  });
  it('cleans a code and drops an unknown one', () => {
    expect(cleanCurrency(' eur ')).toBe('EUR');
    expect(cleanCurrency('XYZ')).toBeNull();
    expect(cleanCurrency(null)).toBeNull();
  });
});

describe('listingFacts', () => {
  it('maps MONTHLY to month and keeps an employer salary', () => {
    expect(listingFacts(row(employerSalary), vocab).salary).toEqual({
      min: 5000,
      max: 7000,
      currency: 'EUR',
      period: 'month',
    });
  });

  it('drops a salary not provided by the employer', () => {
    for (const salaryProvidedByEmployer of [false, null]) {
      expect(
        listingFacts(
          row({ ...employerSalary, salaryProvidedByEmployer }),
          vocab,
        ).salary,
      ).toBeNull();
    }
  });

  it('drops a salary with an unknown period', () => {
    for (const salaryPeriod of ['WEEKLY', 'ANNUAL', 'monthly', 'year', null]) {
      expect(
        listingFacts(row({ ...employerSalary, salaryPeriod }), vocab).salary,
      ).toBeNull();
    }
  });

  it('drops an unknown currency but keeps the amounts', () => {
    expect(
      listingFacts(row({ ...employerSalary, salaryCurrency: 'XYZ' }), vocab)
        .salary,
    ).toEqual({ min: 5000, max: 7000, currency: null, period: 'month' });
  });

  it('an on_site item is onsite', () => {
    const item = harvest.find((j) => j.workplaceType === 'on_site');
    expect(item).toBeDefined();
    const record = mapHarvestJob(item as Record<string, unknown>, {
      scrapedAt: new Date(),
    });
    expect(record.workplaceType).toBe('onsite');
    expect(
      listingFacts(row({ workplaceType: record.workplaceType }), vocab)
        .arrangement,
    ).toBe('onsite');
  });

  it('resolves the place and passes the display fields through', () => {
    const expiresAt = new Date('2026-12-01T00:00:00Z');
    expect(
      listingFacts(
        row({
          workplaceType: 'hybrid',
          countryCode: 'FR',
          city: 'Paris',
          location: 'Paris, Île-de-France, France',
          experienceLevel: 'Mid-Senior level',
          contractType: 'Full-time',
          expiresAt,
        }),
        vocab,
      ),
    ).toEqual({
      arrangement: 'hybrid',
      places: [
        {
          kind: 'city',
          name: 'Paris',
          countryCode: 'FR',
          cityId: 'c-paris',
        },
      ],
      listingPlaces: [],
      locationText: 'Paris, Île-de-France, France',
      salary: null,
      experienceLevel: 'Mid-Senior level',
      contractText: 'Full-time',
      expiresAt,
    });
  });
});

describe('listingFacts of several places', () => {
  const entry = (
    p: Partial<PlaceEntry> & { rawItemId: string },
  ): PlaceEntry => ({
    channel: Channel.LINKEDIN_JOB_BOARD,
    location: null,
    city: null,
    state: null,
    countryCode: null,
    regionCode: null,
    geoId: null,
    applyUrl: null,
    postingUrl: `https://example.com/${p.rawItemId}`,
    closed: false,
    postedAt: null,
    firstSeenAt: '2026-12-16T00:00:00.000Z',
    ...p,
  });

  it('resolves every entry, deduplicated, and keeps each with its raw item', () => {
    const facts = listingFacts(
      row({
        countryCode: 'FR',
        city: 'Paris',
        location: 'Paris, France',
        places: [
          entry({
            rawItemId: 'r1',
            countryCode: 'FR',
            city: 'Paris',
            location: 'Paris, France',
          }),
          entry({
            rawItemId: 'r2',
            countryCode: 'US',
            location: 'United States',
          }),
          entry({
            rawItemId: 'r3',
            countryCode: 'FR',
            city: 'paris',
            location: 'Paris, France',
          }),
          entry({ rawItemId: 'r4', countryCode: 'ZZ' }),
        ],
      }),
      vocab,
    );
    const paris = {
      kind: 'city',
      name: 'Paris',
      countryCode: 'FR',
      cityId: 'c-paris',
    } as const;
    const us = { kind: 'country', code: 'US' } as const;
    expect(facts.places).toEqual([paris, us]);
    expect(facts.listingPlaces).toEqual([
      { rawItemId: 'r1', place: paris },
      { rawItemId: 'r2', place: us },
      { rawItemId: 'r3', place: paris },
      { rawItemId: 'r4', place: null },
    ]);
    expect(facts.locationText).toBe('Paris, France; United States');
  });

  it('falls back to the row when places is null or empty', () => {
    for (const places of [null, []]) {
      const facts = listingFacts(
        row({ countryCode: 'MA', location: 'Morocco', places }),
        vocab,
      );
      expect(facts.places).toEqual([{ kind: 'country', code: 'MA' }]);
      expect(facts.listingPlaces).toEqual([]);
      expect(facts.locationText).toBe('Morocco');
    }
    expect(listingFacts(row(), vocab).places).toEqual([]);
  });

  it('falls back to the row when no entry resolves', () => {
    const facts = listingFacts(
      row({
        countryCode: 'MA',
        places: [entry({ rawItemId: 'r1', countryCode: 'ZZ' })],
      }),
      vocab,
    );
    expect(facts.places).toEqual([{ kind: 'country', code: 'MA' }]);
    expect(facts.listingPlaces).toEqual([{ rawItemId: 'r1', place: null }]);
  });

  it('one entry gives the same facts as no places list', () => {
    const base = {
      workplaceType: 'remote' as const,
      countryCode: 'FR',
      city: 'Paris',
      location: 'Paris, France',
    };
    const one = row({
      ...base,
      places: [
        entry({
          rawItemId: 'r1',
          countryCode: 'FR',
          city: 'Paris',
          location: 'Paris, France',
        }),
      ],
    });
    const none = row(base);
    const silent = {
      ...fixtureDocumentV4(),
      openings: [
        {
          arrangements: ['unstated'],
          places: [],
          placeStrictness: 'unstated' as const,
          timezones: [],
          quote: '',
          confidence: 'sure' as const,
          decidedBy: 'generator' as const,
        },
      ],
    };
    for (const extraction of [fixtureDocumentV4(), silent]) {
      const combine = (r: ListingRow) =>
        combineFacts({
          extraction,
          listing: listingFacts(r, vocab),
          vocab,
          now: new Date('2026-12-16T00:00:00Z'),
          descriptionText: null,
        });
      const a = combine(one);
      const b = combine(none);
      expect(a.facts.listingPlaces).toHaveLength(1);
      expect({ ...a.facts, listingPlaces: [] }).toEqual(b.facts);
      expect(a.conflicts).toEqual(b.conflicts);
    }
    expect({ ...listingFacts(one, vocab), listingPlaces: [] }).toEqual(
      listingFacts(none, vocab),
    );
  });
});
