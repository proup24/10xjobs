import { Logger } from '@nestjs/common';
import type { ClaimedRequest } from 'src/modules/matcher';
import { runRequest } from './run-request';

const line = (over: Partial<ClaimedRequest> = {}): ClaimedRequest => ({
  id: 'l1',
  kind: 'job',
  jobId: 'j1',
  profileId: null,
  force: false,
  seq: 1,
  attempts: 1,
  claimedUntil: new Date('2026-12-25T10:00:00Z'),
  ...over,
});
const searches = line({ kind: 'searches', jobId: null, profileId: 'p1' });

function deps() {
  return {
    requests: {
      finish: vi.fn(async () => true),
      fail: vi.fn(
        async (): Promise<'retry' | 'failed' | 'requested_again'> => 'retry',
      ),
      expand: vi.fn(async () => 7),
    },
    service: {
      matchJob: vi.fn(async () => ({
        status: 'matched',
        profiles: 2,
        qualified: 2,
        deliveryIds: ['d1', 'd2'],
        emailIds: ['e1', 'e2'],
      })),
    },
    searches: { applyOne: vi.fn(async () => 'applied') },
    webhooks: { enqueue: vi.fn(async (_id: string) => undefined) },
    emails: { enqueue: vi.fn(async (_id: string) => undefined) },
  };
}

describe('runRequest', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue(undefined);
    error = vi.spyOn(Logger.prototype, 'error').mockReturnValue(undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('matches a job, hands on its ids, then finishes the line', async () => {
    const d = deps();
    const l = line();
    expect(await runRequest(l, d as never)).toBe('done');
    expect(d.service.matchJob).toHaveBeenCalledWith('j1', { force: false });
    expect(d.webhooks.enqueue.mock.calls).toEqual([['d1'], ['d2']]);
    expect(d.emails.enqueue.mock.calls).toEqual([['e1'], ['e2']]);
    expect(d.requests.finish).toHaveBeenCalledWith(l);
    expect(d.requests.finish.mock.invocationCallOrder[0]).toBeGreaterThan(
      d.emails.enqueue.mock.invocationCallOrder[1],
    );
    expect(d.requests.fail).not.toHaveBeenCalled();
  });

  it('passes force', async () => {
    const d = deps();
    await runRequest(line({ force: true }), d as never);
    expect(d.service.matchJob).toHaveBeenCalledWith('j1', { force: true });
  });

  it('says when the line was asked for again during the run', async () => {
    const d = deps();
    d.requests.finish.mockResolvedValue(false);
    expect(await runRequest(line(), d as never)).toBe('requested_again');
  });

  it.each(['not_matchable', 'closed'])(
    'finishes the line of a %s job',
    async (status) => {
      const d = deps();
      d.service.matchJob.mockResolvedValue({ status } as never);
      expect(await runRequest(line(), d as never)).toBe('done');
      expect(d.requests.finish).toHaveBeenCalledTimes(1);
    },
  );

  it('fails the line of an unreadable job', async () => {
    const d = deps();
    d.service.matchJob.mockResolvedValue({ status: 'unreadable' } as never);
    const l = line();
    expect(await runRequest(l, d as never)).toBe('retry');
    expect(d.requests.fail).toHaveBeenCalledWith(
      l,
      'the stored extraction cannot be read',
    );
    expect(d.requests.finish).not.toHaveBeenCalled();
  });

  it.each([
    line({ kind: 'profile', jobId: null, profileId: 'p1' }),
    line({ kind: 'all', jobId: null }),
  ])('expands a $kind line, which finishes it', async (l) => {
    const d = deps();
    expect(await runRequest(l, d as never)).toBe('done');
    expect(d.requests.expand).toHaveBeenCalledWith(l);
    expect(d.requests.finish).not.toHaveBeenCalled();
    expect(d.service.matchJob).not.toHaveBeenCalled();
  });

  it.each(['applied', 'current', 'not_published'])(
    'finishes a searches line that is %s',
    async (result) => {
      const d = deps();
      d.searches.applyOne.mockResolvedValue(result);
      expect(await runRequest(searches, d as never)).toBe('done');
      expect(d.searches.applyOne).toHaveBeenCalledWith('p1');
      expect(d.requests.finish).toHaveBeenCalledWith(searches);
    },
  );

  it('fails a searches line whose swap was skipped', async () => {
    const d = deps();
    d.searches.applyOne.mockResolvedValue('skipped');
    expect(await runRequest(searches, d as never)).toBe('retry');
    expect(d.requests.fail).toHaveBeenCalledWith(
      searches,
      'the search swap was skipped',
    );
    expect(d.requests.finish).not.toHaveBeenCalled();
  });

  it('a throw is a failure with its message, and the log has no message text', async () => {
    const d = deps();
    d.service.matchJob.mockRejectedValue(
      Object.assign(new Error('secret posting text'), { code: '40P01' }),
    );
    const l = line();
    expect(await runRequest(l, d as never)).toBe('retry');
    expect(d.requests.fail).toHaveBeenCalledWith(l, 'secret posting text');
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    const text = String(warn.mock.calls[0][0]);
    for (const part of ['job', 'j1', '40P01']) expect(text).toContain(part);
    expect(text).not.toContain('secret');
  });

  it('a line that failed for good is logged as an error', async () => {
    const d = deps();
    d.searches.applyOne.mockRejectedValue(new TypeError('secret'));
    d.requests.fail.mockResolvedValue('failed');
    expect(await runRequest(searches, d as never)).toBe('failed');
    expect(warn).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    const text = String(error.mock.calls[0][0]);
    for (const part of ['searches', 'p1', 'TypeError'])
      expect(text).toContain(part);
    expect(text).not.toContain('secret');
  });

  it('a failed enqueue does not fail the line', async () => {
    const d = deps();
    d.webhooks.enqueue.mockRejectedValueOnce(new Error('redis down'));
    d.emails.enqueue.mockRejectedValueOnce(new Error('redis down'));
    expect(await runRequest(line(), d as never)).toBe('done');
    expect(d.webhooks.enqueue).toHaveBeenCalledTimes(2);
    expect(d.emails.enqueue).toHaveBeenCalledTimes(2);
    expect(d.requests.fail).not.toHaveBeenCalled();
  });

  it('throws when the failure cannot be saved', async () => {
    const d = deps();
    d.service.matchJob.mockRejectedValue(new TypeError('secret'));
    d.requests.fail.mockRejectedValue(new Error('still no database'));
    await expect(runRequest(line(), d as never)).rejects.toThrow(
      'still no database',
    );
    // The first error is said here, or nobody would see it.
    expect(error).toHaveBeenCalledTimes(1);
    const text = String(error.mock.calls[0][0]);
    for (const part of ['job', 'j1', 'TypeError']) expect(text).toContain(part);
    expect(text).not.toContain('secret');
  });
});
