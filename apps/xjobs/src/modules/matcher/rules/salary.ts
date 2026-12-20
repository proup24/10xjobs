import { SALARY_MARGIN } from '../config/matcher.config';
import { convertPay } from './convert';
import { restsOn, type Check, type MatchProfile, type RuleName } from './types';
import type { JobFactsDocument } from 'src/modules/facts/schema/facts';

const amount = (n: number): string => n.toLocaleString('en-US');

const unsureOf = (facts: JobFactsDocument): string | null =>
  facts.salary.confidence === 'unsure' ? 'salary' : null;

export function checkSalary(
  facts: JobFactsDocument,
  profile: MatchProfile,
  rates: Map<string, number>,
): Check {
  const salary = facts.salary.value;
  const { salaryMin: min, salaryMax: max } = profile;
  const profileValue =
    min === null && max === null
      ? null
      : {
          min,
          max,
          currency: profile.salaryCurrency,
          period: profile.salaryPeriod,
        };
  const check = (
    outcome: Check['outcome'],
    reason: string,
    unsureField: string | null = null,
    detail?: unknown,
  ): Check => ({
    rule: 'salary',
    outcome,
    jobValue: salary,
    profileValue,
    reason,
    ...(detail === undefined ? {} : { detail }),
    ...restsOn(unsureField),
  });

  if (
    (min === null && max === null) ||
    profile.salaryCurrency === null ||
    profile.salaryPeriod === null
  )
    // Nothing to check: a pass, so it does not mark the match unverified.
    return check('pass', 'you set no salary range');
  if (!salary) return check('unknown', 'job states no salary');
  // The job's pay is the midpoint of a stated range, else whichever edge it states.
  const average =
    salary.min !== null && salary.max !== null
      ? (salary.min + salary.max) / 2
      : (salary.max ?? salary.min);
  if (average === null) return check('unknown', 'job states no salary amount');
  if (average <= 0) return check('unknown', 'the job states no usable amount');
  if (salary.currency === null)
    return check('unknown', 'job salary has no known currency');
  const converted = convertPay(
    average,
    { currency: salary.currency, period: salary.period },
    { currency: profile.salaryCurrency, period: profile.salaryPeriod },
    rates,
  );
  if (converted === null)
    return check(
      'unknown',
      `cannot convert ${salary.currency} to ${profile.salaryCurrency}`,
    );
  const rounded = Math.round(converted);
  const unit = `${profile.salaryCurrency} per ${profile.salaryPeriod}`;
  const differs =
    salary.currency !== profile.salaryCurrency ||
    salary.period !== profile.salaryPeriod;
  const pays = differs
    ? `job pays about ${amount(rounded)} ${unit} (${amount(average)} ${salary.currency} per ${salary.period} on average)`
    : `job pays about ${amount(rounded)} ${unit} on average`;
  const percent = SALARY_MARGIN * 100;
  const detail = { average, converted: rounded };
  const unsure = unsureOf(facts);
  if (min !== null && converted < min) {
    const wanted = `your minimum ${amount(min)} ${unit}`;
    if (converted < min * (1 - SALARY_MARGIN))
      return check(
        'fail',
        `${pays}, more than ${percent}% below ${wanted}`,
        unsure,
        detail,
      );
    return check(
      'unknown',
      `${pays}, within ${percent}% below ${wanted}`,
      null,
      detail,
    );
  }
  if (max !== null && converted > max) {
    const wanted = `your maximum ${amount(max)} ${unit}`;
    if (converted > max * (1 + SALARY_MARGIN))
      return check(
        'fail',
        `${pays}, more than ${percent}% above ${wanted}`,
        unsure,
        detail,
      );
    return check(
      'unknown',
      `${pays}, within ${percent}% above ${wanted}`,
      null,
      detail,
    );
  }
  const range =
    min !== null && max !== null
      ? `your range ${amount(min)} to ${amount(max)} ${unit}`
      : min !== null
        ? `your minimum ${amount(min)} ${unit}`
        : `your maximum ${amount(max ?? 0)} ${unit}`;
  return check(
    'pass',
    `${pays}, ${min !== null && max === null ? 'at or above' : max !== null && min === null ? 'at or below' : 'inside'} ${range}`,
    unsure,
    detail,
  );
}

export function checkCurrency(
  facts: JobFactsDocument,
  profile: MatchProfile,
): Check {
  const currency = facts.salary.value?.currency ?? null;
  const rule: RuleName = 'currency';
  const base = {
    rule,
    jobValue: currency,
    profileValue: profile.acceptsAnyCurrency
      ? 'any'
      : profile.acceptedCurrencies,
  };
  if (currency === null)
    return {
      ...base,
      // Nothing to check: a pass, never review or a reject. When amounts come without a
      // currency, the salary check stays unknown. On an unsure salary a currency may have
      // been missed, so the pass rests on it (unverified).
      outcome: 'pass',
      reason: 'job states no salary currency',
      ...restsOn(unsureOf(facts)),
    };
  if (profile.acceptsAnyCurrency)
    return {
      ...base,
      outcome: 'pass',
      reason: 'you accept any currency',
      // Holds whatever the salary says, so it never rests on it.
      ...restsOn(null),
    };
  const accepted = profile.acceptedCurrencies.includes(currency);
  return {
    ...base,
    outcome: accepted ? 'pass' : 'fail',
    reason: accepted
      ? `job pays in ${currency}, which you accept`
      : `job pays in ${currency}; you accept [${profile.acceptedCurrencies.join(', ')}]`,
    ...restsOn(unsureOf(facts)),
  };
}
