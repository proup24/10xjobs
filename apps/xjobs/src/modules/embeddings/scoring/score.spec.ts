import { cutoffFor, scoreJob, wouldSkip } from './score';
import { cosine, meanNormalized } from './vectors';

const A = [1, 0, 0];
const B = [0, 1, 0];

describe('cosine and meanNormalized', () => {
  it('cosine is the dot product of normalized vectors', () => {
    expect(cosine(A, A)).toBe(1);
    expect(cosine(A, B)).toBe(0);
  });

  it('meanNormalized returns a unit vector', () => {
    const mean = meanNormalized([
      [1, 0, 0],
      [0, 1, 0],
    ]);
    const norm = Math.sqrt(mean.reduce((sum, x) => sum + x * x, 0));
    expect(norm).toBeCloseTo(1, 10);
    expect(mean[0]).toBeCloseTo(mean[1], 10);
  });

  it('meanNormalized throws on an empty list', () => {
    expect(() => meanNormalized([])).toThrow();
  });
});

describe('scoreJob', () => {
  it('scores a chunk equal to a profile vector as 1 with no history', () => {
    const { byProfile, relevance } = scoreJob(
      [A],
      [
        { profileId: 'a', vector: A },
        { profileId: 'b', vector: B },
      ],
      new Map(),
    );
    expect(byProfile.get('a')).toBe(1);
    expect(relevance).toEqual({
      bestScore: 1,
      bestProfileId: 'a',
      textScore: 1,
      historyScore: null,
    });
  });

  it('lets a history score beat the text score', () => {
    const chunk = [0.4, 0.4, Math.sqrt(1 - 0.32)];
    const { byProfile, relevance } = scoreJob(
      [chunk],
      [
        { profileId: 'a', vector: A },
        { profileId: 'b', vector: B },
      ],
      new Map([['b', 0.9]]),
    );
    expect(byProfile.get('b')).toBe(0.9);
    expect(relevance.bestProfileId).toBe('b');
    expect(relevance.bestScore).toBe(0.9);
    expect(relevance.textScore).toBeCloseTo(0.4, 10);
    expect(relevance.historyScore).toBe(0.9);
  });

  it('keeps the first profile on a tie', () => {
    const { relevance } = scoreJob(
      [A],
      [
        { profileId: 'first', vector: A },
        { profileId: 'second', vector: A },
      ],
      new Map(),
    );
    expect(relevance.bestProfileId).toBe('first');
  });

  it('returns all-null relevance with no profiles', () => {
    const { byProfile, relevance } = scoreJob([A], [], new Map());
    expect(byProfile.size).toBe(0);
    expect(relevance).toEqual({
      bestScore: null,
      bestProfileId: null,
      textScore: null,
      historyScore: null,
    });
  });
});

describe('cutoffFor', () => {
  it('is null under minHistory', () => {
    expect(cutoffFor([0.6, 0.7], 0.05, 20)).toBeNull();
  });

  it('is the lowest history score minus the margin', () => {
    const scores = Array.from({ length: 20 }, (_, i) => 0.6 + i * 0.01);
    expect(cutoffFor(scores, 0.05, 20)).toBeCloseTo(0.55, 10);
  });
});

describe('wouldSkip', () => {
  const profiles = (a: number, b: number) =>
    new Map([
      ['a', a],
      ['b', b],
    ]);

  it('is false when one profile is above its cutoff', () => {
    expect(
      wouldSkip(
        profiles(0.3, 0.8),
        new Map([
          ['a', 0.5],
          ['b', 0.5],
        ]),
      ),
    ).toBe(false);
  });

  it('is true only when every profile is below its cutoff', () => {
    expect(
      wouldSkip(
        profiles(0.3, 0.4),
        new Map([
          ['a', 0.5],
          ['b', 0.5],
        ]),
      ),
    ).toBe(true);
  });

  it('is false when one profile has a null cutoff', () => {
    expect(
      wouldSkip(
        profiles(0.3, 0.4),
        new Map<string, number | null>([
          ['a', 0.5],
          ['b', null],
        ]),
      ),
    ).toBe(false);
  });

  it('is false when a score or a cutoff is NaN: a missing score means pass', () => {
    const cutoffs = new Map([
      ['a', 0.5],
      ['b', 0.5],
    ]);
    expect(wouldSkip(profiles(0.3, NaN), cutoffs)).toBe(false);
    expect(
      wouldSkip(
        profiles(0.3, 0.4),
        new Map([
          ['a', 0.5],
          ['b', NaN],
        ]),
      ),
    ).toBe(false);
  });

  it('is false with no profiles or no cutoffs', () => {
    expect(wouldSkip(new Map(), new Map([['a', 0.5]]))).toBe(false);
    expect(wouldSkip(profiles(0.3, 0.4), new Map())).toBe(false);
  });
});
