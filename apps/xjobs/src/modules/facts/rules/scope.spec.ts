import type { Place } from '../../processor/schema/extraction';
import type { OpeningV4 as Opening } from '../../processor/schema/extraction-v4';
import { translateOpening } from './scope';

const city = (name: string, countryCode: string): Place => ({
  kind: 'city',
  name,
  countryCode,
  cityId: null,
});
const country = (code: string): Place => ({ kind: 'country', code });
const region = (code: string): Place => ({ kind: 'region', code });
const WORLD: Place = { kind: 'worldwide' };

const opening = (p: Partial<Opening>): Opening => ({
  arrangements: ['unstated'],
  places: [],
  placeStrictness: 'unstated',
  timezones: [],
  quote: 'q',
  confidence: 'sure',
  decidedBy: 'generator',
  ...p,
});

describe('translateOpening', () => {
  it('rule 1: a worldwide place makes the scope anywhere and is dropped; an office city stays', () => {
    expect(
      translateOpening(
        opening({
          places: [city('London', 'GB'), WORLD],
          placeStrictness: 'mention',
        }),
      ),
    ).toEqual({
      places: [city('London', 'GB')],
      scope: { kind: 'anywhere', places: [], quote: 'q' },
      company: [],
    });
    expect(
      translateOpening(
        opening({
          arrangements: ['remote'],
          places: [WORLD],
          placeStrictness: 'limit',
        }),
      ),
    ).toEqual({
      places: [],
      scope: { kind: 'anywhere', places: [], quote: 'q' },
      company: [],
    });
  });

  it('rule 2: mentioned regions go to the company and the scope is unstated', () => {
    expect(
      translateOpening(
        opening({ places: [region('EMEA')], placeStrictness: 'mention' }),
      ),
    ).toEqual({
      places: [],
      scope: { kind: 'unstated', places: [], quote: '' },
      company: [region('EMEA')],
    });
  });

  it('rule 2: an office opening keeps a mentioned city or country as its office', () => {
    expect(
      translateOpening(
        opening({
          arrangements: ['hybrid'],
          places: [region('EMEA'), city('Paris', 'FR')],
          placeStrictness: 'mention',
        }),
      ),
    ).toEqual({
      places: [city('Paris', 'FR')],
      scope: { kind: 'unstated', places: [], quote: '' },
      company: [region('EMEA')],
    });
  });

  it('rule 2: a remote-only opening keeps no mentioned place as office', () => {
    expect(
      translateOpening(
        opening({
          arrangements: ['remote'],
          places: [country('FR')],
          placeStrictness: 'mention',
        }),
      ),
    ).toMatchObject({ places: [], company: [country('FR')] });
  });

  it('rule 3: an implied place is hinted, with the opening quote', () => {
    expect(
      translateOpening(
        opening({
          arrangements: ['remote'],
          places: [country('IN')],
          placeStrictness: 'implied',
          quote: '12-18 LPA',
        }),
      ),
    ).toEqual({
      places: [],
      scope: { kind: 'hinted', places: [country('IN')], quote: '12-18 LPA' },
      company: [],
    });
  });

  it('rule 3: a non-remote opening keeps implied places as office too', () => {
    expect(
      translateOpening(
        opening({
          arrangements: ['onsite'],
          places: [country('IN')],
          placeStrictness: 'implied',
        }),
      ),
    ).toMatchObject({ places: [country('IN')], scope: { kind: 'hinted' } });
  });

  it('rule 4: a limit is a stated scope; an office arrangement keeps it as office too', () => {
    expect(
      translateOpening(
        opening({
          arrangements: ['hybrid', 'remote'],
          places: [city('Toronto', 'CA')],
          placeStrictness: 'limit',
        }),
      ),
    ).toEqual({
      places: [city('Toronto', 'CA')],
      scope: { kind: 'stated', places: [city('Toronto', 'CA')], quote: 'q' },
      company: [],
    });
    expect(
      translateOpening(
        opening({
          arrangements: ['remote'],
          places: [country('US')],
          placeStrictness: 'limit',
        }),
      ),
    ).toMatchObject({ places: [], scope: { kind: 'stated' } });
  });

  it('rule 5: a label on a remote-only opening is a stated scope', () => {
    expect(
      translateOpening(
        opening({
          arrangements: ['remote'],
          places: [country('US')],
          placeStrictness: 'label',
          quote: 'Remote (US)',
        }),
      ),
    ).toEqual({
      places: [],
      scope: { kind: 'stated', places: [country('US')], quote: 'Remote (US)' },
      company: [],
    });
  });

  it('rule 5: a label with an office arrangement and remote together is the office only', () => {
    expect(
      translateOpening(
        opening({
          arrangements: ['hybrid', 'remote'],
          places: [city('Paris', 'FR')],
          placeStrictness: 'label',
        }),
      ),
    ).toEqual({
      places: [city('Paris', 'FR')],
      scope: { kind: 'unstated', places: [], quote: '' },
      company: [],
    });
  });

  it('rule 5: a label on an office-only or unstated opening is office and stated', () => {
    for (const arrangements of [['onsite'], ['unstated']]) {
      expect(
        translateOpening(
          opening({
            arrangements,
            places: [city('Paris', 'FR')],
            placeStrictness: 'label',
          }),
        ),
      ).toMatchObject({
        places: [city('Paris', 'FR')],
        scope: { kind: 'stated', places: [city('Paris', 'FR')] },
      });
    }
  });

  it('rule 6: no places is an unstated scope', () => {
    expect(translateOpening(opening({}))).toEqual({
      places: [],
      scope: { kind: 'unstated', places: [], quote: '' },
      company: [],
    });
  });
});
