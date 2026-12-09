import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TransformersEmbedder } from './transformers.embedder';

const run = process.env.EMBED_MODEL_TEST === '1';

const cos = (a: number[], b: number[]) =>
  a.reduce((s, x, i) => s + x * b[i], 0);

// Downloads the model from Hugging Face, so it only runs on request.
describe.skipIf(!run)('TransformersEmbedder (real model)', () => {
  it('embeds passages and queries as unit vectors that rank by meaning', async () => {
    const cacheDir =
      process.env.EMBED_CACHE_DIR ??
      mkdtempSync(join(tmpdir(), 'xjobs-embed-'));
    const t0 = Date.now();
    const embedder = await TransformersEmbedder.load(
      'bge-small-en-v1.5',
      cacheDir,
    );
    const loadMs = Date.now() - t0;
    console.log(
      `load ${loadMs} ms, rss ${Math.round(process.memoryUsage().rss / 1e6)} MB`,
    );

    const [anchor, near, far] = await embedder.embedPassages([
      'Senior TypeScript engineer building AI agents',
      'LLM agent developer, Node.js',
      'Registered nurse, night shifts',
    ]);
    for (const v of [anchor, near, far]) {
      expect(v).toHaveLength(384);
      expect(Math.hypot(...v)).toBeCloseTo(1, 3);
    }
    expect(cos(anchor, near)).toBeGreaterThan(cos(anchor, far));

    const [q] = await embedder.embedQueries(['typescript ai engineer']);
    expect(q).toHaveLength(384);
    expect(Math.hypot(...q)).toBeCloseTo(1, 3);

    // 20 texts cross the batch size of 16.
    const many = await embedder.embedPassages(
      Array.from({ length: 20 }, (_, i) => `job ${i}`),
    );
    expect(many).toHaveLength(20);

    expect(embedder.countTokens('')).toBeLessThanOrEqual(2);
    console.log(
      `countTokens("hello world") = ${embedder.countTokens('hello world')}`,
    );
    console.log(`rss after ${Math.round(process.memoryUsage().rss / 1e6)} MB`);
  }, 300_000);
});
