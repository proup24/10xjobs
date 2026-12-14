import { parseRecoverArgs } from './recover-run';

describe('parseRecoverArgs', () => {
  it('reads --run and drops the leading separator', () => {
    expect(parseRecoverArgs(['--', '--run', 'r1'])).toEqual({
      runId: 'r1',
      dryRun: false,
    });
  });

  it('reads --dry-run', () => {
    expect(parseRecoverArgs(['--run', 'r1', '--dry-run'])).toEqual({
      runId: 'r1',
      dryRun: true,
    });
  });

  it('requires --run', () => {
    expect(() => parseRecoverArgs(['--dry-run'])).toThrow(
      '--run <segmentRunId> is required',
    );
    expect(() => parseRecoverArgs(['--run', '--dry-run'])).toThrow(
      '--run <segmentRunId> is required',
    );
  });

  it('refuses an unknown argument', () => {
    expect(() => parseRecoverArgs(['--run', 'r1', '--x'])).toThrow(
      'Unknown argument --x',
    );
  });
});
