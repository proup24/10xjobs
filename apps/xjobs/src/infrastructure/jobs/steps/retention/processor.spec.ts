import { UnrecoverableError } from 'bullmq';
import { processRetentionJob } from './processor';

const job = (name: string) => ({ name, data: {} });
const report = { steps: [], truncated: false };

describe('processRetentionJob', () => {
  it('runs the sweep for real, with the configured budget', async () => {
    const service = { run: vi.fn(async () => report) };
    expect(await processRetentionJob(job('sweep'), { service } as never)).toBe(
      report,
    );
    expect(service.run).toHaveBeenCalledOnce();
    expect(service.run).toHaveBeenCalledWith({
      now: expect.any(Date),
      dryRun: false,
      budgetMs: 600_000,
      fileCatchUpDays: 14,
    });
  });

  it('refuses an unknown job', async () => {
    const service = { run: vi.fn() };
    await expect(
      processRetentionJob(job('other'), { service } as never),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(service.run).not.toHaveBeenCalled();
  });
});
