// What a match decision reads, shared with the SQL that writes `match_requests`: the
// job_in_match_set and normalized_jobs_input_version functions repeat these values.

// A job unseen for longer than this is not matched.
export const MATCH_WINDOW_DAYS = 7;

// The normalized_jobs columns that facts are built from. The UPDATE OF list of the
// normalized_jobs_input_version trigger repeats them too (with places, expiresAt and
// factsInputVersion).
export const JOB_FACT_INPUT_COLUMNS = [
  'workplaceType',
  'countryCode',
  'regionCode',
  'city',
  'geoId',
  'location',
  'salaryMin',
  'salaryMax',
  'salaryCurrency',
  'salaryPeriod',
  'salaryProvidedByEmployer',
  'experienceLevel',
  'contractType',
  'descriptionText',
] as const;
