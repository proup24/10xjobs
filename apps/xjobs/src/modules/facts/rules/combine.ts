import type { Fact } from '../../processor/schema/fact';
import type {
  ExtractionDocument,
  Opening,
  Place,
} from '../../processor/schema/extraction';
import type {
  ExtractionDocumentV4,
  OpeningV4,
} from '../../processor/schema/extraction-v4';
import { FACTS_VERSION } from '../config/facts.config';
import {
  EXPERIENCE_LEVEL_SENIORITY,
  LINKEDIN_CONTRACT_TYPES,
  LINKEDIN_NO_EVIDENCE,
} from '../config/linkedin-codes';
import { foldPlaceName } from '../places/fold';
import { findCity, type PlaceVocabulary } from '../places/resolver';
import type {
  FactOpening,
  FactSalary,
  HiringScope,
  JobFactsDocument,
  SourcedFact,
} from '../schema/facts';
import { cleanCurrency } from './currency';
import { hasBareDollar, namesPlaceOutsideUsOnly } from './dollar';
import type { ListingFacts } from './listing';
import { detectPostingLanguages } from './posting-language';
import { translateOpening } from './scope';

export interface FactConflict {
  field: 'arrangement' | 'places' | 'salary' | 'seniority' | 'contractType';
  listingValue: unknown;
  descriptionValue: unknown;
  quote: string;
  winner: 'description' | 'listing';
}

const UNSTATED = 'unstated';

/**
 * An extraction facts can read: version 5 natively, and version 4 (or the
 * version 3 shape, whose openings are the same) through `translateOpening`.
 */
export type ReadableExtraction = ExtractionDocument | ExtractionDocumentV4;

/**
 * A version 5 extraction carries `companyLocation`; v3 and v4 never do (their
 * strict schemas reject the key, and v5's requires it). Callers pass a document
 * `parseStoredDocument` has already validated as one version, so the shape
 * names the version exactly; dispatching on it keeps `combineFacts` free of a
 * separate version argument that could disagree with the document.
 */
const isV5 = (e: ReadableExtraction): e is ExtractionDocument =>
  'companyLocation' in e;

function fromDescription<T>(fact: Fact<T>): SourcedFact<T> {
  return {
    value: fact.value,
    confidence: fact.confidence,
    source: 'description',
    quote: fact.quote,
  };
}

/** A description place with its city id looked up; never creates a city. */
function resolvePlace(place: Place, vocab: PlaceVocabulary): Place {
  if (place.kind !== 'city') return place;
  const cityId =
    place.countryCode === null
      ? null
      : findCity(place.name, place.countryCode, vocab);
  return { ...place, cityId };
}

/** A description opening in the facts' fields, translated or read as is. */
function factOpening(
  o: Pick<Opening, 'arrangements' | 'timezones' | 'quote' | 'confidence'>,
  places: Place[],
  scope: HiringScope,
  vocab: PlaceVocabulary,
): FactOpening {
  // A hint with no quote of its own is not evidence of a place: it reads as unstated.
  const quoted: HiringScope =
    scope.kind === 'hinted' && scope.quote.trim() === ''
      ? { kind: 'unstated', places: [], quote: '' }
      : scope;
  return {
    arrangements: o.arrangements,
    places: places.map((p) => resolvePlace(p, vocab)),
    scope: {
      ...quoted,
      places: quoted.places.map((p) => resolvePlace(p, vocab)),
    },
    listedPlaces: [],
    timezones: o.timezones,
    quote: o.quote,
    confidence: o.confidence,
    arrangementSource: 'description',
    placesSource: 'description',
    scopeSource: 'description',
  };
}

/**
 * The description's openings and company location. A version 5 extraction is
 * used as is (places resolved); a version 4 one is translated opening by
 * opening, its company places deduplicated with the quotes of the openings
 * that gave some.
 */
function describe(
  extraction: ReadableExtraction,
  vocab: PlaceVocabulary,
): {
  openings: FactOpening[];
  companyLocation: JobFactsDocument['companyLocation'];
} {
  if (isV5(extraction))
    return {
      openings: extraction.openings.map((o) =>
        factOpening(o, o.places, o.scope, vocab),
      ),
      companyLocation: {
        places: extraction.companyLocation.places.map((p) =>
          resolvePlace(p, vocab),
        ),
        quote: extraction.companyLocation.quote,
      },
    };
  const company = new Map<string, Place>();
  const quotes: string[] = [];
  const openings = extraction.openings.map((o: OpeningV4) => {
    const t = translateOpening(o);
    for (const p of t.company) {
      const resolved = resolvePlace(p, vocab);
      company.set(JSON.stringify(resolved), resolved);
    }
    if (t.company.length > 0 && o.quote && !quotes.includes(o.quote))
      quotes.push(o.quote);
    return factOpening(o, t.places, t.scope, vocab);
  });
  return {
    openings,
    companyLocation: {
      places: [...company.values()],
      quote: quotes.join(' | '),
    },
  };
}

