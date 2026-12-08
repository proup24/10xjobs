import { parseGateArgs } from './gate-args';

const BOTH = ['--margin', '--dry-run'] as const;

describe('parseGateArgs', () => {
  it('defaults to 30 days, the given model, margin 0.05 and no dry run', () => {
    expect(parseGateArgs(['--'], 'gte-small', BOTH)).toEqual({
      days: 30,
      model: 'gte-small',
      margin: 0.05,
      dryRun: false,
    });
  });

  it('reads every flag', () => {
    expect(
      parseGateArgs(
        [
          '--days',
          '7',
          '--model',
          'e5-small-v2',
          '--margin',
          '0.1',
          '--dry-run',
        ],
        'bge-small-en-v1.5',
        BOTH,
      ),
    ).toEqual({ days: 7, model: 'e5-small-v2', margin: 0.1, dryRun: true });
  });

  it('never reaches past the 30-day window', () => {
    for (const bad of ['0', '31', '1.5', 'x'])
      expect(() => parseGateArgs(['--days', bad], 'gte-small', BOTH)).toThrow(
        /--days/,
      );
  });

  it('rejects an unknown model, a negative margin and an unknown flag', () => {
    expect(() => parseGateArgs(['--model', 'ada'], 'gte-small', BOTH)).toThrow(
      /--model/,
    );
    expect(() => parseGateArgs(['--margin', '-1'], 'gte-small', BOTH)).toThrow(
      /--margin/,
    );
    expect(() => parseGateArgs(['--fast'], 'gte-small', BOTH)).toThrow(
      /--fast/,
    );
  });

  it('takes --margin and --dry-run only where the command names them', () => {
    expect(() =>
      parseGateArgs(['--dry-run'], 'gte-small', ['--margin']),
    ).toThrow(/--dry-run/);
    expect(() =>
      parseGateArgs(['--margin', '0.1'], 'gte-small', ['--dry-run']),
    ).toThrow(/--margin/);
  });
});
