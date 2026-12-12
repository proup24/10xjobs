// Shared cases for sendFit and the Postgres function public.email_send_fit.
// Plain JSON data, free of test-framework imports, so a db-test parity spec can send each
// `checks` through JSON.stringify to SQL.

export type SendFitCase = {
  name: string;
  checks: unknown;
  reviewedRule: string | null;
  code: 'location_unconfirmed' | 'lead_stack_uncovered' | null;
};

type Unit = { unit: string; importance: number; mastery: number | null };

const opening = (places: unknown[]) => ({ places });
const FR = { kind: 'country', code: 'FR' };

// The location check as the matcher stores it: detail is `{ tier, openings }`.
export const locationDetail = (
  tier: number | null,
  openings = [opening([FR])],
) => ({
  tier,
  openings,
});
export const locationCheck = (
  outcome: string,
  detail: unknown = locationDetail(1),
) => ({ rule: 'location', outcome, detail });
export const stackCheck = (outcome: string, units?: Unit[]) => ({
  rule: 'stack',
  outcome,
  detail: units === undefined ? {} : { units },
});

const covered: Unit[] = [
  { unit: 'typescript', importance: 9, mastery: 10 },
  { unit: 'react', importance: 8, mastery: 10 },
  { unit: 'azure', importance: 6, mastery: null },
];
const tie: Unit[] = [
  { unit: 'typescript', importance: 9, mastery: 10 },
  { unit: 'react', importance: 9, mastery: null },
  { unit: 'azure', importance: 6, mastery: null },
];
export const BHG_UNITS: Unit[] = [
  { unit: 'csharp', importance: 9, mastery: null },
  { unit: 'dotnet', importance: 9, mastery: null },
  { unit: 'react', importance: 8, mastery: 10 },
  { unit: 'typescript', importance: 8, mastery: 10 },
  { unit: 'azure', importance: 6, mastery: null },
];

export const BHG_CHECKS = [
  locationCheck('pass'),
  stackCheck('pass', BHG_UNITS),
];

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
    checks: [
      locationCheck('pass', locationDetail(3)),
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
    checks: [
      locationCheck('pass', locationDetail(3)),
      stackCheck('pass', covered),
    ],
    reviewedRule: 'location',
    code: null,
  },
  {
    name: 'fits: both pass, top units covered',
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
    name: 'stack pass, tie at top importance, one uncovered',
    checks: [locationCheck('pass'), stackCheck('pass', tie)],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'stack pass, no units',
    checks: [locationCheck('pass'), stackCheck('pass')],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'stack pass, empty units',
    checks: [locationCheck('pass'), stackCheck('pass', [])],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'stack fail',
    checks: [locationCheck('pass'), stackCheck('fail', covered)],
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
  {
    name: 'stack fail but reviewed on stack',
    checks: [locationCheck('pass'), stackCheck('fail', covered)],
    reviewedRule: 'stack',
    code: null,
  },
  {
    name: 'both failing: location first',
    checks: [locationCheck('fail'), stackCheck('fail', tie)],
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
    name: 'dev BHG case: top units csharp and dotnet uncovered',
    checks: BHG_CHECKS,
    reviewedRule: null,
    code: 'lead_stack_uncovered',
  },
];
