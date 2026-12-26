import { Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { z } from 'zod';
import type {
  MatcherRepository,
  MatcherService,
  MatchRequestsRepository,
} from 'src/modules/matcher';
import type { ProfileSearchSync } from 'src/modules/users';
import { describeError } from 'src/utils';
import { MATCH_SWEEP } from './config';
import { handOn, type EmailEnqueuer, type WebhookEnqueuer } from './hand-on';
import { MATCH_JOB, MATCH_SWEEP_JOB, type MatchQueue } from './queue.service';

const jobPayload = z.object({
  jobId: z.string().min(1),
  force: z.boolean().optional(),
});

const logger = new Logger('MatchProcessor');

export interface MatchJobDeps {
  service: Pick<MatcherService, 'matchJob'>;
  repo: Pick<MatcherRepository, 'listStaleJobs' | 'deleteInactive'>;
  searches: Pick<ProfileSearchSync, 'applyPending'>;
  queue: Pick<MatchQueue, 'enqueue'>;
  webhooks: WebhookEnqueuer;
  emails: EmailEnqueuer;
  /** Null on an engine that does not read `match_requests`: it leaves the lines alone. */
  requests: Pick<MatchRequestsRepository, 'peek' | 'deleteIfUnchanged'> | null;
}

/** Runs one job of the `match` queue: a job to match, or a sweep. */
export async function processMatchJob(
  job: { name: string; data: unknown },
  deps: MatchJobDeps,
): Promise<unknown> {
  if (job.name === MATCH_JOB) {
    const payload = jobPayload.safeParse(job.data);
    if (!payload.success)
      throw new UnrecoverableError('Invalid match-job payload');
    const { jobId, force } = payload.data;
    // Read before the match: a change made after this raises the line's `seq`, and it stays.
    const line = await deps.requests?.peek(jobId);
    const outcome = await deps.service.matchJob(jobId, {
      force: force || line?.force,
    });
    await handOn(outcome, deps);
    // An unreadable job keeps its line, which then fails and is seen.
    if (line && outcome.status !== 'unreadable')
      await deps.requests?.deleteIfUnchanged(line.id, line.seq);
    return outcome;
  }
  if (job.name === MATCH_SWEEP_JOB) {
    // Search sync is best effort: a failure must not stop the match sweep.
    let searches:
      | Awaited<ReturnType<ProfileSearchSync['applyPending']>>
      | { error: string };
    try {
      searches = await deps.searches.applyPending();
    } catch (error) {
      const described = describeError(error);
      logger.error(`Search sync failed: ${described}`);
      searches = { error: described };
    }
    const deleted = await deps.repo.deleteInactive();
    const stale = await deps.repo.listStaleJobs(MATCH_SWEEP.limit);
    for (const jobId of stale) await deps.queue.enqueue(jobId);
    return { searches, deleted, enqueued: stale.length };
  }
  throw new UnrecoverableError(`Unsupported job: ${job.name}`);
}
