import type { JobFactsDocument } from 'src/modules/facts/schema/facts';
import type { Place } from 'src/modules/users/types/place.types';

export type CheckOutcome = 'pass' | 'fail' | 'unknown';

/**
 * Where a job lands for the user: 1 surely open to them (anywhere, where they live or can
 * work, or an office place they want), 2 region not stated (or not recognised), 3 in an
 * "OK too" place, 4 rejected on location.
 */
export type LocationTier = 1 | 2 | 3 | 4;

/** Within tier 2: 1 when a place the user is OK with too (the listing's or the company's) comes with it, else 2. */
export type LocationRank = 1 | 2;
export type RuleName =
  | 'position'
  | 'seniority'
  | 'location'
  | 'stack'
  | 'salary'
  | 'currency'
  | 'contractType'
  | 'languages'
  | 'postingLanguage'
  | 'workAuthorization'
  | 'hiringVerdict'
  | 'blockedAuthor'
  | 'postAge';

/**
 * Whether a check's outcome rests on an unsure value (a fail so marked goes to review),
 * and the fact it rests on (e.g. `seniority`, `openings`): always named when unsure.
 */
export type Sureness =
  | { unsure: false; unsureField: null }
  | { unsure: true; unsureField: string };

/** Sure when no field is named; unsure on the named field. */
export const restsOn = (field: string | null): Sureness =>
  field === null
    ? { unsure: false, unsureField: null }
    : { unsure: true, unsureField: field };

export type Check = {
  rule: RuleName;
  outcome: CheckOutcome;
  jobValue: unknown;
  profileValue: unknown;
  reason: string;
  detail?: unknown;
} & Sureness;

export type Confidence = 'sure' | 'unsure';

export interface MatchSkill {
  technology: string;
  /** Part of the profile's main stack (rule 1 reads only these). */
  isMain: boolean;
}

export type LanguageLevel = 'native' | 'fluent' | 'working';

/** Where the user may work: per user, the same for each of their profiles. */
export interface MatchEligibility {
  /** `work_authorizations`: kind is work-permit, citizenship, residency or clearance; place a country or region code. */
  authorizations: { kind: string; place: string }[];
  residenceCountry: string | null;
  /** Null (not answered) counts as no. */
  acceptsSponsorship: boolean | null;
}

/** What a LinkedIn post role job adds to the listing rules: the post's verdict, authors and age. */
export interface PostContext {
  verdictConfidence: 'sure' | 'unsure';
  /** Every author of the post and of the posts it reshares: `key` identifies the author, `name` may be empty. */
  authors: { key: string; name: string }[];
  /** Days since the earliest original's date; null when unknown. */
  ageDays: number | null;
}

export interface MatchProfile {
  id: string;
  userId: string;
  position: string;
  seniorities: string[];
  yearsOfExperience: number;
  /** Minutes. */
  timezoneMin: number;
  timezoneMax: number;
  /** Hybrid and onsite places wanted; an empty list means that arrangement is not wanted. Remote is always wanted. */
  locations: Record<'hybrid' | 'onsite', Place[]>;
  /** Regions and countries remote jobs may be limited to besides the work places (tier 3). */
  remoteAlsoOk: Place[];
  /** Where the user lives and can legally work, as upper-cased region or country codes (`workPlaceCodes`). */
  workPlaces: string[];
  skills: MatchSkill[];
  /** Pay range edges, either or both may be null; currency and period are set whenever one is. */
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: 'hour' | 'day' | 'month' | 'year' | null;
  acceptsAnyCurrency: boolean;
  acceptedCurrencies: string[];
  /** `contract_types` codes; non-empty. */
  contractTypes: string[];
  /** Spoken languages, ISO 639-1; non-empty. */
  languages: { lang: string; level: LanguageLevel }[];
  /** Posts written in a language not listed pass the postingLanguage rule. */
  acceptsOtherPostingLanguages: boolean;
  eligibility: MatchEligibility;
  /** The author keys the user blocked. */
  blockedAuthors: string[];
  /** No rule reads these: each decision records them, and a row decided before either changed is stale. `profiles.matchVersion`, bumped by triggers on any matching change. */
  matchVersion: number;
  /** `users.eligibilityVersion`, bumped by triggers whenever the eligibility changes. */
  eligibilityVersion: number;
}

export interface MatchJob {
  jobId: string;
  extractionId: string;
  factsHash: string;
  facts: JobFactsDocument;
  /** Null for a listing. */
  post: PostContext | null;
}

const RANK: Record<CheckOutcome, number> = { pass: 2, unknown: 1, fail: 0 };

/** Ranks outcomes for "best of": pass > unknown > fail. */
export function bestOutcome(outcomes: CheckOutcome[]): CheckOutcome {
  let best: CheckOutcome = 'fail';
  for (const o of outcomes) if (RANK[o] > RANK[best]) best = o;
  return best;
}
