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
import type { EmailEnqueuer } from '../match/processor';

/** Queue the email worker consumes. */
export const EMAIL_QUEUE = 'email';
/** Send one email: `{ emailId }`. */
export const EMAIL_SEND_JOB = 'send';
/** Sync the kill switch, recover and settle rows, create catch-up rows and re-enqueue due ones. */
export const EMAIL_SWEEP_JOB = 'sweep';

/**
 * Hands emails to the email worker. The `email_sends` row is the truth (status, attempts,
 * due time); this message only nudges, and the sweeper covers a lost one.
 */
@Injectable()
export class EmailQueue implements OnApplicationShutdown, EmailEnqueuer {
  readonly queue: Queue;
  private readonly connection: Redis;
  private readonly logger = new Logger(EmailQueue.name);

  constructor(@Inject(REDIS_SETTINGS) settings: RedisConfig) {
    this.connection = new Redis(settings.url, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: settings.commandTimeoutMs,
      commandTimeout: settings.commandTimeoutMs,
      retryStrategy: (attempt) => Math.min(attempt * 100, 2000),
    });
    this.connection.on('error', () =>
      this.logger.warn('Email queue Redis connection unavailable'),
    );
    this.queue = new Queue(EMAIL_QUEUE, {
      connection: this.connection,
      prefix: settings.prefix,
      defaultJobOptions: {
        // The retries are the SQL's and live in the row: one BullMQ attempt.
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: true,
      },
    });
    this.queue.on('error', () =>
      this.logger.warn('Email queue operation failed'),
    );
  }

  /**
   * The BullMQ job id is the email id, so an email is never queued twice at once; a finished
   * one is removed, so the sweeper can queue it again when it is due again.
   */
  async enqueue(emailId: string): Promise<void> {
    await this.queue.add(
      EMAIL_SEND_JOB,
      { emailId },
      { jobId: emailId, removeOnComplete: true, removeOnFail: true },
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
