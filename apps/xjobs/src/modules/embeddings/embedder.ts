import type { ModelName } from './models/models';

export interface Embedder {
  readonly model: ModelName;
  /** Tokens of the model's own tokenizer. */
  countTokens(text: string): number;
  /** Unit vectors of 384 numbers, one per text, in order. */
  embedPassages(texts: string[]): Promise<number[][]>;
  embedQueries(texts: string[]): Promise<number[][]>;
}