/** Whether `outer` contains `inner` (or equals it), by the place hierarchy. */
function contains(outer: Place, inner: Place, vocab: PlaceVocabulary): boolean {
  if (outer.kind === 'worldwide') return true;
  if (outer.kind === 'region') {
    const countries = vocab.regionCountries.get(outer.code);
    if (inner.kind === 'region') {
      if (inner.code === outer.code) return true;
      const others = vocab.regionCountries.get(inner.code);
      return (
        !!countries && !!others && [...others].some((c) => countries.has(c))
      );
    }
    if (inner.kind === 'country') return !!countries?.has(inner.code);
    if (inner.kind === 'city')
      return inner.countryCode !== null && !!countries?.has(inner.countryCode);
    return false;
  }
  if (outer.kind === 'country') {
    if (inner.kind === 'country') return inner.code === outer.code;
    if (inner.kind === 'city') return inner.countryCode === outer.code;
    return false;
  }
  if (inner.kind !== 'city') return false;
  if (outer.cityId !== null && inner.cityId !== null)
    return outer.cityId === inner.cityId;
  return (
    outer.countryCode === inner.countryCode &&
    foldPlaceName(outer.name) === foldPlaceName(inner.name)
  );
}

function overlaps(a: Place, b: Place, vocab: PlaceVocabulary): boolean {
  return contains(a, b, vocab) || contains(b, a, vocab);
}

/** Whether `outer` is a country holding the city `inner`: a coarser name for it. */
function countryHoldsCity(
  outer: Place,
  inner: Place,
  vocab: PlaceVocabulary,
): boolean {
  return (
    outer.kind === 'country' &&
    inner.kind === 'city' &&
    contains(outer, inner, vocab)
  );
}

/**
 * The listing places with only the most specific kept: a country holding a listed city
 * is dropped. The sources of one posting name the same place at different granularity,
 * and the city is what the job offers. Regions and worldwide are never dropped: they
 * state a hiring area (remote in the EU, anywhere), not a coarser name for one place.
 */
export function mostSpecificPlaces<T extends Place>(
  places: T[],
  vocab: PlaceVocabulary,
): T[] {
  return places.filter(
    (p) => !places.some((q) => countryHoldsCity(p, q, vocab)),
  );
}

/**
 * The same place: the same kind and the same region or country code, or for a city
 * the same city id, else (one has no id) the same country and folded name.
 */
export function samePlace(a: Place, b: Place): boolean {
  switch (a.kind) {
    case 'worldwide':
      return b.kind === 'worldwide';
    case 'region':
    case 'country':
      return b.kind === a.kind && b.code === a.code;
    case 'city':
      if (b.kind !== 'city') return false;
      if (a.cityId !== null && b.cityId !== null) return a.cityId === b.cityId;
      return (
        a.countryCode === b.countryCode &&
        foldPlaceName(a.name) === foldPlaceName(b.name)
      );
  }
}

/** The places in order, each kept only the first time `samePlace` sees it. */
export function distinctPlaces<T extends Place>(places: T[]): T[] {
  const kept: T[] = [];
  for (const p of places) if (!kept.some((k) => samePlace(k, p))) kept.push(p);
  return kept;
}

/** "Listing: remote, Paris, France": the quote of a fact taken from the listing. */
function listingQuote(...parts: (string | null)[]): string {
  const said = parts.filter((p): p is string => !!p);
  return said.length ? `Listing: ${said.join(', ')}` : 'Listing';
}

/** The description's top-level arrangement, when it states one. */
function statedArrangement(
  extraction: ReadableExtraction,
): Fact<string> | null {
  const top = extraction.arrangement;
  return top.value !== null && top.value !== UNSTATED ? top : null;
}

/** The less certain of two confidences. */
const leastSure = (
  a: FactOpening['confidence'],
  b: FactOpening['confidence'],
): FactOpening['confidence'] =>
  a === 'unsure' || b === 'unsure' ? 'unsure' : 'sure';

/**
 * The openings: the description's, or one built from the listing (spec "The listing opening").
 * An arrangement comes from the opening, else the description's top-level arrangement, else
 * the listing's; each opening records the source of its arrangement and of its places.
 */
