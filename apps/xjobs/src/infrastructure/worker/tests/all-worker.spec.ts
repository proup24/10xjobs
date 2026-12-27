import { Test, type TestingModule } from '@nestjs/testing';

// The worker module validates the environment when it is imported.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgresql://u:p@127.0.0.1:1/db';
  process.env.SUPABASE_URL ??= 'http://127.0.0.1:1';
  process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'service-key';
  process.env.APIFY_TOKEN ??= 'apify-token';
  // No Claude credential: `all` runs every worker except the processor.
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  delete process.env.ANTHROPIC_API_KEY;
  process.env.WORKER_ROLE = 'all';
  process.env.XJOBS_RUN_SCHEDULES = '1';
  delete process.env.MATCH_SWEEP_FALLBACK;
  delete process.env.WORKER_CHANNEL;
});

const created = vi.hoisted(() => ({
  workers: [] as string[],
  queues: [] as string[],
  schedulers: [] as string[],
  removedSchedulers: [] as string[],
  added: [] as Array<{ queue: string; name: string; jobId?: string }>,
  closedWorkers: [] as string[],
  closedQueues: [] as string[],
}));

vi.mock('bullmq', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bullmq')>();
  class Queue {
    on = vi.fn();
    waitUntilReady = vi.fn(async () => undefined);
    async add(name: string, _data: unknown, opts?: { jobId?: string }) {
      created.added.push({ queue: this.name, name, jobId: opts?.jobId });
    }
    constructor(readonly name: string) {
      created.queues.push(name);
    }
    async close() {
      created.closedQueues.push(this.name);
    }
    async upsertJobScheduler(id: string) {
      created.schedulers.push(`${this.name}:${id}`);
    }
    async removeJobScheduler(id: string) {
      created.removedSchedulers.push(`${this.name}:${id}`);
      return true;
    }
  }
  class Worker {
    on = vi.fn();
    waitUntilReady = vi.fn(async () => undefined);
    constructor(readonly name: string) {
      created.workers.push(name);
    }
    async close() {
      created.closedWorkers.push(this.name);
    }
  }
  return { ...actual, Queue, Worker };
});

import {
  type ChannelJobConfig,
  channelJobsConfig,
} from 'src/infrastructure/jobs/steps/collect';
import { MatchRequestsRepository } from 'src/modules/matcher';
import { StorageService } from 'src/modules/storage';
import { MemoryStorageService } from 'src/modules/storage/testing';
const checks = vi.hoisted(() => ({
  checkClaudeInstalled: vi.fn(async () => undefined),
  checkClaudeCall: vi.fn(async () => null),
}));
vi.mock(
  'src/modules/processor/models/claude/startup',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    ...checks,
  }),
);

import { Logger } from '@nestjs/common';
import { DatabaseService } from 'src/database';
import { EmailQueue } from 'src/infrastructure/jobs/steps/email';
import { WebhookQueue } from 'src/infrastructure/jobs/steps/webhook';
import { EmailWorkerService } from '../email.service';
import { MATCH_SWEEP_FALLBACK } from '../scheduler';
import { WorkerModule } from '../worker.module';
import { WorkerService } from '../worker.service';

// No Claude credential: the processor is off in `all`.
// The job board, posts and Indeed collect; the other channels remove their schedules.
const allWorkers = [
  'infrastructure',
  'ingest',
  'match',
  'match-check',
  'rates',
  'retention',
  'webhook',
  'email',
  'collect-linkedin-job-board',
  'collect-linkedin-posts',
  'collect-indeed',
];
const inactiveSchedulers = [
  'match:sweep',
  'retention:sweep',
  'collect-linkedin-job-board-cheap:collect',
  'collect-linkedin-job-board-bebity:collect',
  'collect-greenhouse:collect',
  'collect-ashby:collect',
];

const requests = {
  requestNewRules: vi.fn(async () => 'current'),
  claim: vi.fn(async (): Promise<unknown> => null),
  expand: vi.fn(async () => 0),
};

beforeEach(() => {
  requests.requestNewRules.mockClear();
  requests.claim.mockClear();
  for (const list of Object.values(created)) list.length = 0;
});

afterEach(() => vi.restoreAllMocks());

// Other worker specs may share this process's environment.
afterAll(() => {
  delete process.env.WORKER_ROLE;
});

async function startAll(
  opts: { fallback?: boolean; before?: (module: TestingModule) => void } = {},
) {
  const builder = Test.createTestingModule({ imports: [WorkerModule] })
    .overrideProvider(StorageService)
    .useValue(new MemoryStorageService())
    // Never the database: this would take the lines of a real one.
    .overrideProvider(MatchRequestsRepository)
    .useValue(requests);
  if (opts.fallback)
    builder.overrideProvider(MATCH_SWEEP_FALLBACK).useValue(true);
  const module = await builder.compile();
  opts.before?.(module);
  const service = module.get(WorkerService);
  await service.onModuleInit();
  return { module, service };
}

