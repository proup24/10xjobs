import { parseRetentionArgs } from './retention';

describe('parseRetentionArgs', () => {
  it('defaults to neither flag', () => {
    expect(parseRetentionArgs([])).toEqual({ sizes: false, dryRun: false });
  });

  it('drops the leading separator and reads --sizes', () => {
    expect(parseRetentionArgs(['--', '--sizes'])).toEqual({
      sizes: true,
      dryRun: false,
    });
  });

  it('reads --dry-run', () => {
    expect(parseRetentionArgs(['--dry-run'])).toEqual({
      sizes: false,
      dryRun: true,
    });
  });

  it('refuses both flags together', () => {
    expect(() => parseRetentionArgs(['--sizes', '--dry-run'])).toThrow();
  });

  it('refuses an unknown argument', () => {
    expect(() => parseRetentionArgs(['--x'])).toThrow('Unknown argument --x');
  });
});
