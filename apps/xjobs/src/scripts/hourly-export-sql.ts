/**
 * The queries and shaping for `db:hourly-export`, kept apart so a spec can
 * import them. Every query is a SELECT.
 */
export type HourlyExportArgs = { from: string; to: string; out: string };

export const HOURLY_EXPORT_USAGE =
  'usage: db:hourly-export -- [--from 2026-11-16] [--to 2026-12-05] [--out tmp/hourly-export]';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function parseHourlyExportArgs(
  rawArgv: readonly string[],
): HourlyExportArgs {
  const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;
  const args: HourlyExportArgs = {
    from: '2026-11-16',
    to: '2026-12-05',
    out: 'tmp/hourly-export',
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[++i];
    if (flag === '--from' || flag === '--to') {
      if (
        value === undefined ||
        !DAY.test(value) ||
        Number.isNaN(Date.parse(value))
      )
        throw new Error(`${flag} needs a date like 2026-11-16`);
      args[flag === '--from' ? 'from' : 'to'] = value;
    } else if (flag === '--out') {
      if (value === undefined || value === '' || value.startsWith('--'))
        throw new Error('--out needs a path');
      args.out = value;
    } else throw new Error(`unknown argument: ${flag}`);
  }
  return args;
}

export type JobRow = {
  rawItemId: string;
  sourceKey: string;
  rawFirstSeenAt: Date;
  jobId: string | null;
  jobFirstSeenAt: Date | null;
  normalizedPostedAt: Date | null;
  // The latest raw payload's `postedDate`, the field the harvestapi mapper
  // reads for postedAt (harvest-job.mapper.ts); null when absent.
  payloadPostedDate: string | null;
};

export type ExportRows = {
  runs: unknown[];
  batches: unknown[];
  sightings: unknown[];
  jobs: JobRow[];
  matches: { jobId: string; outcome: string }[];
};

export type ExportedJob = {
  rawItemId: string;
  sourceKey: string;
  rawFirstSeenAt: Date;
  jobId: string | null;
  jobFirstSeenAt: Date | null;
  postedAt: Date | string | null;
  bestOutcome: 'qualified' | 'review' | null;
};

export function toExport(rows: ExportRows) {
  const outcomes = new Map<string, Set<string>>();
  for (const m of rows.matches) {
    const set = outcomes.get(m.jobId) ?? new Set<string>();
    set.add(m.outcome);
    outcomes.set(m.jobId, set);
  }
  const jobs: ExportedJob[] = rows.jobs.map((j) => {
    const found = j.jobId ? outcomes.get(j.jobId) : undefined;
    return {
      rawItemId: j.rawItemId,
      sourceKey: j.sourceKey,
      rawFirstSeenAt: j.rawFirstSeenAt,
      jobId: j.jobId,
      jobFirstSeenAt: j.jobFirstSeenAt,
      postedAt: j.normalizedPostedAt ?? j.payloadPostedDate,
      bestOutcome: found?.has('qualified')
        ? 'qualified'
        : found?.has('review')
          ? 'review'
          : null,
    };
  });
  return {
    runs: rows.runs,
    batches: rows.batches,
    sightings: rows.sightings,
    jobs,
  };
}
