import type { Database } from '@xjobs/database/types';
import { z } from 'zod';
import {
  ARRANGEMENTS,
  LANGUAGE_LEVELS,
  placeKey,
  placeSchema,
  remoteAlsoOkPlaceSchema,
  type JobAnswers,
  type Place,
  type PlaceRow,
  type TechAnswer,
  type TermsAnswers,
} from './answers';
import {
  nearestNotice,
  snapOffset,
  snapOffsetDown,
  snapOffsetUp,
} from './options';

/** Setup answers ↔ `profiles` and `profile_skills` rows. */

type Tables = Database['public']['Tables'];
export type ProfileRow = Tables['profiles']['Row'];
export type SkillRow = Tables['profile_skills']['Row'];

/** `remote` is always empty now: remote jobs follow where the user can work, plus `remoteAlsoOk`. */
export type Locations = Record<(typeof ARRANGEMENTS)[number], Place[]> & {
  remote: never[];
};

/** Exactly the `p_profile` keys `create_profile_from_setup` reads. */
export type ProfileWrite = Omit<
  Pick<
    ProfileRow,
    | 'position'
    | 'yearsOfExperience'
    | 'timezoneCurrent'
    | 'timezoneMin'
    | 'timezoneMax'
    | 'engagements'
    | 'seniorities'
    | 'noticePeriodDays'
    | 'contractTypes'
    | 'locations'
    | 'languages'
    | 'acceptsOtherPostingLanguages'
    | 'salaryMin'
    | 'salaryMax'
    | 'salaryCurrency'
    | 'salaryPeriod'
    | 'acceptsAnyCurrency'
    | 'acceptedCurrencies'
  >,
  'locations' | 'languages' | 'remoteAlsoOk'
> & {
  locations: Locations;
  languages: JobAnswers['languages'];
  remoteAlsoOk: Place[];
};

export type SkillWrite = Pick<SkillRow, 'technology' | 'isMain'>;

/** The profile columns step 3 owns. */
export function jobColumns(
  job: JobAnswers,
): Pick<
  ProfileWrite,
  | 'position'
  | 'yearsOfExperience'
  | 'seniorities'
  | 'languages'
  | 'acceptsOtherPostingLanguages'
> {
  return {
    position: job.position,
    yearsOfExperience: job.yearsOfExperience,
    seniorities: job.seniorities,
    languages: job.languages.map(({ lang, level }) => ({ lang, level })),
    acceptsOtherPostingLanguages: job.acceptsOtherPostingLanguages,
  };
}

/** Step 3's techs as skill rows. */
export function jobSkills(job: JobAnswers): SkillWrite[] {
  return job.techs.map((tech) => ({
    technology: tech.code,
    isMain: tech.main,
  }));
}

/** A fresh place object, so no stray key reaches the database. */
function placeJson(place: Place): Place {
  switch (place.kind) {
    case 'city':
      return { kind: 'city', id: place.id };
    default:
      return { kind: place.kind, code: place.code };
  }
}

/** The profile columns step 4 owns. Without a salary its three keys are null. */
export function termsColumns(
  terms: TermsAnswers,
): Omit<ProfileWrite, keyof ReturnType<typeof jobColumns>> {
  const locations: Locations = { remote: [], hybrid: [], onsite: [] };
  for (const row of terms.places) {
    for (const a of ARRANGEMENTS) {
      if (row[a]) locations[a].push(placeJson(row.place));
    }
  }
  return {
    timezoneCurrent: terms.timezoneCurrent,
    timezoneMin: terms.timezoneMin,
    timezoneMax: terms.timezoneMax,
    engagements: terms.engagements,
    noticePeriodDays: terms.noticePeriodDays,
    contractTypes: terms.contractTypes,
    locations,
    remoteAlsoOk: terms.remoteAlsoOk.map(placeJson),
    salaryMin: terms.salary?.min ?? null,
    salaryMax: terms.salary?.max ?? null,
    salaryCurrency: terms.salary?.currency ?? null,
    salaryPeriod: terms.salary?.period ?? null,
    acceptsAnyCurrency: terms.acceptsAnyCurrency,
    acceptedCurrencies: terms.acceptedCurrencies,
  };
}

/** The `create_profile_from_setup` arguments for validated answers. */
export function toProfileWrite(
  job: JobAnswers,
  terms: TermsAnswers,
): { profile: ProfileWrite; skills: SkillWrite[] } {
  return {
    profile: { ...jobColumns(job), ...termsColumns(terms) },
    skills: jobSkills(job),
  };
}

