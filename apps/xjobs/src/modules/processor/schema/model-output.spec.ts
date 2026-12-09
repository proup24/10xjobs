import { describe, expect, it } from 'vitest';
import { seedOptions } from '../rules/options.testing';
import { buildModelOutput } from './model-output';

const OPTIONS = seedOptions();

describe('buildModelOutput placeStrictness', () => {
  it('a listing opening cannot be implied', () => {
    const s = buildModelOutput(OPTIONS);
    expect(s.shape.openings.element.shape.placeStrictness.options).toEqual([
      'limit',
      'label',
      'mention',
      'unstated',
    ]);
  });

  it('a post opening can be implied', () => {
    const s = buildModelOutput(OPTIONS, { impliedPlaces: true });
    expect(s.shape.openings.element.shape.placeStrictness.options).toContain(
      'implied',
    );
  });
});
