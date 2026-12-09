export const EMBED_CONFIG = {
  /** A chunk's size, header included, counted with the model's own tokenizer. */
  chunkTokens: 300,
  /** Tokens shared by consecutive chunks of one description. */
  overlapTokens: 50,
  /** The latest qualified or review matches per profile that make its history. */
  historyPerProfile: 200,
  /** Under this many history jobs a profile has no cutoff. */
  minHistory: 20,
  /** The cutoff is the lowest history score minus this. */
  margin: 0.05,
  /** Retention and report window. */
  windowDays: 30,
  sweepEveryMs: 60_000,
  sweepLimit: 200,
  retentionEveryMs: 86_400_000,
} as const;
