import { parseRematchArgs } from './rematch-args';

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
    expect(parseRematchArgs(['--', '--days', '30'])).toEqual({ days: 30 });
  });

  it.each(['0', '31', 'abc', '1.5'])('refuses --days %s', (value) => {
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
