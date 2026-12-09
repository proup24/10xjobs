import { describe, expect, it } from 'vitest';
import { FakeEmbedder } from './fake.embedder';

const dot = (a: number[], b: number[]) =>
  a.reduce((s, x, i) => s + x * b[i], 0);

describe('FakeEmbedder', () => {
  const fake = new FakeEmbedder();

  it('returns deterministic unit vectors of 384 numbers', async () => {
    const [a] = await fake.embedPassages(['Senior TypeScript engineer']);
    const [b] = await fake.embedPassages(['senior typescript ENGINEER']);
    expect(a).toHaveLength(384);
    expect(Math.hypot(...a)).toBeCloseTo(1, 6);
    expect(b).toEqual(a);
  });

  it('scores texts that share words higher', async () => {
    const [a, b, c] = await fake.embedPassages([
      'typescript engineer building agents',
      'agents engineer typescript',
      'registered nurse night shifts',
    ]);
    expect(dot(a, b)).toBeGreaterThan(dot(a, c));
  });

  it('gives an empty text a unit vector', async () => {
    const [v] = await fake.embedQueries(['']);
    expect(Math.hypot(...v)).toBeCloseTo(1, 6);
  });
});
