import { Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { processMatchJob } from './processor';

function deps() {
  return {
    service: {
      matchJob: vi.fn(async () => ({
        status: 'matched',
        profiles: 2,
        qualified: 2,
        deliveryIds: ['d1', 'd2'],
        emailIds: ['e1', 'e2'],
      })),
    },
    repo: {
      listStaleJobs: vi.fn(async () => ['j1', 'j2']),
      deleteInactive: vi.fn(async () => 4),
    },
    searches: {
      applyPending: vi.fn(async () => ({ applied: 3, failed: 1, skipped: 0 })),
    },
    queue: { enqueue: vi.fn(async () => undefined) },
    webhooks: { enqueue: vi.fn(async (_id: string) => undefined) },
    emails: { enqueue: vi.fn(async (_id: string) => undefined) },
    requests: null,
  };
}
/** The deps of an engine that reads `match_requests`, where the job has a line. */
function readingDeps(
  line: { id: string; seq: number; force: boolean } | null = {
    id: 'l1',
    seq: 3,
    force: false,
  },
) {
  return {
    ...deps(),
    requests: {
      peek: vi.fn(async () => line),
      deleteIfUnchanged: vi.fn(async () => true),
    },
  };
}
const job = (name: string, data: unknown = {}) => ({ name, data });

describe('processMatchJob', () => {
  it('matches one job', async () => {
    const d = deps();
    await processMatchJob(job('match-job', { jobId: 'j1' }), d as never);
    expect(d.service.matchJob).toHaveBeenCalledWith('j1', { force: undefined });
  });

  it('passes force through', async () => {
    const d = deps();
    await processMatchJob(
      job('match-job', { jobId: 'j1', force: true }),
      d as never,
    );
    expect(d.service.matchJob).toHaveBeenCalledWith('j1', { force: true });
  });

  it('enqueues each delivery id', async () => {
    const d = deps();
    await processMatchJob(job('match-job', { jobId: 'j1' }), d as never);
    expect(d.webhooks.enqueue.mock.calls).toEqual([['d1'], ['d2']]);
  });

  it("a failed enqueue doesn't fail the match job", async () => {
    const d = deps();
    d.webhooks.enqueue.mockRejectedValueOnce(new Error('redis down'));
    await expect(
      processMatchJob(job('match-job', { jobId: 'j1' }), d as never),
    ).resolves.toMatchObject({ status: 'matched' });
    expect(d.webhooks.enqueue.mock.calls).toEqual([['d1'], ['d2']]);
  });

  it('enqueues each email id', async () => {
    const d = deps();
    await processMatchJob(job('match-job', { jobId: 'j1' }), d as never);
    expect(d.emails.enqueue.mock.calls).toEqual([['e1'], ['e2']]);
  });

  it("a failed email enqueue is logged with its id only and doesn't fail the match job", async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const d = deps();
    d.emails.enqueue.mockRejectedValueOnce(new Error('redis down at host-x'));
    await expect(
      processMatchJob(job('match-job', { jobId: 'j1' }), d as never),
    ).resolves.toMatchObject({ status: 'matched' });
    expect(d.emails.enqueue.mock.calls).toEqual([['e1'], ['e2']]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('e1');
    expect(String(warn.mock.calls[0][0])).not.toContain('host-x');
    warn.mockRestore();
  });

  it('refuses an invalid payload', async () => {
    await expect(
      processMatchJob(job('match-job', {}), deps() as never),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it("applies the line's force and deletes it", async () => {
    const d = readingDeps({ id: 'l1', seq: 3, force: true });
    await processMatchJob(job('match-job', { jobId: 'j1' }), d as never);
    expect(d.requests.peek).toHaveBeenCalledWith('j1');
    expect(d.service.matchJob).toHaveBeenCalledWith('j1', { force: true });
    expect(d.requests.deleteIfUnchanged.mock.calls).toEqual([['l1', 3]]);
  });

  it("keeps the message's force when the line has none", async () => {
    const d = readingDeps();
    await processMatchJob(
      job('match-job', { jobId: 'j1', force: true }),
      d as never,
    );
    expect(d.service.matchJob).toHaveBeenCalledWith('j1', { force: true });
  });

  it('peeks before it matches, and deletes after it handed on', async () => {
    const d = readingDeps();
    await processMatchJob(job('match-job', { jobId: 'j1' }), d as never);
    const at = (fn: { mock: { invocationCallOrder: number[] } }) =>
      fn.mock.invocationCallOrder[0];
    expect(at(d.requests.peek)).toBeLessThan(at(d.service.matchJob));
    expect(at(d.service.matchJob)).toBeLessThan(at(d.emails.enqueue));
    expect(at(d.emails.enqueue)).toBeLessThan(at(d.requests.deleteIfUnchanged));
  });

  it.each(['not_matchable', 'closed'])(
    'deletes the line of a %s job',
    async (status) => {
      const d = readingDeps();
      d.service.matchJob.mockResolvedValue({ status } as never);
      await processMatchJob(job('match-job', { jobId: 'j1' }), d as never);
      expect(d.requests.deleteIfUnchanged).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the line when the match throws or is unreadable', async () => {
    const d = readingDeps();
    d.service.matchJob.mockRejectedValueOnce(new Error('boom'));
    await expect(
      processMatchJob(job('match-job', { jobId: 'j1' }), d as never),
    ).rejects.toThrow('boom');
    d.service.matchJob.mockResolvedValueOnce({ status: 'unreadable' } as never);
    await processMatchJob(job('match-job', { jobId: 'j1' }), d as never);
    expect(d.requests.deleteIfUnchanged).not.toHaveBeenCalled();
  });

  it('a job with no line deletes nothing', async () => {
    const d = readingDeps(null);
    await processMatchJob(job('match-job', { jobId: 'j1' }), d as never);
    expect(d.service.matchJob).toHaveBeenCalledTimes(1);
    expect(d.requests.deleteIfUnchanged).not.toHaveBeenCalled();
  });

  it('without requests it touches no line', async () => {
    const d = deps();
    expect(d.requests).toBeNull();
    await expect(
      processMatchJob(job('match-job', { jobId: 'j1' }), d as never),
    ).resolves.toMatchObject({ status: 'matched' });
  });

  it('sweeps: deletes inactive matches and enqueues stale jobs', async () => {
    const d = deps();
    expect(await processMatchJob(job('sweep'), d as never)).toEqual({
      searches: { applied: 3, failed: 1, skipped: 0 },
      deleted: 4,
      enqueued: 2,
    });
    expect(d.repo.listStaleJobs).toHaveBeenCalledWith(200);
    expect(d.queue.enqueue.mock.calls).toEqual([['j1'], ['j2']]);
  });

  it('the sweep applies pending searches before matching', async () => {
    const d = deps();
    const order: string[] = [];
    d.searches.applyPending.mockImplementation(async () => {
      order.push('searches');
      return { applied: 2, failed: 0, skipped: 0 };
    });
    d.repo.deleteInactive.mockImplementation(async () => {
      order.push('delete');
      return 0;
    });
    const result = await processMatchJob(job('sweep'), d as never);
    expect(d.searches.applyPending).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['searches', 'delete']);
    expect(result).toMatchObject({ searches: { applied: 2, failed: 0 } });
  });

  it('runs the match sweep when search sync throws', async () => {
    const d = deps();
    d.searches.applyPending.mockRejectedValue(
      Object.assign(new Error('secret profile text'), { code: 'ECONNREFUSED' }),
    );
    const result = await processMatchJob(job('sweep'), d as never);
    expect(d.repo.deleteInactive).toHaveBeenCalled();
    expect(d.repo.listStaleJobs).toHaveBeenCalled();
    expect(result).toEqual({
      searches: { error: 'ECONNREFUSED' },
      deleted: 4,
      enqueued: 2,
    });
  });

  it('throws on an unknown job name', async () => {
    await expect(
      processMatchJob(job('other'), deps() as never),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });
});
