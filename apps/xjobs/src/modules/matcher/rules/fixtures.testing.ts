import type { PlaceVocabulary } from 'src/modules/facts/places/resolver';
import { combineFacts } from 'src/modules/facts/rules/combine';
import { listingFacts, type ListingRow } from 'src/modules/facts/rules/listing';
import type { JobFactsDocument } from 'src/modules/facts/schema/facts';
import { fixtureDocument } from 'src/modules/processor/schema/fixture.testing';
import type { Place } from 'src/modules/users/types/place.types';
import { SEED_TECH_EXTRAS } from 'src/modules/processor/vocab/seed-data';
import type { PlaceIndex } from './places';
import type { TechInfo } from './stack';
import type { MatchProfile, PostContext } from './types';

export const CITY_A = '00000000-0000-4000-8000-00000000000a';
export const CITY_B = '00000000-0000-4000-8000-00000000000b';

export const BENGALURU = '00000000-0000-4000-8000-0000000000b1';
export const CASABLANCA = '00000000-0000-4000-8000-0000000000c1';
export const PARIS = '00000000-0000-4000-8000-0000000000d1';

/** A place index for the location tiers: the owner's regions, and a few cities. */
export const tierIdx: PlaceIndex = {
  countriesOfRegion: new Map([
    ['EU', new Set(['FR', 'DE', 'RO'])],
    ['EUROPE', new Set(['FR', 'DE', 'RO', 'GB'])],
    ['EMEA', new Set(['FR', 'DE', 'RO', 'GB', 'MA'])],
    ['LATAM', new Set(['BR', 'MX'])],
  ]),
  countryOfCity: new Map([
    [BENGALURU, 'IN'],
    [CASABLANCA, 'MA'],
    [PARIS, 'FR'],
  ]),
  countries: new Set(['MA', 'FR', 'DE', 'RO', 'GB', 'IN', 'US', 'CA', 'BR']),
  nameOfCity: new Map([
    [BENGALURU, 'Bengaluru'],
    [CASABLANCA, 'Casablanca'],
    [PARIS, 'Paris'],
  ]),
  labelOf: new Map([
    ['US', 'United States'],
    ['IE', 'Ireland'],
    ['IN', 'India'],
    ['GB', 'United Kingdom'],
    ['NO', 'Norway'],
    ['CA', 'Canada'],
    ['EMEA', 'EMEA'],
    ['AFRICA', 'Africa'],
    ['EUROPE', 'Europe'],
    ['LATAM', 'Latin America'],
  ]),
};

/** The owner's migrated "OK too" places. */
export const OWNER_ALSO_OK: Place[] = [
  { kind: 'country', code: 'US' },
  { kind: 'country', code: 'CA' },
  { kind: 'region', code: 'EUROPE' },
  { kind: 'region', code: 'EU' },
  { kind: 'region', code: 'EMEA' },
  { kind: 'region', code: 'LATAM' },
];

export function exampleProfile(): MatchProfile {
  const skill = (technology: string, isMain: boolean) => ({
    technology,
    isMain,
  });
  return {
    id: 'profile-1',
    userId: 'user-1',
    position: 'backend_engineer',
    seniorities: ['senior'],
    yearsOfExperience: 5,
    timezoneMin: -300,
    timezoneMax: 300,
    locations: {
      hybrid: [
        { kind: 'city', id: CITY_A },
        { kind: 'city', id: CITY_B },
      ],
      onsite: [
        { kind: 'city', id: CITY_A },
        { kind: 'city', id: CITY_B },
      ],
    },
    remoteAlsoOk: [],
    workPlaces: [],
    skills: [
      skill('python', true),
      skill('nestjs', true),
      skill('go', true),
      skill('rabbitmq', false),
      skill('postgresql', false),
      skill('redis', false),
      skill('docker', false),
      skill('aws', false),
    ],
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    acceptsAnyCurrency: true,
    acceptedCurrencies: [],
    contractTypes: ['full_time'],
    languages: [{ lang: 'en', level: 'fluent' }],
    acceptsOtherPostingLanguages: false,
    eligibility: {
      authorizations: [],
      residenceCountry: null,
      acceptsSponsorship: null,
    },
    blockedAuthors: [],
    matchVersion: 1,
    eligibilityVersion: 0,
  };
}

/** The seed's tech tags: implies and the language flag (`SEED_TECH_EXTRAS`). */
export function seedTechInfo(): TechInfo {
  const entries = Object.entries(SEED_TECH_EXTRAS);
  return {
    implies: new Map(entries.map(([code, e]) => [code, [...e.implies]])),
    languages: new Set(
      entries.filter(([, e]) => e.isLanguage).map(([code]) => code),
    ),
  };
}

/** A sure, unblocked, 2-day-old post context, with `overrides` applied. */
export function rolePost(overrides: Partial<PostContext> = {}): PostContext {
  return {
    verdictConfidence: 'sure',
    authors: [{ key: 'profile:author', name: 'Author' }],
    ageDays: 2,
    ...overrides,
  };
}

const EMPTY_VOCAB: PlaceVocabulary = {
  regions: new Set(),
  countries: new Set(),
  cities: new Map(),
  countryNames: new Map(),
  cityCountries: new Map(),
  cityNames: new Map(),
  regionCountries: new Map(),
};

const EMPTY_LISTING: ListingRow = {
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
};

/** The facts of the fixture extraction with an empty listing, with `edit` applied. */
export function factsDoc(
  edit?: (doc: JobFactsDocument) => void,
): JobFactsDocument {
  const { facts } = combineFacts({
    extraction: fixtureDocument(),
    listing: listingFacts(EMPTY_LISTING, EMPTY_VOCAB),
    vocab: EMPTY_VOCAB,
    now: new Date('2026-11-12T00:00:00Z'),
    descriptionText: null,
  });
  const doc = structuredClone(facts);
  edit?.(doc);
  return doc;
}
