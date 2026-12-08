const created = vi.hoisted(() => ({
  jobs: new Map<string, unknown>(),
  added: [] as unknown[][],
}));

// A queue that behaves like BullMQ 5 on job ids: `add` with an id that still
// exists is a no-op.
vi.mock('bullmq', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bullmq')>();
  class Queue {
    on = vi.fn();
    close = vi.fn(async () => undefined);
    async add(name: string, data: unknown, opts: { jobId: string }) {
      created.added.push([name, data, opts]);
      if (created.jobs.has(opts.jobId)) return;
      created.jobs.set(opts.jobId, data);
    }
  }
  return { ...actual, Queue };
});

vi.mock('ioredis', () => ({
  Redis: class {
    on = vi.fn();
    disconnect = vi.fn();
  },
}));

import { EMBED_JOB, EmbedQueue } from './queue.service';

const settings = {
  url: 'redis://127.0.0.1:1',
  prefix: 'test',
  commandTimeoutMs: 1000,
} as never;

describe('EmbedQueue', () => {
  it('deduplicates a job against a waiting one by job id', async () => {
    const queue = new EmbedQueue(settings);
    await queue.enqueue('j1');
    await queue.enqueue('j1');
    expect([...created.jobs.keys()]).toEqual(['j1']);
    expect(created.added[0]).toEqual([
      EMBED_JOB,
      { jobId: 'j1' },
      { jobId: 'j1', removeOnComplete: true, removeOnFail: true },
    ]);
  });
});
