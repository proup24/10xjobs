import { describe, expect, it } from 'vitest';
import { sendFit } from './send-fit';
import {
  BHG_CHECKS,
  locationCheck,
  SEND_FIT_CASES,
  stackCheck,
} from './send-fit.cases';

const locUnknown = (detail: unknown) => [
  locationCheck('unknown', detail),
  stackCheck('pass', [{ code: 'react', importance: 8, mastery: 10 }]),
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
  it('no place when no opening names one', () =>
    expect(sendFit(locUnknown([{ places: [] }]), null)).toEqual({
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
        locUnknown([{ places: [{ kind: 'country', code: 'US' }] }]),
        null,
      ),
    ).toEqual({ code: 'location_unconfirmed', why: 'other' }));
  it('no units: nothing missing', () =>
    expect(sendFit([locationCheck('pass'), stackCheck('pass')], null)).toEqual({
      code: 'lead_stack_uncovered',
      missing: [],
    }));
});
