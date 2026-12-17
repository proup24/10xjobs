import { describe, expect, it } from 'vitest';
import { sendFit } from './send-fit';
import {
  BHG_CHECKS,
  legacyStackCheck,
  locationCheck,
  remoteOpening,
  SEND_FIT_CASES,
  stackCheck,
  TIER3_REASON,
  tier3Check,
  UNRECOGNISED_REASON,
  unrecognisedCheck,
} from './send-fit.cases';

const locUnknown = (detail: unknown) => [
  locationCheck('unknown', detail),
  stackCheck('pass', [{ unit: 'react', covered: true, mainCovered: true }]),
];

describe('sendFit', () => {
  it.each(SEND_FIT_CASES)('$name', (c) =>
    expect(sendFit(c.checks, c.reviewedRule)?.code ?? null).toBe(c.code),
  );
  it('names the uncovered mains', () =>
    expect(sendFit(BHG_CHECKS, null)).toEqual({
      code: 'lead_stack_uncovered',
      missing: ['csharp', 'dotnet'],
    }));
  // The stack check as the matcher stores it (StackDetail): a group's label is "a or b".
  it('names mains as the matcher stores them, groups included', () =>
    expect(
      sendFit(
        [
          {
            rule: 'location',
            outcome: 'pass',
            detail: { tier: 1, openings: [{ places: [] }] },
          },
          {
            rule: 'stack',
            outcome: 'pass',
            detail: {
              mains: [
                {
                  unit: 'csharp or dotnet',
                  covered: false,
                  mainCovered: false,
                },
                { unit: 'react', covered: true, mainCovered: true },
              ],
              missing: ['csharp or dotnet', 'azure'],
              missingLanguages: [],
              niceCovered: [],
              niceMissing: [],
            },
          },
        ],
        null,
      ),
    ).toEqual({ code: 'lead_stack_uncovered', missing: ['csharp or dotnet'] }));
  it('a stack fail names its uncovered mains', () =>
    expect(
      sendFit(
        [
          locationCheck('pass'),
          stackCheck('fail', [
            { unit: 'java', covered: false, mainCovered: false },
          ]),
        ],
        null,
      ),
    ).toEqual({ code: 'lead_stack_uncovered', missing: ['java'] }));
  it('a row decided before mains holds with nothing named', () =>
    expect(sendFit([locationCheck('pass'), legacyStackCheck], null)).toEqual({
      code: 'lead_stack_uncovered',
      missing: [],
    }));
  it('no place when no opening names one', () =>
    expect(
      sendFit(locUnknown({ tier: null, openings: [{ places: [] }] }), null),
    ).toEqual({
      code: 'location_unconfirmed',
      why: 'no_place',
    }));
  it('no place when detail has no openings', () =>
    expect(sendFit(locUnknown({ tier: 2, openings: [] }), null)).toEqual({
      code: 'location_unconfirmed',
      why: 'no_place',
    }));
  it('no place when detail is not an array', () =>
    expect(sendFit(locUnknown(null), null)).toEqual({
      code: 'location_unconfirmed',
      why: 'no_place',
    }));
  it('other when an opening names a place', () =>
    expect(
      sendFit(
        locUnknown({
          tier: 3,
          openings: [{ places: [{ kind: 'country', code: 'US' }] }],
        }),
        null,
      ),
    ).toEqual({ code: 'location_unconfirmed', why: 'other' }));
  it('a tier-3 pass names the location reason, not a missing place', () =>
    expect(sendFit([tier3Check, stackCheck('pass', [])], null)).toEqual({
      code: 'location_unconfirmed',
      why: 'likely_elsewhere',
      reason: TIER3_REASON,
    }));
  it('Region unclear is held as unrecognised', () =>
    expect(sendFit([unrecognisedCheck], null)).toEqual({
      code: 'location_unconfirmed',
      why: 'unrecognised',
      reason: UNRECOGNISED_REASON,
    }));
  it('no place when the only opening is remote with an unstated scope', () =>
    expect(
      sendFit(
        locUnknown({
          tier: 2,
          openings: [
            remoteOpening({ kind: 'unstated', places: [], quote: '' }),
          ],
        }),
        null,
      ),
    ).toEqual({ code: 'location_unconfirmed', why: 'no_place' }));
  it('other when a remote opening names its hiring scope', () =>
    expect(
      sendFit(
        locUnknown({
          tier: 2,
          openings: [
            remoteOpening({
              kind: 'hinted',
              places: [{ kind: 'country', code: 'US' }],
              quote: '401(k)',
            }),
          ],
        }),
        null,
      ),
    ).toEqual({ code: 'location_unconfirmed', why: 'other' }));
  it('a tier-3 pass with no reason (unexpected) falls back to other', () =>
    expect(
      sendFit(
        [{ ...tier3Check, reason: undefined }, stackCheck('pass', [])],
        null,
      ),
    ).toEqual({ code: 'location_unconfirmed', why: 'other' }));
  it('nothing required covered: names the missing units', () =>
    expect(
      sendFit(
        [locationCheck('pass'), stackCheck('pass', [], 0, ['kafka', 'docker'])],
        null,
      ),
    ).toEqual({ code: 'lead_stack_uncovered', missing: ['kafka', 'docker'] }));
  it('nothing required covered, no missing array: nothing named', () =>
    expect(
      sendFit(
        [
          locationCheck('pass'),
          { rule: 'stack', outcome: 'pass', detail: { mains: [] } },
        ],
        null,
      ),
    ).toEqual({ code: 'lead_stack_uncovered', missing: [] }));
  it('no mains key: nothing missing', () =>
    expect(sendFit([locationCheck('pass'), stackCheck('pass')], null)).toEqual({
      code: 'lead_stack_uncovered',
      missing: [],
    }));
});
