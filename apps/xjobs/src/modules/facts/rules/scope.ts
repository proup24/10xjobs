import type { Place } from '../../processor/schema/extraction';
import type { OpeningV4 as Opening } from '../../processor/schema/extraction-v4';
import type { HiringScope } from '../schema/facts';

const NO_SCOPE: HiringScope = { kind: 'unstated', places: [], quote: '' };

/** What a version 4 opening says, in the version 5 fields. */
export interface TranslatedOpening {
  /** Where the work is done: the office or site. */
  places: Place[];
  /** Who can be hired for the remote work. */
  scope: HiringScope;
  /** Places that describe only the company; display only. */
  company: Place[];
}

const isCityOrCountry = (
  p: Place,
): p is Extract<Place, { kind: 'city' | 'country' }> =>
  p.kind === 'city' || p.kind === 'country';

const isOffice = (o: Opening): boolean =>
  o.arrangements.some(
    (a) => a === 'hybrid' || a === 'onsite' || a === 'unstated',
  );

const isRemote = (o: Opening): boolean => o.arrangements.includes('remote');

const stated = (
  kind: 'stated' | 'hinted',
  places: Place[],
  quote: string,
): HiringScope => ({ kind, places, quote });

/**
 * Translates a version 4 opening (places with a strictness) to places, a hiring scope and
 * company places, by the spec's six rules in order. Pure code, no model call.
 * An "office arrangement" is hybrid, onsite or unstated.
 */
export function translateOpening(o: Opening): TranslatedOpening {
  const worldwide = o.places.some((p) => p.kind === 'worldwide');
  const places = o.places.filter((p) => p.kind !== 'worldwide');
  const translated = translateStrictness(o, places);
  // 1. Any worldwide place: anyone can be hired; the rest is read as it was.
  if (worldwide)
    return {
      ...translated,
      scope: { kind: 'anywhere', places: [], quote: o.quote },
    };
  return translated;
}

function translateStrictness(o: Opening, places: Place[]): TranslatedOpening {
  const office = isOffice(o);
  switch (o.placeStrictness) {
    case 'mention': {
      // 2. Mentioned places describe the company; an office opening keeps a mentioned
      // city or country as its office.
      const kept = office ? places.filter(isCityOrCountry) : [];
      return {
        places: kept,
        scope: NO_SCOPE,
        company: places.filter((p) => !kept.some((k) => k === p)),
      };
    }
    case 'implied':
      // 3. A clue: hinted, and an opening that is not remote-only keeps them as office.
      return {
        places: office ? places : [],
        scope: places.length ? stated('hinted', places, o.quote) : NO_SCOPE,
        company: [],
      };
    case 'limit':
      // 4. Limiting words: stated, and an office arrangement keeps them as office too.
      return {
        places: office ? places : [],
        scope: places.length ? stated('stated', places, o.quote) : NO_SCOPE,
        company: [],
      };
    case 'label': {
      if (places.length === 0)
        return { places: [], scope: NO_SCOPE, company: [] };
      // 5. A label: remote-only is a stated scope; with an office arrangement and remote
      // together it is the office ("hybrid or remote, Paris"); otherwise both.
      if (!office)
        return {
          places: [],
          scope: stated('stated', places, o.quote),
          company: [],
        };
      if (isRemote(o)) return { places, scope: NO_SCOPE, company: [] };
      return {
        places,
        scope: stated('stated', places, o.quote),
        company: [],
      };
    }
    case 'unstated':
      // 6. Nothing.
      return { places: [], scope: NO_SCOPE, company: [] };
  }
}
