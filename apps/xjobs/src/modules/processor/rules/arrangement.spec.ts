import { describe, expect, it } from 'vitest';
import type { Opening } from '../schema';
import { deriveArrangement } from './arrangement';

const M = 'claude-sonnet-5-5';

const op = (
  arrangements: string[],
  quote: string,
  confidence: 'sure' | 'unsure' = 'sure',
): Opening => ({
  arrangements,
  places: [],
  scope: { kind: 'unstated', places: [], quote: '' },
  timezones: [],
  quote,
  confidence,
  decidedBy: 'generator',
});

describe('deriveArrangement', () => {
  it('takes the least flexible arrangement of one opening', () => {
    expect(
      deriveArrangement(
        [op(['remote', 'onsite'], 'Join us remotely or in one of our offices')],
        M,
      ).value,
    ).toBe('onsite');
    expect(deriveArrangement([op(['hybrid', 'remote'], 'q')], M).value).toBe(
      'hybrid',
    );
  });
  it('looks across openings and quotes the deciding one', () => {
    const f = deriveArrangement(
      [
        op(['remote'], 'Remote (US)'),
        op(['onsite', 'remote'], 'Denver office'),
      ],
      M,
    );
    expect(f).toMatchObject({
      value: 'onsite',
      quote: 'Denver office',
      decidedBy: 'generator',
      model: M,
      score: null,
    });
  });
  it('ignores unstated next to a stated arrangement', () => {
    expect(
      deriveArrangement([op(['unstated'], 'a'), op(['remote'], 'b')], M).value,
    ).toBe('remote');
    expect(deriveArrangement([op(['unstated', 'remote'], 'b')], M).value).toBe(
      'remote',
    );
  });
  it('is unstated, sure, with no quote when no opening states one', () => {
    expect(
      deriveArrangement([op(['unstated'], 'Location: Lyon')], M),
    ).toMatchObject({ value: 'unstated', quote: '', confidence: 'sure' });
  });
  it("carries the deciding opening's confidence", () => {
    expect(
      deriveArrangement([op(['hybrid'], 'q', 'unsure')], M).confidence,
    ).toBe('unsure');
  });
});
