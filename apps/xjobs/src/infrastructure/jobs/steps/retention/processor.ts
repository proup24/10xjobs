import { UnrecoverableError } from 'bullmq';
import {
  RETENTION,
  type RetentionReport,
  type RetentionService,
} from 'src/modules/retention';
import { RETENTION_SWEEP_JOB } from './queue.service';

export interface RetentionJobDeps {
  service: Pick<RetentionService, 'run'>;
}

/** Runs one job of the `retention` queue: the daily sweep. */
export async function processRetentionJob(
  job: { name: string; data: unknown },
  deps: RetentionJobDeps,
): Promise<RetentionReport> {
  if (job.name === RETENTION_SWEEP_JOB)
    return deps.service.run({
      now: new Date(),
      dryRun: false,
      budgetMs: RETENTION.budgetMs,
      fileCatchUpDays: RETENTION.fileCatchUpDays,
    });
  throw new UnrecoverableError(`Unsupported job: ${job.name}`);
}
