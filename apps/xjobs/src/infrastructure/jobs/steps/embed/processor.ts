import { UnrecoverableError } from 'bullmq';
import { z } from 'zod';
import type {
  EmbeddingsRepository,
  EmbedService,
  ModelName,
} from 'src/modules/embeddings';
import { EMBED_CONFIG } from './config';
import {
  EMBED_JOB,
  EMBED_RETENTION_JOB,
  EMBED_SWEEP_JOB,
  type EmbedQueue,
} from './queue.service';

const jobPayload = z.object({ jobId: z.string().min(1) });

export interface EmbedJobDeps {
  service: Pick<
    EmbedService,
    'embedJob' | 'refreshProfiles' | 'sweepRetention'
  >;
  repo: Pick<EmbeddingsRepository, 'listStale'>;
  queue: Pick<EmbedQueue, 'enqueue'>;
  /** The model this process embeds with. */
  model: ModelName;
}

/** Runs one job of the `embed` queue: a job to embed, the sweep, or retention. */
export async function processEmbedJob(
  job: { name: string; data: unknown },
  deps: EmbedJobDeps,
): Promise<unknown> {
  if (job.name === EMBED_JOB) {
    const payload = jobPayload.safeParse(job.data);
    if (!payload.success)
      throw new UnrecoverableError('Invalid embed-job payload');
    return deps.service.embedJob(payload.data.jobId);
  }
  if (job.name === EMBED_SWEEP_JOB) {
    // Profiles first, so the stale jobs are scored against every current profile.
    const profiles = await deps.service.refreshProfiles();
    const stale = await deps.repo.listStale(
      deps.model,
      EMBED_CONFIG.sweepLimit,
    );
    for (const jobId of stale) await deps.queue.enqueue(jobId);
    return { profiles, enqueued: stale.length };
  }
  if (job.name === EMBED_RETENTION_JOB)
    return deps.service.sweepRetention(new Date());
  throw new UnrecoverableError(`Unsupported job: ${job.name}`);
}
