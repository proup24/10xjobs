import { describe, expect, it } from 'vitest';
import { makeQueryClient } from './query-client';

describe('makeQueryClient', () => {
  it('retries a failed read once', () => {
    expect(makeQueryClient().getDefaultOptions().queries?.retry).toBe(1);
  });
});