function combineOpenings(
  described: FactOpening[],
  listing: ListingFacts,
  top: Fact<string> | null,
  vocab: PlaceVocabulary,
): FactOpening[] {
  const silent = described.every(
    (o) =>
      o.places.length === 0 &&
      o.scope.kind === 'unstated' &&
      o.timezones.length === 0,
  );
  const stated = described.some((o) =>
    o.arrangements.some((a) => a !== UNSTATED),
  );
  const places = listing.places;
  // The listing opening is built only when the listing gives it something: a place, or an
  // arrangement the description does not state anywhere.
  const listed =
    places.length > 0 || (top === null && listing.arrangement !== null);
  if (silent && listed && !stated) {
    const arrangement = top?.value ?? listing.arrangement ?? UNSTATED;
    const quote = top
      ? [top.quote, listingQuote(listing.locationText)]
          .filter(Boolean)
          .join(' | ')
      : listingQuote(listing.arrangement, listing.locationText);
    const base = {
      arrangements: [arrangement],
      timezones: [],
      quote,
      confidence: top?.confidence ?? ('sure' as const),
      arrangementSource: top ? ('description' as const) : ('linkedin' as const),
      placesSource: 'linkedin' as const,
      scopeSource: 'linkedin' as const,
    };
    const unstatedScope: FactOpening['scope'] = {
      kind: 'unstated',
      places: [],
      quote: '',
    };
    if (places.length === 0)
      return [{ ...base, places: [], scope: unstatedScope, listedPlaces: [] }];
    if (arrangement === 'remote')
      return [
        {
          ...base,
          places: [],
          scope: unstatedScope,
          listedPlaces: [...places],
        },
      ];
    return [
      {
        ...base,
        places: [...places],
        scope: unstatedScope,
        listedPlaces: [],
      },
    ];
  }
  // The listing supplies only the place, to each opening with none: as the office of one
  // with an office arrangement, as the scope of a remote-only one that states none. The
  // description's arrangement, confidence and time zones stand.
  const filled = described.map((o) =>
    fillArrangement(o, top, listing.arrangement),
  );
  if (places.length === 0) return filled;
  return filled.map((o) => {
    const added = [o.quote, listingQuote(listing.locationText)]
      .filter(Boolean)
      .join(' | ');
    if (isRemoteOnly(o)) {
      if (o.scope.kind !== 'unstated')
        return places.length > 1 ? widenToListing(o, places, added, vocab) : o;
      // The listing place is where the job is listed, not a limit on who is hired.
      return { ...o, listedPlaces: [...places] };
    }
    if (o.places.length > 0)
      return places.length > 1 ? widenToListing(o, places, added, vocab) : o;
    // No office place from the description: the listing's places are the office, and a
    // scope the description names (a hybrid-or-remote opening) widens like any other.
    const widened =
      places.length > 1 ? widenToListing(o, places, added, vocab) : o;
    return {
      ...widened,
      places: [...places],
      quote: added,
      placesSource: 'linkedin',
    };
  });
}

/**
 * A job posted in several places (spec "Places the description names"): the description
 * was read from one copy, so an office or scope place it names that is one of the
 * listing's places (the same place, or a city or country overlapping one) stands for
 * every listing place too: it is kept, followed by every listing place but a country
 * holding it (when it is a city), deduplicated by `samePlace`, so a wider described place never narrows. Regions and worldwide are never
 * widened, and places that are no listing place stay. The opening's quote gains the listing's when anything changed; a
 * scope that would take the worldwide place becomes `anywhere`.
 */
function widenToListing(
  o: FactOpening,
  listed: Place[],
  added: string,
  vocab: PlaceVocabulary,
): FactOpening {
  const isListed = (p: Place): boolean =>
    listed.some(
      (l) =>
        samePlace(p, l) ||
        ((p.kind === 'city' || p.kind === 'country') && overlaps(p, l, vocab)),
    );
  // A listing country holding the described city is never added beside it.
  const widen = (ps: Place[]): Place[] | null =>
    ps.some(isListed)
      ? distinctPlaces(
          ps.flatMap((p) =>
            isListed(p)
              ? [p, ...listed.filter((l) => !countryHoldsCity(l, p, vocab))]
              : [p],
          ),
        )
      : null;
  const places = widen(o.places);
  const scopePlaces = widen(o.scope.places);
  if (places === null && scopePlaces === null) return o;
  let scope = o.scope;
  if (scopePlaces !== null)
    scope = scopePlaces.some((p) => p.kind === 'worldwide')
      ? { kind: 'anywhere', places: [], quote: o.scope.quote }
      : { ...o.scope, places: scopePlaces };
  return { ...o, places: places ?? o.places, scope, quote: added };
}

