import { UnrecoverableError } from 'bullmq';
import { EMBED_CONFIG } from './config';
import { processEmbedJob } from './processor';

function deps() {
  return {
    service: {
      embedJob: vi.fn(async () => 'embedded' as const),
      refreshProfiles: vi.fn(async () => 2),
      sweepRetention: vi.fn(async () => ({ chunks: 1 }) as never),
    },
    repo: { listStale: vi.fn(async () => ['j1', 'j2']) },
    queue: { enqueue: vi.fn(async () => undefined) },
    model: 'bge-small-en-v1.5' as const,
  };
}
const job = (name: string, data: unknown = {}) => ({ name, data });

describe('processEmbedJob', () => {
  it('embeds one job', async () => {
    const d = deps();
    expect(await processEmbedJob(job('embed-job', { jobId: 'j1' }), d)).toBe(
      'embedded',
    );
    expect(d.service.embedJob).toHaveBeenCalledWith('j1');
  });

  it('refuses an invalid payload', async () => {
    await expect(
      processEmbedJob(job('embed-job', {}), deps()),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('sweeps: refreshes the profiles, then enqueues the stale jobs', async () => {
    const d = deps();
    const order: string[] = [];
    d.service.refreshProfiles.mockImplementation(async () => {
      order.push('profiles');
      return 2;
    });
    d.repo.listStale.mockImplementation(async () => {
      order.push('stale');
      return ['j1', 'j2'];
    });
    expect(await processEmbedJob(job('sweep'), d)).toEqual({
      profiles: 2,
      enqueued: 2,
    });
    expect(order).toEqual(['profiles', 'stale']);
    expect(d.repo.listStale).toHaveBeenCalledWith(
      'bge-small-en-v1.5',
      EMBED_CONFIG.sweepLimit,
    );
    expect(d.queue.enqueue.mock.calls).toEqual([['j1'], ['j2']]);
  });

  it('applies retention as of now', async () => {
    const d = deps();
    const before = Date.now();
    expect(await processEmbedJob(job('retention'), d)).toEqual({ chunks: 1 });
    const [now] = d.service.sweepRetention.mock.calls[0] as unknown as [Date];
    expect(now).toBeInstanceOf(Date);
    expect(now.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('throws on an unknown job name', async () => {
    await expect(processEmbedJob(job('other'), deps())).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });
});
