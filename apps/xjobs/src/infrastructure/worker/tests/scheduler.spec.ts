import { Channel } from 'src/common/enums';
import { channelJobsConfig } from 'src/infrastructure/jobs/steps/collect';
import { SWEEP_JOB } from 'src/infrastructure/jobs/steps/ingest/queue.service';
import { MATCH_SWEEP_JOB } from 'src/infrastructure/jobs/steps/match';
import {
  RECOMPUTE_CHECK_JOB,
  STALE_CHECK_JOB,
} from 'src/infrastructure/jobs/steps/match-check';
import { WEBHOOK_SWEEP_JOB } from 'src/infrastructure/jobs/steps/webhook';
import { EMAIL_SWEEP_JOB } from 'src/infrastructure/jobs/steps/email';
import {
  AUTO_SILENCE_JOB,
  PROCESS_SWEEP_JOB,
} from 'src/infrastructure/jobs/steps/process';
import { RATES_REFRESH_JOB } from 'src/infrastructure/jobs/steps/rates';
import { RETENTION_SWEEP_JOB } from 'src/infrastructure/jobs/steps/retention';
import {
  syncAutoSilenceScheduler,
  syncCollectionScheduler,
  syncEmailSweepScheduler,
  syncMatchCheckSchedulers,
  syncMatchSweepScheduler,
  syncWebhookSweepScheduler,
  syncProcessSweepScheduler,
  syncRatesRefreshScheduler,
  syncRetentionScheduler,
  syncSweepScheduler,
} from '../scheduler';

describe('syncCollectionScheduler', () => {
  const queue = () => ({
    upsertJobScheduler: vi.fn(async () => undefined),
    removeJobScheduler: vi.fn(async () => true),
  });

  it("upserts the channel's cron scheduler when enabled", async () => {
    const q = queue();
    expect(
      await syncCollectionScheduler(
        q as never,
        channelJobsConfig[Channel.LINKEDIN_JOB_BOARD],
        true,
      ),
    ).toBe('scheduled');
    expect(q.upsertJobScheduler).toHaveBeenCalledWith(
      'collect',
      { pattern: '0 10,14,18 * * 1-5', tz: 'Africa/Casablanca' },
      { name: 'collect', opts: { attempts: 1 } },
    );
    expect(q.removeJobScheduler).not.toHaveBeenCalled();
  });

  it('gives LinkedIn jobs a 24-hour window and posts their hourly window', () => {
    expect(channelJobsConfig[Channel.LINKEDIN_JOB_BOARD].window).toEqual({
      initialHours: 24,
      overlapMinutes: 0,
      maximumHours: 24,
    });
    expect(channelJobsConfig[Channel.LINKEDIN_POSTS]).toMatchObject({
      schedule: { pattern: '0 * * * *', timezone: 'Africa/Casablanca' },
      window: { overlapMinutes: 5 },
    });
  });

  it('schedules posts every hour of every day, Morocco time', async () => {
    const q = queue();
    expect(
      await syncCollectionScheduler(
        q as never,
        channelJobsConfig[Channel.LINKEDIN_POSTS],
        true,
      ),
    ).toBe('scheduled');
    expect(q.upsertJobScheduler).toHaveBeenCalledWith(
      'collect',
      { pattern: '0 * * * *', tz: 'Africa/Casablanca' },
      { name: 'collect', opts: { attempts: 1 } },
    );
  });

  it('removes the scheduler when the channel is disabled', async () => {
    const q = queue();
    expect(
      await syncCollectionScheduler(
        q as never,
        {
          ...channelJobsConfig[Channel.LINKEDIN_JOB_BOARD],
          enabled: false,
        },
        true,
      ),
    ).toBe('removed');
    expect(q.removeJobScheduler).toHaveBeenCalledWith('collect');
    expect(q.upsertJobScheduler).not.toHaveBeenCalled();
  });

  it('removes the collection scheduler when schedules are off', async () => {
    const q = queue();
    expect(
      await syncCollectionScheduler(
        q as never,
        channelJobsConfig[Channel.LINKEDIN_JOB_BOARD],
        false,
      ),
    ).toBe('removed');
    expect(q.removeJobScheduler).toHaveBeenCalledWith('collect');
    expect(q.upsertJobScheduler).not.toHaveBeenCalled();
  });
});

describe('syncSweepScheduler', () => {
  it('sweeps stale pending batches every five minutes', async () => {
    const q = {
      upsertJobScheduler: vi.fn(async () => undefined),
      removeJobScheduler: vi.fn(async () => true),
    };
    expect(await syncSweepScheduler(q as never, true)).toBe('scheduled');
    expect(q.upsertJobScheduler).toHaveBeenCalledWith(
      'sweep',
      { every: 300_000 },
      { name: 'sweep', opts: { attempts: 1 } },
    );
  });
});

