import { firingsIn48WeekdayHours, pauseTicks } from './pause-ticks';

describe('pause-ticks', () => {
  it('pauseTicks gives board 6, indeed 6, posts 48', () => {
    expect(pauseTicks()).toEqual({ board: 6, indeed: 6, posts: 48 });
  });

  it('counts an hourly weekday range', () => {
    expect(
      firingsIn48WeekdayHours({
        pattern: '0 9-21 * * 1-5',
        timezone: 'Africa/Casablanca',
      }),
    ).toBe(26);
  });

  it('counts a stepped range', () => {
    expect(
      firingsIn48WeekdayHours({
        pattern: '0 9-21/3 * * 1-5',
        timezone: 'Africa/Casablanca',
      }),
    ).toBe(10);
  });

  it('throws on a pattern with a minute other than 0 or a field it cannot read', () => {
    const timezone = 'UTC';
    expect(() =>
      firingsIn48WeekdayHours({ pattern: '*/5 * * * *', timezone }),
    ).toThrow();
    expect(() =>
      firingsIn48WeekdayHours({ pattern: '0 8 L * *', timezone }),
    ).toThrow();
  });
});
