import { describe, expect, it } from 'vitest';
import { sendFit } from './send-fit';
import {
  BHG_CHECKS,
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
  stackCheck('pass', [{ unit: 'react', importance: 8, mastery: 10 }]),
];

describe('sendFit', () => {
  it.each(SEND_FIT_CASES)('$name', (c) =>
    expect(sendFit(c.checks, c.reviewedRule)?.code ?? null).toBe(c.code),
  );
  it('names the uncovered top units', () =>
    expect(sendFit(BHG_CHECKS, null)).toEqual({
      code: 'lead_stack_uncovered',
      missing: ['csharp', 'dotnet'],
    }));
  // The stack check as the matcher stores it (dev, role 01a255bf…): the name is under `unit`.
  it('names units as the matcher stores them, groups included', () =>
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
              units: [
                { unit: 'csharp or dotnet', mastery: null, importance: 9 },
                { unit: 'react', mastery: 10, importance: 8 },
                { unit: 'azure', mastery: null, importance: 6 },
              ],
            },
          },
        ],
        null,
      ),
    ).toEqual({ code: 'lead_stack_uncovered', missing: ['csharp or dotnet'] }));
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
      why: 'also_ok',
      reason: TIER3_REASON,
    }));
  it('a region not recognised says so', () =>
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
  it('no units: nothing missing', () =>
    expect(sendFit([locationCheck('pass'), stackCheck('pass')], null)).toEqual({
      code: 'lead_stack_uncovered',
      missing: [],
    }));
});
