import { UnrecoverableError } from 'bullmq';
import type {
  CheckCounts,
  MatchCheckKind,
  ScheduledMatchCheck,
} from 'src/modules/matcher';
import { RECOMPUTE_CHECK_JOB, STALE_CHECK_JOB } from './queue.service';

export interface MatchCheckJobDeps {
  check: Pick<ScheduledMatchCheck, 'run'>;
}

/** Runs one job of the `match-check` queue: the hourly or the daily check. */
export async function processMatchCheckJob(
  job: { name: string; data: unknown },
  deps: MatchCheckJobDeps,
): Promise<{ kind: MatchCheckKind; clean: boolean; counts: CheckCounts }> {
  if (job.name !== STALE_CHECK_JOB && job.name !== RECOMPUTE_CHECK_JOB)
    throw new UnrecoverableError(`Unsupported job: ${job.name}`);
  return { kind: job.name, ...(await deps.check.run(job.name)) };
}
