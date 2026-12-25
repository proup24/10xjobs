import { isDeepStrictEqual } from 'node:util';
import type { MatcherService } from '../services/matcher.service';
import {
  compareJob,
  compareWithoutNewCities,
  factsMoved,
  type Difference,
  type StoredJob,
} from './compare';
import type {
  FailedLine,
  MatchCheckRepository,
  StaleMiss,
  WaitingLine,
} from './match-check.repository';

export interface CheckReport {
  stale: StaleMiss[];
  /** Published profiles whose searches are behind, with no line. */
  searchesBehind: string[];
  failed: FailedLine[];
  /** Fresh lines that were ready for a while and that no worker took. */
  waiting: WaitingLine[];
  /** How many jobs `run` was asked to compute again; 0: none. */
  asked: number;
  /** How many it found to compute: fewer when most jobs are out of date or few are matched. */
  sampled: number;
  /** Sampled jobs computed again and compared. */
  recomputed: number;
  /** Sampled jobs left out because they changed, or went out of date, during the run. */
  dropped: number;
  /** Sampled jobs that could not be computed; each is also a difference. */
  notComputed: number;
  differences: Difference[];
}

/** Jobs were to be compared and none was, so the comparison says nothing. */
export const comparedNothing = (report: CheckReport): boolean =>
  report.asked > 0 && report.recomputed === 0;

/** Differences that only the exchange rates or new cities explain do not count. */
export function isClean(report: CheckReport): boolean {
  return (
    !comparedNothing(report) &&
    report.stale.length === 0 &&
    report.searchesBehind.length === 0 &&
    report.failed.length === 0 &&
    report.waiting.length === 0 &&
    report.differences.every((d) => d.kind === 'rates' || d.kind === 'new_city')
  );
}

type Matcher = Pick<MatcherService, 'preview'>;

/** A job that changes during this many comparisons in a row is left out. */
const MAX_COMPARISONS = 4;

/** Looks for stored decisions that are out of date or wrong; writes nothing. */
export class MatchCheckService {
  constructor(
    private readonly repo: MatchCheckRepository,
    /**
     * A matcher that has read no vocabulary yet: each one keeps what it reads. With
     * `citiesSeenBy` it does not know the cities first seen after it.
     */
    private readonly newMatcher: (opts?: { citiesSeenBy: Date }) => Matcher,
  ) {}

  /** `recompute`: how many random jobs to compute again and compare; 0 for none. */
  async run(opts: { recompute: number }): Promise<CheckReport> {
    const report: CheckReport = {
      stale: await this.repo.listStale(),
      searchesBehind: await this.repo.listSearchesBehind(),
      failed: await this.repo.listFailed(),
      waiting: await this.repo.listWaiting(),
      asked: opts.recompute,
      sampled: 0,
      recomputed: 0,
      dropped: 0,
      notComputed: 0,
      differences: [],
    };
    if (opts.recompute === 0) return report;
    let matcher = this.newMatcher();
    const jobIds = await this.repo.sample(opts.recompute);
    report.sampled = jobIds.length;
    for (const jobId of jobIds) {
      const result = await this.compare(jobId, matcher);
      matcher = result.matcher;
      if (result.computed) report.recomputed += 1;
      // One that cannot be computed is a difference, not dropped.
      else if (result.differences.length > 0) report.notComputed += 1;
      else report.dropped += 1;
      report.differences.push(...result.differences);
    }
    return report;
  }

  /**
   * The engine keeps working meanwhile, and each read sees what it has saved by
   * then. So a difference is reported only when a matcher with a fresh vocabulary
   * finds it too, and the stored job is still current and the same after it.
   */
  private async compare(
    jobId: string,
    matcher: Matcher,
  ): Promise<{
    computed: boolean;
    differences: Difference[];
    matcher: Matcher;
  }> {
    let stored = await this.repo.loadCurrent(jobId);
    for (let n = 1; stored && n <= MAX_COMPARISONS; n++) {
      if (n > 1) matcher = this.newMatcher();
      const fresh = await matcher.preview(jobId);
      let differences = compareJob(jobId, stored, fresh);
      if (differences.length === 0)
        return { computed: true, differences, matcher };
      // Before the stored job is read again, so a change during this counts as one too.
      if (n > 1 && factsMoved(differences))
        differences =
          (await this.withoutNewCities(jobId, stored)) ?? differences;
      const after = await this.repo.loadCurrent(jobId);
      if (n > 1 && isDeepStrictEqual(after, stored))
        return { computed: fresh !== null, differences, matcher };
      stored = after;
    }
    return { computed: false, differences: [], matcher };
  }

  /** What still differs when only new cities explain the job's other facts; null when not. */
  private async withoutNewCities(
    jobId: string,
    stored: StoredJob,
  ): Promise<Difference[] | null> {
    // Used once: its short city list is not for any other job.
    const matcher = this.newMatcher({ citiesSeenBy: stored.factsSavedAt });
    return compareWithoutNewCities(jobId, stored, await matcher.preview(jobId));
  }
}
