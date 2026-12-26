import { Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { MATCH_QUEUE } from 'src/infrastructure/jobs/steps/match';
import { MATCH_CHECK_QUEUE } from 'src/infrastructure/jobs/steps/match-check';
import type { ClaimedRequest } from 'src/modules/matcher';
import { MatchWorkerService } from '../match.service';
import { WorkerService } from '../worker.service';

type Handler = (job: { name: string; data: unknown }) => Promise<unknown>;

/** Lets every pending promise go as far as it can. */
const settle = () => new Promise((done) => setImmediate(done));

/** Records the start order: rates, new rules, each worker started, ready and the first claim. */
function setup(opts: {
  runSchedules: boolean;
  fallback?: boolean;
  hasRates?: () => Promise<boolean>;
  requestNewRules?: () => Promise<string>;
  /** Lines the poller finds ready. */
  ready?: ClaimedRequest[];
  matchJob?: () => Promise<unknown>;
  /** The Redis workers do not become ready. */
  notReady?: boolean;
  /** The queue whose creation fails. */
  brokenQueue?: string;
}) {
  const events: string[] = [];
  const handlers = new Map<string, { run: Handler; concurrency: number }>();
  const runtime = {
    connect: vi.fn(() => ({})),
    waitUntilReady: vi.fn(async () => {
      events.push('ready');
      if (opts.notReady) throw new Error('redis down');
    }),
    createQueue: vi.fn(async (name: string) => {
      if (name === opts.brokenQueue) throw new Error('redis down');
      return {
        add: vi.fn(async () => undefined),
        upsertJobScheduler: vi.fn(async (id: string) => {
          events.push(`schedule ${name}:${id}`);
        }),
        removeJobScheduler: vi.fn(async (id: string) => {
          events.push(`remove ${name}:${id}`);
          return true;
        }),
      };
    }),
    startWorker: vi.fn((name: string, run: Handler, concurrency: number) => {
      events.push(`start ${name}`);
      handlers.set(name, { run, concurrency });
    }),
    close: vi.fn(async () => {
      events.push('close runtime');
    }),
  };
  const rates = {
    hasRates: vi.fn(async () => {
      events.push('hasRates');
      return (opts.hasRates ?? (async () => true))();
    }),
    refresh: vi.fn(async () => {
      events.push('refresh');
      return { updated: 3 };
    }),
  };
  const requests = {
    requestNewRules: vi.fn(async () => {
      events.push('new rules');
      return (opts.requestNewRules ?? (async () => 'current'))();
    }),
    claim: vi.fn(async () => {
      events.push('claim');
      return opts.ready?.shift() ?? null;
    }),
    finish: vi.fn(async () => {
      events.push('finish');
      return true;
    }),
    peek: vi.fn(async () => null),
  };
  const matcher = {
    matchJob: vi.fn(opts.matchJob ?? (async () => ({ status: 'closed' }))),
  };
  const result = { clean: true, counts: { stale: 0 } };
  const check = { run: vi.fn(async () => result) };
  const service = new MatchWorkerService(
    runtime as never,
    matcher as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    // The email queue.
    {} as never,
    rates as never,
    // The retention service.
    {} as never,
    requests as never,
    check as never,
    opts.runSchedules,
    opts.fallback ?? false,
  );
  // The process around it, with only what a `match` worker uses.
  const worker = new WorkerService(
    {
      get: (key: string) => (key === 'WORKER_ROLE' ? 'match' : undefined),
    } as never,
    runtime as never,
    { stop: vi.fn() } as never,
    {} as never,
    {} as never,
    service,
    {} as never,
    {} as never,
    {} as never,
  );
  return {
    service,
    worker,
    events,
    rates,
    requests,
    check,
    handlers,
    schedulers: () =>
      events.filter((e) => /^(schedule|remove) match(-check)?:/.test(e)),
  };
}

let error: ReturnType<typeof vi.spyOn>;
let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(Logger.prototype, 'log').mockReturnValue(undefined);
  error = vi.spyOn(Logger.prototype, 'error').mockReturnValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('MatchWorkerService.start', () => {
  it('refreshes an empty rates table before the match worker starts', async () => {
    const { service, events } = setup({
      runSchedules: true,
      hasRates: async () => false,
    });
    await service.start({} as never);
    expect(events.indexOf('refresh')).toBeGreaterThan(-1);
    expect(events.indexOf('refresh')).toBeLessThan(
      events.indexOf(`start ${MATCH_QUEUE}`),
    );
    await service.stop();
  });

  it('does not refresh when rates are stored', async () => {
    const { service, rates, events } = setup({ runSchedules: true });
    await service.start({} as never);
    expect(rates.refresh).not.toHaveBeenCalled();
    expect(events).toContain(`start ${MATCH_QUEUE}`);
    await service.stop();
  });

  it('does not touch the rates when schedules are off', async () => {
    const { service, rates } = setup({
      runSchedules: false,
      hasRates: async () => false,
    });
    await service.start({} as never);
    expect(rates.hasRates).not.toHaveBeenCalled();
    expect(rates.refresh).not.toHaveBeenCalled();
  });

  it('logs and still starts the match worker when the rates check fails', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const { service, events } = setup({
      runSchedules: true,
      hasRates: async () => {
        throw new Error('db down');
      },
    });
    await service.start({} as never);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('db down'));
    expect(events).toContain(`start ${MATCH_QUEUE}`);
    await service.stop();
  });
});

