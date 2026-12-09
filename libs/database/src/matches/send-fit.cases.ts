// Shared cases for sendFit and the Postgres function public.email_send_fit.
// Plain JSON data, free of test-framework imports, so a db-test parity spec can send each
// `checks` through JSON.stringify to SQL.

export type SendFitCase = {
  name: string;
  checks: unknown;
  reviewedRule: string | null;
  code: 'location_unconfirmed' | 'lead_stack_uncovered' | null;
};

type Unit = { code: string; importance: number; mastery: number | null };

const opening = (places: unknown[]) => ({ places });
const FR = { kind: 'country', code: 'FR' };

export const locationCheck = (
  outcome: string,
  detail: unknown = [opening([FR])],
) => ({ rule: 'location', outcome, detail });
export const stackCheck = (outcome: string, units?: Unit[]) => ({
  rule: 'stack',
  outcome,
  detail: units === undefined ? {} : { units },
});

const covered: Unit[] = [
  { code: 'typescript', importance: 9, mastery: 10 },
  { code: 'react', importance: 8, mastery: 10 },
  { code: 'azure', importance: 6, mastery: null },
];
const tie: Unit[] = [
  { code: 'typescript', importance: 9, mastery: 10 },
  { code: 'react', importance: 9, mastery: null },
  { code: 'azure', importance: 6, mastery: null },
];
export const BHG_UNITS: Unit[] = [
  { code: 'csharp', importance: 9, mastery: null },
  { code: 'dotnet', importance: 9, mastery: null },
  { code: 'react', importance: 8, mastery: 10 },
  { code: 'typescript', importance: 8, mastery: 10 },
  { code: 'azure', importance: 6, mastery: null },
];

export const BHG_CHECKS = [
  locationCheck('pass'),
  stackCheck('pass', BHG_UNITS),
];

export const SEND_FIT_CASES: readonly SendFitCase[] = [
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
