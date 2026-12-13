// Shared cases for sendFit and the Postgres function public.email_send_fit.
// Plain JSON data, free of test-framework imports, so a db-test parity spec can send each
// `checks` through JSON.stringify to SQL.

export type SendFitCase = {
  name: string;
  checks: unknown;
  reviewedRule: string | null;
  code: 'location_unconfirmed' | 'lead_stack_uncovered' | null;
};

// A main unit as the matcher stores it in the stack check's detail (StackDetail.mains).
type Main = { unit: string; covered: boolean; mainCovered: boolean };

const opening = (places: unknown[]) => ({ places });
const FR = { kind: 'country', code: 'FR' };
const US = { kind: 'country', code: 'US' };

// A remote opening as the matcher stores it: office places only for hybrid and onsite; who
// can be hired remotely is the scope.
export const remoteOpening = (scope: {
  kind: 'anywhere' | 'stated' | 'hinted' | 'unstated';
  places: unknown[];
  quote: string;
}) => ({ arrangements: ['remote'], places: [], scope, timezones: [] });

// The location check as the matcher stores it: detail is `{ tier, openings }`.
export const locationDetail = (
  tier: number | null,
  openings: unknown[] = [opening([FR])],
) => ({
  tier,
  openings,
});
export const locationCheck = (
  outcome: string,
  detail: unknown = locationDetail(1),
  reason?: string,
) => ({
  rule: 'location',
  outcome,
  detail,
  ...(reason === undefined ? {} : { reason }),
});

/** A tier-3 pass: remote, hiring only in the US, an "OK too" place. */
export const TIER3_REASON = 'US only, the form may ask for work authorization';
export const tier3Check = locationCheck(
  'pass',
  locationDetail(3, [
    remoteOpening({ kind: 'stated', places: [US], quote: 'Remote (US)' }),
  ]),
  TIER3_REASON,
);

/** A hiring region the matcher could not place: unknown at tier 2. */
export const UNRECOGNISED_REASON = 'region not recognised: XX';
export const unrecognisedCheck = locationCheck(
  'unknown',
  locationDetail(2, [
    remoteOpening({
      kind: 'stated',
      places: [{ kind: 'country', code: 'XX' }],
      quote: 'Remote (XX)',
    }),
  ]),
  UNRECOGNISED_REASON,
);
// The stack check as the matcher stores it: detail is StackDetail (mains, missing, ...). With
// no mains, the detail is a row decided before mains (an empty object). `requiredCovered`
// defaults to the covered mains; `missing` adds `extraMissing` (uncovered must units).
export const stackCheck = (
  outcome: string,
  mains?: Main[],
  requiredCovered: number = (mains ?? []).filter((m) => m.covered).length,
  extraMissing: string[] = [],
) => ({
  rule: 'stack',
  outcome,
  detail:
    mains === undefined
      ? {}
      : {
          mains,
          missing: [
            ...mains.filter((m) => !m.covered).map((m) => m.unit),
            ...extraMissing,
          ],
          missingLanguages: [],
          niceCovered: [],
          niceMissing: [],
          requiredCovered,
        },
});

const main = (unit: string, covered: boolean): Main => ({
  unit,
  covered,
  mainCovered: covered,
});

const covered: Main[] = [main('typescript', true), main('react', true)];
const oneUncovered: Main[] = [main('typescript', true), main('react', false)];
export const BHG_MAINS: Main[] = [
  main('csharp', false),
  main('dotnet', false),
  main('react', true),
];

export const BHG_CHECKS = [
  locationCheck('pass'),
  stackCheck('pass', BHG_MAINS),
];

// A stack check decided by the old matcher (before mains): units with importance and mastery.
export const legacyStackCheck = {
  rule: 'stack',
  outcome: 'pass',
  detail: {
    units: [
      { unit: 'typescript', importance: 9, mastery: 10 },
      { unit: 'react', importance: 8, mastery: 10 },
    ],
  },
};