describe('who reads match_requests', () => {
  const matchOne = (s: ReturnType<typeof setup>) =>
    s.handlers
      .get(MATCH_QUEUE)!
      .run({ name: 'match-job', data: { jobId: 'job-1' } });

  it('schedules on: reads the table and checks, without the sweep', async () => {
    const s = setup({ runSchedules: true });
    await s.worker.onModuleInit();
    expect(s.schedulers()).toEqual([
      'remove match:sweep',
      'schedule match-check:stale',
      'schedule match-check:recompute',
    ]);
    expect(s.requests.requestNewRules).toHaveBeenCalledTimes(1);
    expect(s.requests.claim).toHaveBeenCalled();
    await matchOne(s);
    expect(s.requests.peek).toHaveBeenCalledWith('job-1');
    await s.service.stop();
  });

  it.each([
    [
      'schedules on, fallback on: only the sweep',
      { runSchedules: true, fallback: true },
      'schedule match:sweep',
    ],
    [
      'schedules off: neither',
      { runSchedules: false, fallback: false },
      'remove match:sweep',
    ],
    [
      'schedules off, fallback on: the fallback is ignored',
      { runSchedules: false, fallback: true },
      'remove match:sweep',
    ],
  ])('%s', async (_name, opts, sweep) => {
    const s = setup(opts);
    await s.worker.onModuleInit();
    expect(s.schedulers()).toEqual([
      sweep,
      'remove match-check:stale',
      'remove match-check:recompute',
    ]);
    // A check left in the queue stays there: it writes lines and deletes matches.
    expect(s.handlers.has(MATCH_CHECK_QUEUE)).toBe(false);
    await matchOne(s);
    await settle();
    expect(s.requests.requestNewRules).not.toHaveBeenCalled();
    expect(s.requests.claim).not.toHaveBeenCalled();
    expect(s.requests.peek).not.toHaveBeenCalled();
  });

  it('new rules are requested before the poller starts', async () => {
    const { service, worker, events } = setup({ runSchedules: true });
    await worker.onModuleInit();
    const order = [
      'hasRates',
      'new rules',
      `start ${MATCH_QUEUE}`,
      'ready',
      'claim',
    ];
    expect(events.filter((e) => order.includes(e))).toEqual(order);
    await service.stop();
  });

  it('a failing rules request does not stop the worker', async () => {
    const { service, worker, events } = setup({
      runSchedules: true,
      requestNewRules: async () => {
        throw Object.assign(new Error('secret'), { code: 'ECONNREFUSED' });
      },
    });
    await worker.onModuleInit();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
    expect(events).toContain(`start ${MATCH_QUEUE}`);
    expect(events).toContain('claim');
    await service.stop();
  });

  it('runs one check at a time and logs its result', async () => {
    const { service, worker, handlers, check } = setup({ runSchedules: true });
    await worker.onModuleInit();
    const checks = handlers.get(MATCH_CHECK_QUEUE)!;
    expect(checks.concurrency).toBe(1);
    await checks.run({ name: 'stale', data: {} });
    expect(check.run).toHaveBeenCalledWith('stale');
    expect(log).toHaveBeenCalledWith(
      'Match check: {"kind":"stale","clean":true,"counts":{"stale":0}}',
    );
    await service.stop();
  });
});

