import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import {
  EMAIL_QUEUE,
  EMAIL_SWEEP_JOB,
  EmailQueue,
  processEmailJob,
} from 'src/infrastructure/jobs/steps/email';
import {
  EMAIL_CONFIG,
  EmailGateService,
  EmailSendService,
  EmailSendsRepository,
} from 'src/modules/email';
import { WorkerRuntimeService } from './runtime.service';
import { RUN_SCHEDULES, syncEmailSweepScheduler } from './scheduler';

/** The SQL's per-user lock serializes one user's sends; two users go at once. */
const EMAIL_CONCURRENCY = 2;

@Injectable()
export class EmailWorkerService {
  private readonly logger = new Logger(EmailWorkerService.name);

  constructor(
    private readonly runtime: WorkerRuntimeService,
    private readonly service: EmailSendService,
    private readonly gate: EmailGateService,
    private readonly repo: EmailSendsRepository,
    private readonly emailQueue: EmailQueue,
    @Inject(RUN_SCHEDULES) private readonly runSchedules: boolean,
  ) {}

  async start(connection: Redis): Promise<void> {
    const queue = await this.runtime.createQueue(EMAIL_QUEUE, connection);
    await syncEmailSweepScheduler(queue, this.runSchedules);
    this.runtime.startWorker(
      EMAIL_QUEUE,
      async (bullJob) => {
        const result = await processEmailJob(bullJob, {
          service: this.service,
          gate: this.gate,
          repo: this.repo,
          queue: this.emailQueue,
        });
        // Ids, user ids and results only: never an address, subject, body or token.
        if (bullJob.name === EMAIL_SWEEP_JOB)
          this.logger.log(`Email sweep: ${JSON.stringify(result)}`);
        else this.logger.log(`Email: ${JSON.stringify(result)}`);
        return result;
      },
      EMAIL_CONCURRENCY,
      connection,
    );
    this.logger.log(
      this.runSchedules
        ? `Sending emails; sweeping every ${EMAIL_CONFIG.sweep.everyMs / 1000}s`
        : 'Sending emails; schedules off',
    );
  }
}
