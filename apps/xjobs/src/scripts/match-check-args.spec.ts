import { parseMatchCheckArgs } from './match-check-args';

describe('parseMatchCheckArgs', () => {
  it('reads --recompute, and drops the leading separator', () => {
    expect(parseMatchCheckArgs(['--', '--recompute', '500'])).toEqual({
      recompute: 500,
    });
  });

  it('recomputes nothing by default', () => {
    expect(parseMatchCheckArgs([])).toEqual({ recompute: 0 });
  });

  it.each([
    ['--recompute', '0'],
    ['--recompute', 'abc'],
    ['--recompute', '1.5'],
    ['--recompute'],
  ])('refuses %s %s', (...argv) => {
    expect(() => parseMatchCheckArgs(argv)).toThrow(/--recompute/);
  });

  it('refuses an unknown flag', () => {
    expect(() => parseMatchCheckArgs(['--fix'])).toThrow(/--fix/);
  });
});