describe('a failed check', () => {
  const failWith = async (name: string, error?: Error) => {
    const { worker, service, handlers, check } = setup({ runSchedules: true });
    if (error) check.run.mockRejectedValue(error);
    await worker.onModuleInit();
    const failure: unknown = await handlers
      .get(MATCH_CHECK_QUEUE)!
      .run({ name, data: {} })
      .catch((e: unknown) => e);
    await service.stop();
    return failure as Error;
  };

  it('reaches the runtime, which logs it, without its message', async () => {
    const failure = await failWith(
      'stale',
      Object.assign(new Error('Acme Corp seeks an engineer'), {
        code: '40P01',
      }),
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toBe('40P01');
    // BullMQ keeps the stack in Redis.
    expect(failure.stack).not.toContain('Acme');
    expect(failure.cause).toBeUndefined();
  });

  it('stays unrecoverable for an unknown job', async () => {
    const failure = await failWith('other');
    expect(failure).toBeInstanceOf(UnrecoverableError);
    expect(failure.message).toBe('Unsupported job: other');
  });
});

describe('shutdown', () => {
  const line = {
    id: 'l1',
    kind: 'job',
    jobId: 'job-1',
    profileId: null,
    force: false,
    seq: 1,
    attempts: 1,
    claimedUntil: new Date(),
  } as ClaimedRequest;

  it('waits for a running line, and closes the runtime meanwhile', async () => {
    let end!: (outcome: unknown) => void;
    const { worker, events, requests } = setup({
      runSchedules: true,
      ready: [line],
      matchJob: () => new Promise((done) => (end = done)),
    });
    await worker.onModuleInit();
    await settle();
    let done = false;
    const closed = worker.beforeApplicationShutdown().then(() => {
      done = true;
    });
    await settle();
    // At once: the Redis workers must not take new jobs while the line runs.
    expect(events).toContain('close runtime');
    expect(done).toBe(false);
    const claims = requests.claim.mock.calls.length;
    end({ status: 'closed' });
    await closed;
    expect(events.at(-1)).toBe('finish');
    expect(requests.claim).toHaveBeenCalledTimes(claims);
  });

  it('closes when the match worker never started', async () => {
    const { worker, events } = setup({ runSchedules: true });
    await worker.beforeApplicationShutdown();
    expect(events).toEqual(['close runtime']);
  });

  it('closes when the start failed halfway, with nothing claimed', async () => {
    const { worker, events, requests } = setup({
      runSchedules: true,
      brokenQueue: 'retention',
    });
    await expect(worker.onModuleInit()).rejects.toThrow('redis down');
    await worker.beforeApplicationShutdown();
    expect(events.at(-1)).toBe('close runtime');
    expect(requests.claim).not.toHaveBeenCalled();
  });

  it('claims nothing when the workers do not become ready', async () => {
    const { worker, requests } = setup({ runSchedules: true, notReady: true });
    await expect(worker.onModuleInit()).rejects.toThrow('redis down');
    await worker.beforeApplicationShutdown();
    expect(requests.claim).not.toHaveBeenCalled();
  });
});
