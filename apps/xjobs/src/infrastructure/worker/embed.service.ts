import { Inject, Injectable, Logger } from '@nestjs/common';
import { LazyModuleLoader } from '@nestjs/core';
import type { Redis } from 'ioredis';
import {
  EMBED_CONFIG,
  EMBED_JOB,
  EMBED_QUEUE,
  EmbedQueue,
  processEmbedJob,
} from 'src/infrastructure/jobs/steps/embed';
import {
  EMBEDDER,
  type Embedder,
  EmbeddingsModule,
  EmbeddingsRepository,
  EmbedService,
} from 'src/modules/embeddings';
import { WorkerRuntimeService } from './runtime.service';
import { RUN_SCHEDULES, syncEmbedSchedulers } from './scheduler';

/** One job at a time: the model runs on the CPU, and a job is never embedded twice at once. */
const EMBED_CONCURRENCY = 1;

@Injectable()
export class EmbedWorkerService {
  private readonly logger = new Logger(EmbedWorkerService.name);

  constructor(
    private readonly runtime: WorkerRuntimeService,
    private readonly lazyModules: LazyModuleLoader,
    private readonly embedQueue: EmbedQueue,
    @Inject(RUN_SCHEDULES) private readonly runSchedules: boolean,
  ) {}

  /**
   * Loads the model once (the embeddings module is built here, not at boot, so
   * no other role loads it), then consumes the `embed` queue. A model that fails
   * to load throws before the queue or its schedulers are touched.
   */
  async start(connection: Redis): Promise<void> {
    const embeddings = await this.lazyModules.load(() => EmbeddingsModule);
    const service = embeddings.get(EmbedService);
    const repo = embeddings.get(EmbeddingsRepository);
    const { model } = embeddings.get<symbol, Embedder>(EMBEDDER);

    const queue = await this.runtime.createQueue(EMBED_QUEUE, connection);
    await syncEmbedSchedulers(queue, this.runSchedules);
    this.runtime.startWorker(
      EMBED_QUEUE,
      async (bullJob) => {
        const result = await processEmbedJob(bullJob, {
          service,
          repo,
          queue: this.embedQueue,
          model,
        });
        if (bullJob.name !== EMBED_JOB)
          this.logger.log(`Embed ${bullJob.name}: ${JSON.stringify(result)}`);
        return result;
      },
      EMBED_CONCURRENCY,
      connection,
    );
    this.logger.log(
      this.runSchedules
        ? `Embedding jobs with ${model}; sweeping every ${EMBED_CONFIG.sweepEveryMs / 1000}s`
        : `Embedding jobs with ${model}; schedules off`,
    );
  }
}