// Reading back. A profile may come from outside setup (engine, seeds), so this
// tolerates values setup never writes and drops what the forms can't show.

const UNSTATED = 'unstated';
const withoutUnstated = (codes: string[]) =>
  codes.filter((c) => c !== UNSTATED);

const languageEntry = z.object({
  lang: z.string().min(1),
  level: z.enum(LANGUAGE_LEVELS),
});

function readLanguages(json: ProfileRow['languages']): JobAnswers['languages'] {
  if (!Array.isArray(json)) return [];
  const out: JobAnswers['languages'] = [];
  for (const entry of json) {
    const r = languageEntry.safeParse(entry);
    if (r.success && !out.some((l) => l.lang === r.data.lang)) {
      out.push(r.data);
    }
  }
  return out;
}

/** One tech row per technology, main when any of its rows is. */
function readTechs(skills: SkillRow[]): TechAnswer[] {
  const main = new Map<string, boolean>();
  for (const s of skills) {
    main.set(s.technology, (main.get(s.technology) ?? false) || s.isMain);
  }
  return [...main].map(([code, isMain]) => ({ code, main: isMain }));
}

/** Place rows by identity, in first-seen order. A stored `remote` list is ignored. */
export function readPlaces(json: ProfileRow['locations']): PlaceRow[] {
  const rows = new Map<string, PlaceRow>();
  const lists =
    json && typeof json === 'object' && !Array.isArray(json) ? json : {};
  for (const a of ARRANGEMENTS) {
    const list = lists[a];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const r = placeSchema.safeParse(entry);
      if (!r.success) continue;
      const place =
        r.data.kind === 'city'
          ? { kind: 'city' as const, id: r.data.id.toLowerCase() }
          : placeJson(r.data);
      const key = placeKey(place);
      const row = rows.get(key) ?? {
        place,
        hybrid: false,
        onsite: false,
      };
      row[a] = true;
      rows.set(key, row);
    }
  }
  return [...rows.values()];
}

/** The OK-too places the form can show: regions and countries, each once. */
export function readRemoteAlsoOk(
  json: ProfileRow['remoteAlsoOk'],
): TermsAnswers['remoteAlsoOk'] {
  if (!Array.isArray(json)) return [];
  const out = new Map<string, TermsAnswers['remoteAlsoOk'][number]>();
  for (const entry of json) {
    const r = remoteAlsoOkPlaceSchema.safeParse(entry);
    if (!r.success) continue;
    out.set(placeKey(r.data), { kind: r.data.kind, code: r.data.code });
  }
  return [...out.values()];
}

const SALARY_PERIODS = ['hour', 'day', 'month', 'year'] as const;
type SalaryPeriod = (typeof SALARY_PERIODS)[number];
const isSalaryPeriod = (p: string | null): p is SalaryPeriod =>
  (SALARY_PERIODS as readonly (string | null)[]).includes(p);

/** The answers for steps 3 and 4 from a stored profile and its skills. */
export function fromProfile(
  row: ProfileRow,
  skills: SkillRow[],
): { job: JobAnswers; terms: TermsAnswers } {
  const { salaryMin, salaryMax, salaryCurrency, salaryPeriod } = row;
  return {
    job: {
      position: row.position,
      yearsOfExperience: row.yearsOfExperience,
      seniorities: withoutUnstated(row.seniorities),
      techs: readTechs(skills),
      languages: readLanguages(row.languages),
      acceptsOtherPostingLanguages: row.acceptsOtherPostingLanguages,
    },
    terms: {
      places: readPlaces(row.locations),
      remoteAlsoOk: readRemoteAlsoOk(row.remoteAlsoOk),
      // Snapped into the offered list: the range outward, so it never narrows.
      timezoneCurrent: snapOffset(row.timezoneCurrent),
      timezoneMin: snapOffsetDown(row.timezoneMin),
      timezoneMax: snapOffsetUp(row.timezoneMax),
      contractTypes: withoutUnstated(row.contractTypes),
      engagements: withoutUnstated(row.engagements),
      noticePeriodDays: nearestNotice(row.noticePeriodDays),
      salary:
        (salaryMin !== null || salaryMax !== null) &&
        salaryCurrency !== null &&
        isSalaryPeriod(salaryPeriod)
          ? {
              min: salaryMin,
              max: salaryMax,
              currency: salaryCurrency,
              period: salaryPeriod,
            }
          : null,
      acceptsAnyCurrency: row.acceptsAnyCurrency,
      acceptedCurrencies: row.acceptedCurrencies,
    },
  };
}