it('runs infrastructure, ingest and every active channel collection, and the matcher, but not the processor, in one process', async () => {
  const warn = vi.spyOn(Logger.prototype, 'warn');
  const { module, service } = await startAll();
  try {
    expect(service.active).toBe(true);
    expect(created.workers).toEqual(allWorkers);
    expect(warn).toHaveBeenCalledWith(
      'processor not started: no Claude credential (CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY)',
    );
    for (const check of Object.values(checks))
      expect(check).not.toHaveBeenCalled();
    expect(created.schedulers).toEqual([
      'ingest:sweep',
      'match-check:stale',
      'match-check:recompute',
      'rates:refresh',
      'webhook:sweep',
      'email:sweep',
      'collect-linkedin-job-board:collect',
      'collect-linkedin-posts:collect',
      'collect-indeed:collect',
    ]);
    expect(created.removedSchedulers).toEqual(inactiveSchedulers);
    expect(requests.requestNewRules).toHaveBeenCalledTimes(1);
    expect(requests.claim).toHaveBeenCalled();
    // Schedules on: one rates refresh at startup, under a fixed id.
    expect(created.added).toEqual([
      { queue: 'rates', name: 'refresh', jobId: 'refresh-on-start' },
    ]);
  } finally {
    // Closing the module runs the shutdown hook.
    await module.close();
  }
  expect(created.closedWorkers).toEqual(allWorkers);
  // Producer queues owned by other providers close with the module too.
  expect(created.closedQueues).toEqual(
    expect.arrayContaining(allWorkers.slice(1)),
  );
});

it('skips a disabled channel and keeps running the others', async () => {
  const config: ChannelJobConfig = channelJobsConfig.LINKEDIN_JOB_BOARD;
  vi.spyOn(config, 'enabled', 'get').mockReturnValue(false);
  const { module, service } = await startAll();
  try {
    expect(service.active).toBe(true);
    expect(created.workers).toEqual(
      allWorkers.filter((name) => name !== 'collect-linkedin-job-board'),
    );
    expect(created.removedSchedulers).toEqual([
      'match:sweep',
      'retention:sweep',
      'collect-linkedin-job-board:collect',
      ...inactiveSchedulers.slice(2),
    ]);
  } finally {
    // Closing the module runs the shutdown hook.
    await module.close();
  }
});

it('brings the sweep back with the fallback, and reads no match request', async () => {
  const { module } = await startAll({ fallback: true });
  try {
    expect(created.schedulers).toContain('match:sweep');
    expect(created.removedSchedulers).toEqual([
      'match-check:stale',
      'match-check:recompute',
      ...inactiveSchedulers.slice(1),
    ]);
    expect(created.workers).toEqual(
      allWorkers.filter((name) => name !== 'match-check'),
    );
    expect(requests.requestNewRules).not.toHaveBeenCalled();
    expect(requests.claim).not.toHaveBeenCalled();
  } finally {
    await module.close();
  }
});

it('claims no line when a worker that starts after the matcher fails', async () => {
  let module!: TestingModule;
  await expect(
    startAll({
      before: (built) => {
        module = built;
        vi.spyOn(built.get(EmailWorkerService), 'start').mockRejectedValue(
          new Error('redis down'),
        );
      },
    }),
  ).rejects.toThrow('redis down');
  expect(created.workers).toContain('match');
  await module.close();
  expect(requests.claim).not.toHaveBeenCalled();
});

it('closes the producer queues and the database only after a running line ends', async () => {
  let end!: (lines: number) => void;
  requests.claim.mockResolvedValueOnce({ id: 'l1', kind: 'all' });
  requests.expand.mockReturnValueOnce(new Promise((done) => (end = done)));
  const { module } = await startAll();
  await vi.waitFor(() => expect(requests.expand).toHaveBeenCalled());
  const late = [WebhookQueue, EmailQueue, DatabaseService].map((token) =>
    vi.spyOn(
      module.get<{ onApplicationShutdown(): Promise<void> }>(token),
      'onApplicationShutdown',
    ),
  );
  const closed = module.close();
  await vi.waitFor(() => expect(created.closedWorkers).toEqual(allWorkers));
  await new Promise((done) => setImmediate(done));
  for (const close of late) expect(close).not.toHaveBeenCalled();
  end(0);
  await closed;
  for (const close of late) expect(close).toHaveBeenCalledTimes(1);
});
