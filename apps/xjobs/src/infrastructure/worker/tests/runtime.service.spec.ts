import { Logger } from '@nestjs/common';

type Listener = (...args: unknown[]) => void;
const listeners = vi.hoisted(() => new Map<string, unknown>());

vi.mock('bullmq', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bullmq')>();
  class Worker {
    constructor(readonly name: string) {}
    on(event: string, listener: unknown) {
      listeners.set(event, listener);
    }
    waitUntilReady = vi.fn(async () => undefined);
  }
  return { ...actual, Worker };
});

import { WorkerRuntimeService } from '../runtime.service';

afterEach(() => vi.restoreAllMocks());

it('logs a failed job without its message, which may quote a posting', async () => {
  vi.spyOn(Logger.prototype, 'log').mockReturnValue(undefined);
  const warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue(undefined);
  const runtime = new WorkerRuntimeService({ prefix: 'test' } as never);
  runtime.startWorker('match', async () => undefined, 1, {} as never);
  await runtime.waitUntilReady();
  const failed = listeners.get('failed') as Listener;
  failed(
    { id: 'job-1' },
    Object.assign(new Error('Acme Corp seeks an engineer'), { code: '40P01' }),
  );
  expect(warn).toHaveBeenCalledWith('Job job-1 on match failed: 40P01');
});
