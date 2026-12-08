import { Test } from '@nestjs/testing';

// The worker module validates the environment when it is imported.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgresql://u:p@127.0.0.1:1/db';
  process.env.SUPABASE_URL ??= 'http://127.0.0.1:1';
  process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'service-key';
  process.env.WORKER_ROLE = 'embed';
  process.env.EMBED_MODEL = 'e5-small-v2';
  process.env.EMBED_MODEL_CACHE_DIR = '/models';
  process.env.XJOBS_RUN_SCHEDULES = '1';
  delete process.env.WORKER_CHANNEL;
});

const created = vi.hoisted(() => ({
  workers: [] as Array<{ name: string; concurrency?: number }>,
  schedulers: [] as string[],
  processors: new Map<string, (job: unknown) => Promise<unknown>>(),
}));

vi.mock('bullmq', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bullmq')>();
  const done = vi.fn(async () => undefined);
  class Queue {
    on = vi.fn();
    waitUntilReady = done;
    add = done;
    close = done;
    constructor(readonly name: string) {}
    async upsertJobScheduler(id: string) {
      created.schedulers.push(`${this.name}:${id}`);
    }
  }
  class Worker {
    on = vi.fn();
    waitUntilReady = done;
    close = done;
    constructor(
      readonly name: string,
      processor: (job: unknown) => Promise<unknown>,
      opts: { concurrency?: number },
    ) {
      created.workers.push({ name, concurrency: opts?.concurrency });
      created.processors.set(name, processor);
    }
  }
  return { ...actual, Queue, Worker };
});

// The real model is never loaded: `load` hands back the fake embedder.
const load = vi.hoisted(() => vi.fn());
vi.mock('src/modules/embeddings/models/transformers.embedder', () => ({
  TransformersEmbedder: { load },
}));

import { EmbedService } from 'src/modules/embeddings';
import { FakeEmbedder } from 'src/modules/embeddings/testing/fake.embedder';
import { StorageService } from 'src/modules/storage';
import { MemoryStorageService } from 'src/modules/storage/testing';
import { WorkerModule } from '../worker.module';
import { WorkerService } from '../worker.service';

afterAll(() => {
  delete process.env.WORKER_ROLE;
  delete process.env.EMBED_MODEL;
  delete process.env.EMBED_MODEL_CACHE_DIR;
});

it('loads the configured model once and runs only the embed queue, one job at a time', async () => {
  load.mockImplementation(
    async (model: 'e5-small-v2') => new FakeEmbedder(model),
  );
  const embedJob = vi
    .spyOn(EmbedService.prototype, 'embedJob')
    .mockResolvedValue('embedded');
  const module = await Test.createTestingModule({ imports: [WorkerModule] })
    .overrideProvider(StorageService)
    .useValue(new MemoryStorageService())
    .compile();
  try {
    await module.get(WorkerService).onModuleInit();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith('e5-small-v2', '/models');
    expect(created.workers).toEqual([{ name: 'embed', concurrency: 1 }]);
    expect(created.schedulers).toEqual(['embed:sweep', 'embed:retention']);

    // The worker's processor reaches the lazily loaded embed service.
    const run = created.processors.get('embed')!;
    expect(await run({ name: 'embed-job', data: { jobId: 'j1' } })).toBe(
      'embedded',
    );
    expect(embedJob).toHaveBeenCalledWith('j1');
  } finally {
    await module.get(WorkerService).beforeApplicationShutdown();
    await module.close();
  }
});
