import { UnrecoverableError } from 'bullmq';
import { processMatchCheckJob } from './processor';

const job = (name: string) => ({ name, data: {} });
const result = { clean: true, counts: { stale: 0 } };

describe('processMatchCheckJob', () => {
  it.each(['stale', 'recompute'] as const)(
    'runs the %s check',
    async (kind) => {
      const check = { run: vi.fn(async () => result) };
      expect(await processMatchCheckJob(job(kind), { check } as never)).toEqual(
        { kind, ...result },
      );
      expect(check.run).toHaveBeenCalledOnce();
      expect(check.run).toHaveBeenCalledWith(kind);
    },
  );

  it('refuses an unknown job', async () => {
    const check = { run: vi.fn() };
    await expect(
      processMatchCheckJob(job('other'), { check } as never),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(check.run).not.toHaveBeenCalled();
  });
});