const isRemoteOnly = (o: FactOpening): boolean =>
  o.arrangements.every((a) => a === 'remote');

/**
 * An opening whose arrangement is only `unstated` takes the description's top-level
 * arrangement (with that fact's confidence), else the listing's (sure).
 */
function fillArrangement(
  o: FactOpening,
  top: Fact<string> | null,
  listed: string | null,
): FactOpening {
  if (o.arrangements.some((a) => a !== UNSTATED)) return o;
  if (top?.value)
    return {
      ...o,
      arrangements: [top.value],
      confidence: leastSure(o.confidence, top.confidence),
      arrangementSource: 'description',
    };
  if (listed === null) return o;
  return { ...o, arrangements: [listed], arrangementSource: 'linkedin' };
}

/**
 * The job's arrangement: the description's top-level one; else the one its openings state
 * (with the least sure of their confidences, and their quotes; `unstated` when they state
 * several, so the openings speak for themselves); else the listing's.
 */
function combineArrangement(
  extraction: ReadableExtraction,
  listing: ListingFacts,
): SourcedFact<string> {
  const described = extraction.arrangement;
  if (described.value !== null && described.value !== UNSTATED)
    return fromDescription(described);
  const stating = extraction.openings.filter((o) =>
    o.arrangements.some((a) => a !== UNSTATED),
  );
  if (stating.length > 0) {
    const stated = [
      ...new Set(
        stating.flatMap((o) => o.arrangements.filter((a) => a !== UNSTATED)),
      ),
    ];
    return {
      value: stated.length === 1 ? stated[0] : UNSTATED,
      confidence: stating
        .map((o) => o.confidence)
        .reduce<FactOpening['confidence']>(leastSure, 'sure'),
      source: 'description',
      quote: stating
        .map((o) => o.quote)
        .filter(Boolean)
        .join(' | '),
    };
  }
  if (listing.arrangement !== null)
    return {
      value: listing.arrangement,
      confidence: 'sure',
      source: 'linkedin',
      quote: listingQuote(listing.arrangement),
    };
  return { ...fromDescription(described), value: UNSTATED };
}

function arrangementConflict(
  extraction: ReadableExtraction,
  listing: ListingFacts,
): FactConflict | null {
  if (listing.arrangement === null) return null;
  const top = statedArrangement(extraction);
  const stating = extraction.openings.filter((o) =>
    o.arrangements.some((a) => a !== UNSTATED),
  );
  const stated = [
    ...new Set([
      ...stating.flatMap((o) => o.arrangements.filter((a) => a !== UNSTATED)),
      ...(top?.value ? [top.value] : []),
    ]),
  ];
  if (stated.length === 0 || stated.includes(listing.arrangement)) return null;
  const quotes = stating.map((o) => o.quote).filter(Boolean);
  return {
    field: 'arrangement',
    listingValue: listing.arrangement,
    descriptionValue: stated,
    // The openings' quotes; the top-level one when no opening has a quote of its own.
    quote: (quotes.length ? quotes : [top?.quote ?? '']).join(' | '),
    winner: 'description',
  };
}

function placesConflict(
  described: FactOpening[],
  listing: ListingFacts,
  vocab: PlaceVocabulary,
): FactConflict | null {
  const listed = listing.places;
  const withPlaces = described.filter(
    (o) => o.places.length > 0 || o.scope.places.length > 0,
  );
  const places = withPlaces.flatMap((o) =>
    o.places.length > 0 ? o.places : o.scope.places,
  );
  if (listed.length === 0 || places.length === 0) return null;
  // A job in several places contradicts its description only when no place overlaps.
  if (listed.some((l) => places.some((p) => overlaps(p, l, vocab))))
    return null;
  return {
    field: 'places',
    listingValue: listed[0],
    descriptionValue: places,
    quote: withPlaces
      .map((o) => o.quote)
      .filter(Boolean)
      .join(' | '),
    winner: 'description',
  };
}

function cleanSalary(salary: FactSalary): FactSalary {
  return { ...salary, currency: cleanCurrency(salary.currency) };
}

function salariesDisagree(a: FactSalary, b: FactSalary): boolean {
  if (a.currency !== null && b.currency !== null && a.currency !== b.currency)
    return true;
  if (a.period !== b.period) return false;
  const aLo = a.min ?? a.max;
  const aHi = a.max ?? a.min;
  const bLo = b.min ?? b.max;
  const bHi = b.max ?? b.min;
  if (aLo === null || aHi === null || bLo === null || bHi === null)
    return false;
  return aLo > bHi || bLo > aHi;
}

