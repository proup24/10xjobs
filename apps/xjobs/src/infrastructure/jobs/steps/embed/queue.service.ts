import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { RedisConfig } from '../../../../config';
import { REDIS_SETTINGS } from '../../../redis/settings.module';

/** Queue the embed worker consumes. */
export const EMBED_QUEUE = 'embed';
/** Embed and score one normalized job: `{ jobId }`. */
export const EMBED_JOB = 'embed-job';
/** Embed new profile versions and re-enqueue jobs with no current embedding. */
export const EMBED_SWEEP_JOB = 'sweep';
/** Delete embeddings past the retention window. */
export const EMBED_RETENTION_JOB = 'retention';

/**
 * Hands new or changed jobs to the embed worker. The job row is the truth; this
 * message only nudges, and the embed sweep covers a lost one.
 */
@Injectable()
export class EmbedQueue implements OnApplicationShutdown {
  readonly queue: Queue;
  private readonly connection: Redis;
  private readonly logger = new Logger(EmbedQueue.name);

  constructor(@Inject(REDIS_SETTINGS) settings: RedisConfig) {
    this.connection = new Redis(settings.url, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: settings.commandTimeoutMs,
      commandTimeout: settings.commandTimeoutMs,
      retryStrategy: (attempt) => Math.min(attempt * 100, 2000),
    });
    this.connection.on('error', () =>
      this.logger.warn('Embed queue Redis connection unavailable'),
    );
    this.queue = new Queue(EMBED_QUEUE, {
      connection: this.connection,
      prefix: settings.prefix,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: true,
        removeOnFail: true,
      },
    });
    this.queue.on('error', () =>
      this.logger.warn('Embed queue operation failed'),
    );
  }

  /**
   * The BullMQ job id is the job id, so a job is never queued twice at once;
   * a finished one is removed, so the same id can be queued again.
   */
  async enqueue(jobId: string): Promise<void> {
    await this.queue.add(
      EMBED_JOB,
      { jobId },
      { jobId, removeOnComplete: true, removeOnFail: true },
    );
  }

  async onApplicationShutdown(): Promise<void> {
    try {
      await this.queue.close();
    } finally {
      this.connection.disconnect();
    }
  }
}