describe('syncEmailSweepScheduler', () => {
  it('sweeps the email rows every minute', async () => {
    const q = {
      upsertJobScheduler: vi.fn(async () => undefined),
      removeJobScheduler: vi.fn(async () => true),
    };
    expect(await syncEmailSweepScheduler(q as never, true)).toBe('scheduled');
    expect(q.upsertJobScheduler).toHaveBeenCalledWith(
      'sweep',
      { every: 60_000 },
      { name: 'sweep', opts: { attempts: 1 } },
    );
  });
});

it('removes every scheduler when schedules are off', async () => {
  for (const [sync, id] of [
    [syncSweepScheduler, SWEEP_JOB],
    [syncProcessSweepScheduler, PROCESS_SWEEP_JOB],
    [syncMatchSweepScheduler, MATCH_SWEEP_JOB],
    [syncWebhookSweepScheduler, WEBHOOK_SWEEP_JOB],
    [syncEmailSweepScheduler, EMAIL_SWEEP_JOB],
    [syncRatesRefreshScheduler, RATES_REFRESH_JOB],
    [syncRetentionScheduler, RETENTION_SWEEP_JOB],
    [syncAutoSilenceScheduler, AUTO_SILENCE_JOB],
  ] as const) {
    const q = {
      upsertJobScheduler: vi.fn(async () => undefined),
      removeJobScheduler: vi.fn(async () => true),
    };
    expect(await sync(q as never, false)).toBe('removed');
    expect(q.removeJobScheduler).toHaveBeenCalledWith(id);
    expect(q.upsertJobScheduler).not.toHaveBeenCalled();
  }
});

describe('syncMatchCheckSchedulers', () => {
  const queue = () => ({
    upsertJobScheduler: vi.fn(async () => undefined),
    removeJobScheduler: vi.fn(async () => true),
  });

  it('looks for stale decisions hourly and recomputes daily at 03:30 UTC', async () => {
    const q = queue();
    expect(await syncMatchCheckSchedulers(q as never, true)).toBe('scheduled');
    expect(q.upsertJobScheduler.mock.calls).toEqual([
      [
        'stale',
        { pattern: '45 * * * *', tz: 'UTC' },
        { name: 'stale', opts: { attempts: 1 } },
      ],
      [
        'recompute',
        { pattern: '30 3 * * *', tz: 'UTC' },
        { name: 'recompute', opts: { attempts: 1 } },
      ],
    ]);
    expect(q.removeJobScheduler).not.toHaveBeenCalled();
  });

  it('removes both when off', async () => {
    const q = queue();
    expect(await syncMatchCheckSchedulers(q as never, false)).toBe('removed');
    expect(q.removeJobScheduler.mock.calls).toEqual([
      [STALE_CHECK_JOB],
      [RECOMPUTE_CHECK_JOB],
    ]);
    expect(q.upsertJobScheduler).not.toHaveBeenCalled();
  });
});

describe('syncRatesRefreshScheduler', () => {
  it('schedules the refresh daily at 03:00 UTC', async () => {
    const q = {
      upsertJobScheduler: vi.fn(async () => undefined),
      removeJobScheduler: vi.fn(async () => true),
    };
    expect(await syncRatesRefreshScheduler(q as never, true)).toBe('scheduled');
    expect(q.upsertJobScheduler).toHaveBeenCalledWith(
      'refresh',
      { pattern: '0 3 * * *', tz: 'UTC' },
      { name: 'refresh', opts: { attempts: 1 } },
    );
  });
});

describe('syncRetentionScheduler', () => {
  it('schedules the sweep daily at 04:30 UTC', async () => {
    const q = {
      upsertJobScheduler: vi.fn(async () => undefined),
      removeJobScheduler: vi.fn(async () => true),
    };
    expect(await syncRetentionScheduler(q as never, true)).toBe('scheduled');
    expect(q.upsertJobScheduler).toHaveBeenCalledWith(
      'sweep',
      { pattern: '30 4 * * *', tz: 'UTC' },
      { name: 'sweep', opts: { attempts: 1 } },
    );
    expect(q.removeJobScheduler).not.toHaveBeenCalled();
  });
});

describe('syncAutoSilenceScheduler', () => {
  it('schedules the automatic silencing run daily at 04:00 UTC', async () => {
    const q = {
      upsertJobScheduler: vi.fn(async () => undefined),
      removeJobScheduler: vi.fn(async () => true),
    };
    expect(await syncAutoSilenceScheduler(q as never, true)).toBe('scheduled');
    expect(q.upsertJobScheduler).toHaveBeenCalledWith(
      'auto-silence',
      { pattern: '0 4 * * *', tz: 'UTC' },
      { name: 'auto-silence', opts: { attempts: 1 } },
    );
  });
});
