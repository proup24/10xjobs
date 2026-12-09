import { createHash } from 'node:crypto';
import type { Embedder } from '../embedder';
import type { ModelName } from '../models/models';

const DIMS = 384;

const words = (text: string) =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Tests only: texts that share words get vectors that point the same way. */
export class FakeEmbedder implements Embedder {
  constructor(readonly model: ModelName = 'bge-small-en-v1.5') {}

  countTokens(text: string): number {
    return words(text).length;
  }

  embedPassages(texts: string[]): Promise<number[][]> {
    return Promise.resolve(texts.map(embedText));
  }

  embedQueries(texts: string[]): Promise<number[][]> {
    return Promise.resolve(texts.map(embedText));
  }
}

function embedText(text: string): number[] {
  const v = new Array<number>(DIMS).fill(0);
  for (const w of words(text)) {
    const h = createHash('sha256').update(w).digest();
    v[h.readUInt16BE(0) % DIMS] += h[2] & 1 ? 1 : -1;
  }
  const norm = Math.hypot(...v);
  // A text with no words still has to be a unit vector.
  if (norm === 0) return v.map((_, i) => (i === 0 ? 1 : 0));
  return v.map((x) => x / norm);
}
