const created = vi.hoisted(() => ({
  jobs: new Map<string, unknown>(),
  added: [] as unknown[][],
  defaults: [] as unknown[],
  names: [] as string[],
}));

// A queue that behaves like BullMQ 5 on job ids: `add` with an id that still exists is a no-op.
vi.mock('bullmq', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bullmq')>();
  class Queue {
    on = vi.fn();
    close = vi.fn(async () => undefined);
    constructor(name: string, opts: { defaultJobOptions: unknown }) {
      created.names.push(name);
      created.defaults.push(opts.defaultJobOptions);
    }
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

import type { EmailEnqueuer } from '../match/processor';
import { EMAIL_QUEUE, EMAIL_SEND_JOB, EmailQueue } from './queue.service';

const settings = {
  url: 'redis://127.0.0.1:1',
  prefix: 'test',
  commandTimeoutMs: 1000,
} as never;

beforeEach(() => {
  created.added.length = 0;
  created.defaults.length = 0;
  created.names.length = 0;
  created.jobs.clear();
});

describe('EmailQueue', () => {
  it('queues an email under its own id, once, with one BullMQ attempt', async () => {
    const queue: EmailEnqueuer = new EmailQueue(settings);
    await queue.enqueue('e1');
    await queue.enqueue('e1');
    expect(created.names).toEqual([EMAIL_QUEUE]);
    expect(EMAIL_QUEUE).toBe('email');
    expect([...created.jobs.keys()]).toEqual(['e1']);
    expect(created.added[0]).toEqual([
      EMAIL_SEND_JOB,
      { emailId: 'e1' },
      { jobId: 'e1', removeOnComplete: true, removeOnFail: true },
    ]);
    expect(created.defaults[0]).toMatchObject({ attempts: 1 });
  });
});
