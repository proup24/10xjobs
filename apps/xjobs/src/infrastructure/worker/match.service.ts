import { Inject, Injectable, Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { RATES_MAX_AGE_DAYS } from 'src/modules/rates/config/rates.config';
import type { Redis } from 'ioredis';
import {
  MATCH_QUEUE,
  MATCH_SWEEP,
  MatchQueue,
  processMatchJob,
  runRequest,
} from 'src/infrastructure/jobs/steps/match';
import {
  MATCH_CHECK_QUEUE,
  processMatchCheckJob,
} from 'src/infrastructure/jobs/steps/match-check';
import {
  RATES_QUEUE,
  RATES_REFRESH_JOB,
  RATES_REFRESH_ON_START_JOB_ID,
  processRatesJob,
} from 'src/infrastructure/jobs/steps/rates';
import {
  RETENTION_QUEUE,
  processRetentionJob,
} from 'src/infrastructure/jobs/steps/retention';
import { WebhookQueue } from 'src/infrastructure/jobs/steps/webhook';
import { EmailQueue } from 'src/infrastructure/jobs/steps/email';
import {
  MATCH_REQUESTS,
  MatcherRepository,
  MatcherService,
  MatchRequestsRepository,
  ScheduledMatchCheck,
} from 'src/modules/matcher';
import { RatesService } from 'src/modules/rates';
import { RETENTION, RetentionService } from 'src/modules/retention';
import { ProfileSearchSync } from 'src/modules/users';
import { describeError } from 'src/utils';
import { MatchRequestsPoller } from './match-requests.poller';
import { WorkerRuntimeService } from './runtime.service';
import {
  MATCH_SWEEP_FALLBACK,
  RUN_SCHEDULES,
  syncMatchCheckSchedulers,
  syncMatchSweepScheduler,
  syncRatesRefreshScheduler,
  syncRetentionScheduler,
} from './scheduler';

const MATCH_CONCURRENCY = 4;

@Injectable()
export class MatchWorkerService {
  private readonly logger = new Logger(MatchWorkerService.name);
  /** Only an engine that reads `match_requests` claims, deletes or adds lines on its own. */
  private readonly readsRequests: boolean;
  /** Made here, so `stop` works however far the start came. */
  private readonly poller: MatchRequestsPoller;

  constructor(
    private readonly runtime: WorkerRuntimeService,
    private readonly service: MatcherService,
    private readonly repo: MatcherRepository,
    private readonly searches: ProfileSearchSync,
    private readonly matchQueue: MatchQueue,
    private readonly webhookQueue: WebhookQueue,
    private readonly emailQueue: EmailQueue,
    private readonly rates: RatesService,
    private readonly retention: RetentionService,
    private readonly requests: MatchRequestsRepository,
    private readonly check: ScheduledMatchCheck,
    @Inject(RUN_SCHEDULES) private readonly runSchedules: boolean,
    @Inject(MATCH_SWEEP_FALLBACK) private readonly sweepFallback: boolean,
  ) {
    this.readsRequests = runSchedules && !sweepFallback;
    this.poller = new MatchRequestsPoller({
      claim: () => this.requests.claim(),
      run: (line) =>
        runRequest(line, {
          requests: this.requests,
          service: this.service,
          searches: this.searches,
          webhooks: this.webhookQueue,
          emails: this.emailQueue,
        }),
    });
  }

  async start(connection: Redis): Promise<void> {
    if (this.runSchedules) await this.ensureRates();
    if (this.readsRequests) await this.requestNewRules();
    const queue = await this.runtime.createQueue(MATCH_QUEUE, connection);
    await syncMatchSweepScheduler(
      queue,
      this.runSchedules && this.sweepFallback,
    );
    this.runtime.startWorker(
      MATCH_QUEUE,
      async (bullJob) => {
        const result = await processMatchJob(bullJob, {
          service: this.service,
          repo: this.repo,
          searches: this.searches,
          queue: this.matchQueue,
          webhooks: this.webhookQueue,
          emails: this.emailQueue,
          requests: this.readsRequests ? this.requests : null,
        });
        if (bullJob.name === 'sweep')
          this.logger.log(`Match sweep: ${JSON.stringify(result)}`);
        return result;
      },
      MATCH_CONCURRENCY,
      connection,
    );
    await this.startChecks(connection);
    // The rates refresh rides in the match worker: matching converts salaries with these rates.
    const ratesQueue = await this.runtime.createQueue(RATES_QUEUE, connection);
    await syncRatesRefreshScheduler(ratesQueue, this.runSchedules);
    if (this.runSchedules) {
      // Refresh at every start so a fresh or stale table does not wait for 03:00 UTC.
      // The fixed id keeps restarts from stacking; the finished job is removed so the
      // next boot can add it again.
      await ratesQueue.add(
        RATES_REFRESH_JOB,
        {},
        {
          jobId: RATES_REFRESH_ON_START_JOB_ID,
          attempts: 1,
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    }
    this.runtime.startWorker(
      RATES_QUEUE,
      async (bullJob) => {
        const result = await processRatesJob(bullJob, {
          service: this.rates,
        });
        this.logger.log(`Rates refresh: ${JSON.stringify(result)}`);
        return result;
      },
      1,
      connection,
    );
    // The retention sweep rides here too; it stays unscheduled while RETENTION.enabled is false.
    const retentionQueue = await this.runtime.createQueue(
      RETENTION_QUEUE,
      connection,
    );
    await syncRetentionScheduler(
      retentionQueue,
      this.runSchedules && RETENTION.enabled,
    );
    this.runtime.startWorker(
      RETENTION_QUEUE,
      async (bullJob) => {
        const report = await processRetentionJob(bullJob, {
          service: this.retention,
        });
        this.logger.log(`Retention sweep: ${JSON.stringify(report)}`);
        return report;
      },
      1,
      connection,
    );
    this.logger.log(`Matching jobs; ${this.mode()}`);
  }

  /**
   * Starts claiming lines, when this engine reads them. Called once every worker is ready: a
   * start that fails ends the process, and each line claimed by then would lose an attempt.
   */
  startReading(): void {
    if (this.readsRequests) this.poller.start();
  }

  /** Claims no more lines, and resolves when the running ones end (at most a lease). */
  async stop(): Promise<void> {
    await this.poller.stop();
  }

  private mode(): string {
    if (!this.runSchedules) return 'schedules off';
    return this.sweepFallback
      ? `sweeping every ${MATCH_SWEEP.everyMs / 1000}s, match requests not read (MATCH_SWEEP_FALLBACK)`
      : `reading match requests every ${MATCH_REQUESTS.everyMs / 1000}s`;
  }

  /**
   * The checks have their own queue, so they never take a matching slot. Without its worker, a
   * check left in Redis stays there: running it would write lines and delete matches.
   */
  private async startChecks(connection: Redis): Promise<void> {
    const queue = await this.runtime.createQueue(MATCH_CHECK_QUEUE, connection);
    await syncMatchCheckSchedulers(queue, this.readsRequests);
    if (!this.readsRequests) return;
    this.runtime.startWorker(
      MATCH_CHECK_QUEUE,
      async (bullJob) => {
        const result = await processMatchCheckJob(bullJob, {
          check: this.check,
        }).catch((error: unknown) => {
          if (error instanceof UnrecoverableError) throw error;
          // The runtime logs the message, and this one may quote a posting.
          throw new Error(describeError(error));
        });
        this.logger.log(`Match check: ${JSON.stringify(result)}`);
        return result;
      },
      1,
      connection,
    );
  }

  /** Asks for every out-of-date job when this code has newer rules. A failure is never fatal. */
  private async requestNewRules(): Promise<void> {
    try {
      const result = await this.requests.requestNewRules();
      if (result !== 'current') this.logger.log(`Matching rules: ${result}`);
    } catch (error) {
      this.logger.error(
        `Requesting the new matching rules failed, the hourly check finds what they change: ${describeError(error)}`,
      );
    }
  }

  /**
   * On a fresh rates table, fetches the rates once before matching starts, so a deploy's
   * re-decide does not convert salaries without them. A failure is logged, never fatal.
   */
  private async ensureRates(): Promise<void> {
    try {
      if (await this.rates.hasRates()) return;
      const { updated } = await this.rates.refresh();
      this.logger.log(
        `No exchange rate newer than ${RATES_MAX_AGE_DAYS} days; refreshed ${updated} rates`,
      );
    } catch (error) {
      this.logger.warn(
        `Rates check before matching failed, matching starts anyway: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
