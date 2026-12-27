import { loadDatabaseEnvironment } from 'src/config';
import { parseRematchArgs } from './rematch-args';
import { databaseConfig, rematch } from './rematch-jobs';

// The real one reads the env files.
vi.mock('src/config', async (original) => ({
  ...(await original<typeof import('src/config')>()),
  loadDatabaseEnvironment: vi.fn(),
}));

describe('parseRematchArgs', () => {
  it('reads --all', () => {
    expect(parseRematchArgs(['--all'])).toEqual({ all: true });
  });

  it("collects every --job id and drops pnpm's leading separator", () => {
    expect(parseRematchArgs(['--', '--job', 'a', '--job', 'b'])).toEqual({
      jobIds: ['a', 'b'],
    });
  });

  it('needs a selector', () => {
    expect(() => parseRematchArgs([])).toThrow(
      /--all or --days or at least one --job/,
    );
  });

  it('needs an id after --job', () => {
    expect(() => parseRematchArgs(['--job'])).toThrow(/needs an id/);
    expect(() => parseRematchArgs(['--job', '--all'])).toThrow(/needs an id/);
  });

  it('refuses unknown arguments and mixed selectors', () => {
    expect(() => parseRematchArgs(['--nope'])).toThrow(/unknown argument/);
    expect(() => parseRematchArgs(['--all', '--job', 'a'])).toThrow(
      /cannot be combined/,
    );
  });

  it('parses --days 7 to { days: 7 }', () => {
    expect(parseRematchArgs(['--days', '7'])).toEqual({ days: 7 });
    expect(parseRematchArgs(['--', '--days', '7'])).toEqual({ days: 7 });
  });

  it.each(['0', '8', 'abc', '1.5'])('refuses --days %s', (value) => {
    expect(() => parseRematchArgs(['--days', value])).toThrow(/--days/);
  });

  it('refuses --days without a value', () => {
    expect(() => parseRematchArgs(['--days'])).toThrow(/--days/);
  });

  it('refuses --days with --all or --job', () => {
    expect(() => parseRematchArgs(['--days', '7', '--all'])).toThrow(
      /cannot be combined/,
    );
    expect(() => parseRematchArgs(['--days', '7', '--job', 'a'])).toThrow(
      /cannot be combined/,
    );
  });
});

describe('rematch', () => {
  it('writes and logs the lines before the messages', async () => {
    const calls: unknown[] = [];
    await rematch(['a', 'b', 'gone'], {
      requests: {
        requestJobs: async (jobIds, opts) => {
          // Slow, so a message sent without waiting would come first.
          await new Promise((resolve) => setTimeout(resolve, 5));
          calls.push(['lines', jobIds, opts]);
          return 2;
        },
      },
      queue: {
        enqueue: async (jobId, opts) => {
          calls.push(['message', jobId, opts]);
        },
      },
      log: (message) => calls.push(message),
    });
    expect(calls).toEqual([
      [
        'lines',
        ['a', 'b', 'gone'],
        { reason: 'rematch', force: true, priority: 1 },
      ],
      expect.stringMatching(/^Wrote 2 match requests/),
      ['message', 'a', { force: true }],
      ['message', 'b', { force: true }],
      ['message', 'gone', { force: true }],
      'Enqueued 3 jobs',
    ]);
  });

  it('sends no message when the lines were not written', async () => {
    const enqueue = vi.fn(async () => undefined);
    await expect(
      rematch(['a'], {
        requests: { requestJobs: () => Promise.reject(new Error('down')) },
        queue: { enqueue },
        log: vi.fn(),
      }),
    ).rejects.toThrow('down');
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe('databaseConfig', () => {
  const remote = 'postgresql://owner:hunter2@db.example.com:5432/postgres';
  /** What the env files hold is only in `process.env` once they are loaded. */
  const envFiles = (url: string, optIn?: string) =>
    vi.mocked(loadDatabaseEnvironment).mockImplementation(() => {
      if (optIn) vi.stubEnv('XJOBS_ALLOW_REMOTE_DB', optIn);
      return {
        DATABASE_URL: url,
      } as ReturnType<typeof loadDatabaseEnvironment>;
    });

  beforeEach(() => vi.stubEnv('XJOBS_ALLOW_REMOTE_DB', undefined));
  afterEach(() => vi.unstubAllEnvs());

  it('refuses a remote database without the opt-in', () => {
    envFiles(remote);
    expect(() => databaseConfig()).toThrow(/non-local host db\.example\.com/);
    expect(() => databaseConfig()).not.toThrow(/hunter2/);
  });

  it('an opt-in from an env file does not count', () => {
    envFiles(remote, '1');
    expect(() => databaseConfig()).toThrow(/Refusing/);
  });

  it('takes a remote database with the opt-in, and a local one without', () => {
    envFiles('postgresql://postgres:postgres@127.0.0.1:54322/postgres');
    expect(databaseConfig().url).toContain('127.0.0.1');
    vi.stubEnv('XJOBS_ALLOW_REMOTE_DB', '1');
    envFiles(remote);
    expect(databaseConfig().url).toBe(remote);
  });
});