export const SEND_FIT_CASES: readonly SendFitCase[] = [
  {
    name: 'location pass tier 2 fits',
    checks: [
      locationCheck('pass', locationDetail(2)),
      stackCheck('pass', covered),
    ],
    reviewedRule: null,
    code: null,
  },
  {
    name: 'location pass tier 3 is not confirmed',
    checks: [tier3Check, stackCheck('pass', covered)],
    reviewedRule: null,
    code: 'location_unconfirmed',
  },
  {
    name: 'location unknown, region not recognised, is not confirmed',
    checks: [unrecognisedCheck, stackCheck('pass', covered)],
    reviewedRule: null,
    code: 'location_unconfirmed',
  },
  {
    name: 'location pass, tier not a number, is not confirmed',
    checks: [
      locationCheck('pass', { tier: 'one', openings: [opening([FR])] }),
      stackCheck('pass', covered),
    ],
    reviewedRule: null,
    code: 'location_unconfirmed',
  },
  {
    name: 'location pass, tier a numeric string, is not confirmed',
    checks: [
      locationCheck('pass', { tier: '1', openings: [opening([FR])] }),
      stackCheck('pass', covered),
    ],
    reviewedRule: null,
    code: 'location_unconfirmed',
  },
  {
    name: 'location pass without a tier (decided before tiers)',
    checks: [
      locationCheck('pass', [opening([FR])]),
      stackCheck('pass', covered),
    ],
    reviewedRule: null,
    code: 'location_unconfirmed',
  },
  {
    name: 'location unknown tier 2 is not confirmed',
    checks: [
      locationCheck('unknown', locationDetail(2)),
      stackCheck('pass', covered),
    ],
    reviewedRule: null,
    code: 'location_unconfirmed',
  },
  {
    name: 'location pass tier 3 but reviewed on location',
    checks: [tier3Check, stackCheck('pass', covered)],
    reviewedRule: 'location',
    code: null,
  },
  {
    name: 'fits: both pass, every main covered',
    checks: [locationCheck('pass'), stackCheck('pass', covered)],
    reviewedRule: null,
    code: null,
  },
  {
    name: 'location unknown',
    checks: [locationCheck('unknown'), stackCheck('pass', covered)],
    reviewedRule: null,
    code: 'location_unconfirmed',
  },
  {
    name: 'location fail',
    checks: [locationCheck('fail'), stackCheck('pass', covered)],
    reviewedRule: null,
    code: 'location_unconfirmed',
  },
  {
    name: 'location unknown but reviewed on location',
    checks: [locationCheck('unknown'), stackCheck('pass', covered)],
    reviewedRule: 'location',
    code: null,
  },
  {
    name: 'stack pass, every main covered',
    checks: [locationCheck('pass'), stackCheck('pass', covered)],
    reviewedRule: null,
    code: null,
  },
  {
    name: 'stack pass, a main not covered',
    checks: [locationCheck('pass'), stackCheck('pass', oneUncovered)],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'stack pass, no main requirement, a must covered',
    checks: [locationCheck('pass'), stackCheck('pass', [], 1, ['docker'])],
    reviewedRule: null,
    code: null,
  },
  {
    name: 'stack pass, no main requirement, nothing required covered',
    checks: [
      locationCheck('pass'),
      stackCheck('pass', [], 0, ['kafka', 'docker']),
    ],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'stack pass, nothing required covered but reviewed on stack',
    checks: [
      locationCheck('pass'),
      stackCheck('pass', [], 0, ['kafka', 'docker']),
    ],
    reviewedRule: 'stack',
    code: null,
  },
  {
    name: 'stack pass, no main, written before requiredCovered',
    checks: [
      locationCheck('pass'),
      {
        rule: 'stack',
        outcome: 'pass',
        detail: { mains: [], missing: ['kafka'] },
      },
    ],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'stack pass, requiredCovered not a JSON number',
    checks: [
      locationCheck('pass'),
      {
        rule: 'stack',
        outcome: 'pass',
        detail: { mains: [], missing: [], requiredCovered: '1' },
      },
    ],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'stack pass, a main covered is not a JSON true',
    checks: [
      locationCheck('pass'),
      {
        rule: 'stack',
        outcome: 'pass',
        detail: { mains: [{ unit: 'react', covered: 'true' }] },
      },
    ],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'stack pass, mains not an array',
    checks: [
      locationCheck('pass'),
      { rule: 'stack', outcome: 'pass', detail: { mains: {} } },
    ],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'stack pass decided before mains (no mains key)',
    checks: [locationCheck('pass'), stackCheck('pass')],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'stack pass decided before mains, units all covered',
    checks: [locationCheck('pass'), legacyStackCheck],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'stack decided before mains but reviewed on stack',
    checks: [locationCheck('pass'), legacyStackCheck],
    reviewedRule: 'stack',
    code: null,
  },
  {
    name: 'stack fail',
    checks: [locationCheck('pass'), stackCheck('fail', covered)],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'stack unknown, every main covered',
    checks: [locationCheck('pass'), stackCheck('unknown', covered)],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'stack fail but reviewed on stack',
    checks: [locationCheck('pass'), stackCheck('fail', oneUncovered)],
    reviewedRule: 'stack',
    code: null,
  },
  {
    name: 'no stack check',
    checks: [locationCheck('pass')],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'both failing: location first',
    checks: [locationCheck('fail'), stackCheck('fail', oneUncovered)],
    reviewedRule: null,
    code: 'location_unconfirmed',
  },
  {
    name: 'checks null',
    checks: null,
    reviewedRule: null,
    code: 'location_unconfirmed',
  },
  {
    name: 'dev BHG case: mains csharp and dotnet uncovered',
    checks: BHG_CHECKS,
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
];
