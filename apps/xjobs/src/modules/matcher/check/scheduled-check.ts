import { Logger } from '@nestjs/common';
import type { DatabaseService } from 'src/database';
import { describeError } from 'src/utils';
import type { JobToRequest } from '../requests/match-requests.repository';
import type {
  CheckCounts,
  CheckExample,
  CheckRepairs,
  CheckRunsRepository,
  FoundCounts,
  MatchCheckKind,
} from './check-runs.repository';
import { MATCH_CHECKS } from './check.config';
import type { Difference } from './compare';
import { isClean, type CheckReport } from './match-check.service';
import { checkMatches } from './run-check';

/** Runs the read-only match check, then acts on what it found and stores the run. */
export class ScheduledMatchCheck {
  private readonly logger = new Logger(ScheduledMatchCheck.name);

  constructor(
    private readonly database: Pick<DatabaseService, 'db'>,
    private readonly runs: CheckRunsRepository,
    private readonly check: typeof checkMatches = checkMatches,
  ) {}

  /** The run is stored first, so one that crashes stays there without an end. */
  async run(
    kind: MatchCheckKind,
  ): Promise<{ clean: boolean; counts: CheckCounts }> {
    const id = await this.runs.start(kind);
    try {
      const report = await this.check(this.database.db, {
        recompute: kind === 'recompute' ? MATCH_CHECKS.recomputeJobs : 0,
      });
      const clean = isClean(report);
      const counts = await this.runs.finish(id, {
        clean,
        counts: countsOf(report),
        examples: examplesOf(report).slice(0, MATCH_CHECKS.examples),
        repairs: repairsOf(report),
      });
      return { clean, counts };
    } catch (error) {
      await this.runs.fail(id, describeError(error)).catch((e: unknown) => {
        // The first error says more, so that one is thrown.
        this.logger.error(
          `Match check ${id}: its error was not stored (${describeError(e)})`,
        );
      });
      throw error;
    }
  }
}

const isWrong = (d: Difference) => d.kind === 'facts' || d.kind === 'decision';

function countsOf(report: CheckReport): FoundCounts {
  const { differences } = report;
  return {
    stale: report.stale.length,
    searchesBehind: report.searchesBehind.length,
    failed: report.failed.length,
    waiting: report.waiting.length,
    asked: report.asked,
    sampled: report.sampled,
    recomputed: report.recomputed,
    dropped: report.dropped,
    notComputed: report.notComputed,
    differences: differences.filter(isWrong).length,
    rates: differences.filter((d) => d.kind === 'rates').length,
    newCity: differences.filter((d) => d.kind === 'new_city').length,
  };
}

/** Worst first. Exchange-rate differences are only counted. */
function examplesOf(report: CheckReport): CheckExample[] {
  const { stale, differences, searchesBehind, failed, waiting } = report;
  return [
    ...stale.map(({ jobId, test }) => ({
      found: 'stale' as const,
      jobId,
      test,
    })),
    ...differences
      .filter(isWrong)
      .map(({ jobId, profileId, kind, fields }) => ({
        found: 'difference' as const,
        jobId,
        ...(profileId === null ? {} : { profileId }),
        kind,
        fields,
      })),
    ...searchesBehind.map((profileId) => ({
      found: 'searches_behind' as const,
      profileId,
    })),
    // Without "lastError", which may quote a posting.
    ...failed.map(({ kind, target }) => ({
      found: 'failed' as const,
      kind,
      target,
    })),
    ...waiting.map(({ kind, target }) => ({
      found: 'waiting' as const,
      kind,
      target,
    })),
    ...differences
      .filter((d) => d.kind === 'new_city')
      .map(({ jobId, fields }) => ({
        found: 'new_city' as const,
        jobId,
        fields,
      })),
  ];
}

/** Nothing for exchange rates, nor for failed and waiting lines. */
function repairsOf(report: CheckReport): CheckRepairs {
  const jobs = new Map<string, JobToRequest>();
  for (const { jobId, test } of report.stale)
    if (test !== 'leftover_matches')
      jobs.set(jobId, { jobId, reason: 'check_stale', force: false });
  // The job does not look out of date, so only force decides it again.
  for (const { jobId, kind } of report.differences)
    if (kind !== 'rates')
      jobs.set(jobId, { jobId, reason: 'check_difference', force: true });
  return {
    jobs: [...jobs.values()],
    searches: report.searchesBehind,
    leftover: report.stale
      .filter((s) => s.test === 'leftover_matches')
      .map((s) => s.jobId),
  };
}