function combineSalary(
  extraction: ReadableExtraction,
  listing: ListingFacts,
  openings: FactOpening[],
): { fact: SourcedFact<FactSalary>; conflict: FactConflict | null } {
  const described = extraction.salary;
  const listed = listing.salary ? cleanSalary(listing.salary) : null;
  if (described.value !== null) {
    const value = cleanSalary(described.value);
    // A bare "$" read as USD on a job placed only outside the US is a guess.
    const bareDollar =
      value.currency === 'USD' &&
      hasBareDollar(described.quote) &&
      namesPlaceOutsideUsOnly(openings);
    const fact = { ...fromDescription(described), value };
    return {
      fact: bareDollar ? { ...fact, confidence: 'unsure' } : fact,
      conflict:
        listed && salariesDisagree(value, listed)
          ? {
              field: 'salary',
              listingValue: listed,
              descriptionValue: value,
              quote: described.quote,
              winner: 'description',
            }
          : null,
    };
  }
  if (listed)
    return {
      fact: {
        value: listed,
        confidence: 'sure',
        source: 'linkedin',
        quote: listingQuote('salary'),
      },
      conflict: null,
    };
  return {
    fact: { ...fromDescription(described), value: null },
    conflict: null,
  };
}

/** A description value outside the set LinkedIn's broad value allows. */
function codeConflict(
  field: 'seniority' | 'contractType',
  fact: Fact<string>,
  listingText: string | null,
  sets: Record<string, string[]>,
): FactConflict | null {
  const value = fact.value;
  if (value === null || value === UNSTATED || listingText === null) return null;
  const text = listingText.trim();
  if (LINKEDIN_NO_EVIDENCE.has(text)) return null;
  const allowed = Object.hasOwn(sets, text) ? sets[text] : undefined;
  if (!allowed || allowed.includes(value)) return null;
  return {
    field,
    listingValue: listingText,
    descriptionValue: value,
    quote: fact.quote,
    winner: 'description',
  };
}

/**
 * The facts the matcher reads: the description wins whenever it states a fact;
 * the listing fills only arrangement, place and salary, and sets `closed`.
 * Engagement and contract months are carried for display only. The posting's languages
 * are detected from `descriptionText` (null or short text is not confident).
 * Every disagreement is returned as a conflict.
 */
export function combineFacts(args: {
  extraction: ReadableExtraction;
  listing: ListingFacts;
  vocab: PlaceVocabulary;
  now: Date;
  descriptionText: string | null;
}): { facts: JobFactsDocument; conflicts: FactConflict[] } {
  const { extraction, vocab, now, descriptionText } = args;
  const listing: ListingFacts = {
    ...args.listing,
    places: mostSpecificPlaces(args.listing.places, vocab),
  };
  const description = describe(extraction, vocab);
  const described = description.openings;
  const openings = combineOpenings(
    described,
    listing,
    statedArrangement(extraction),
    vocab,
  );
  const salary = combineSalary(extraction, listing, openings);

  const facts: JobFactsDocument = {
    version: FACTS_VERSION,
    position: fromDescription(extraction.position),
    isSoftwareEngineeringRole: fromDescription(
      extraction.isSoftwareEngineeringRole,
    ),
    seniority: fromDescription(extraction.seniority),
    yearsRequired: fromDescription(extraction.yearsRequired),
    contractType: fromDescription(extraction.contractType),
    engagement: fromDescription(extraction.engagement),
    contractMonths: fromDescription(extraction.contractMonths),
    requiredLanguages: fromDescription(extraction.requiredLanguages),
    workAuthorization: fromDescription(extraction.workAuthorization),
    techStack: fromDescription(extraction.techStack),
    arrangement: combineArrangement(extraction, listing),
    openings,
    salary: salary.fact,
    closed: listing.expiresAt !== null && listing.expiresAt <= now,
    listingPlaces: listing.listingPlaces,
    companyLocation: description.companyLocation,
    postingLanguages: detectPostingLanguages(descriptionText ?? ''),
  };

  const conflicts = [
    arrangementConflict(extraction, listing),
    placesConflict(described, listing, vocab),
    salary.conflict,
    codeConflict(
      'seniority',
      extraction.seniority,
      listing.experienceLevel,
      EXPERIENCE_LEVEL_SENIORITY,
    ),
    codeConflict(
      'contractType',
      extraction.contractType,
      listing.contractText,
      LINKEDIN_CONTRACT_TYPES,
    ),
  ].filter((c): c is FactConflict => c !== null);

  return { facts, conflicts };
}
