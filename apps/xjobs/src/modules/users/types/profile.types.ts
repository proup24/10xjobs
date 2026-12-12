import type { SkillDomain } from 'src/common/enums';
import type { ProfileRow, ProfileSkillRow } from 'src/database';
import type {
  QuerySearchAttachResult,
  SearchSwitchKey,
} from 'src/modules/queries';
import type { CodePlace } from '../rules/work-places';
import type {
  PlacesByArrangement,
  Salary,
  SpokenLanguage,
} from './place.types';

/**
 * A profile as the engine writes it. Codes are plain strings: the database's
 * code-check triggers decide which ones are approved.
 */
export type ProfileInput = {
  /** A role_kinds code. */
  position: string;
  /** Always empty remote: the profile's remote places come from where the user can work and `remoteAlsoOk`. */
  locations: PlacesByArrangement;
  /** Regions and countries remote jobs are also searched in. */
  remoteAlsoOk?: CodePlace[];
  languages: SpokenLanguage[];
  yearsOfExperience: number;
  timezoneCurrent: number;
  timezoneMin: number;
  timezoneMax: number;
  /** engagements codes. */
  engagements: string[];
  /** seniorities codes. */
  seniorities: string[];
  /** contract_types codes. */
  contractTypes: string[];
  /** Written to `salaryMin`, `salaryCurrency` and `salaryPeriod`; null for no salary rule. */
  salary: Salary | null;
  acceptsAnyCurrency: boolean;
  /** ISO 4217 codes; empty exactly when any currency is accepted. */
  acceptedCurrencies: string[];
  noticePeriodDays: number;
};

export type SkillInput = {
  /** A tech_tags code. */
  technology: string;
  domain: SkillDomain;
  mastery: number;
  importance: number;
};

/** What of the user a profile's searches read: where they live and where they can work. */
export type ProfileUser = {
  residenceCountry: string | null;
  authorizations: { kind: string; place: string }[];
};

export type ProfileWithSkills = ProfileRow & {
  techStack: ProfileSkillRow[];
  user: ProfileUser;
};

/** Columns the API does not show as stored: it types the jsonb ones, and groups the salary and resume ones. */
export type HiddenProfileColumns =
  | 'resumeKey'
  | 'resumeFilename'
  | 'resumeSizeBytes'
  | 'resumeSha256'
  | 'resumeUploadedAt'
  | 'locations'
  | 'remoteAlsoOk'
  | 'languages'
  | 'contractTypes'
  | 'salaryMin'
  | 'salaryCurrency'
  | 'salaryPeriod'
  | 'postSearch'
  | 'indeedSearch'
  | 'boardSearch'
  | 'boardSearchOnAt'
  | 'postSearchOnAt'
  | 'indeedSearchOnAt'
  | 'matchVersion'
  | 'searchesVersion'
  | 'prefilterCheckedVersion';

export type ProfileView = Omit<ProfileRow, HiddenProfileColumns> & {
  locations: PlacesByArrangement;
  /** Regions and countries remote jobs are also searched in, besides where the user can work. */
  remoteAlsoOk: CodePlace[];
  languages: SpokenLanguage[];
  contractTypes: string[];
  salary: Salary | null;
  techStack: Pick<
    ProfileSkillRow,
    'technology' | 'domain' | 'mastery' | 'importance'
  >[];
  resume: {
    filename: string;
    sizeBytes: number;
    sha256: string;
    uploadedAt: Date;
  } | null;
};

export type PublishedProfileView = ProfileView & {
  querySearches: QuerySearchAttachResult;
};

/** One available search switch of a profile, as the web app reads it. */
export type SearchSwitchView = {
  key: SearchSwitchKey;
  enabled: boolean;
  /** How many searches the switch would add for this profile. */
  searches: number;
  /** When paused for the day's posts budget, the instant post searches resume. */
  pausedUntil: string | null;
};
