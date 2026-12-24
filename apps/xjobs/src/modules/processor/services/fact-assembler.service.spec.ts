import { beforeAll, describe, expect, it } from 'vitest';
import type { ModelCallMeta, PostingInput } from '../models/types';
import type { Vocabulary } from '../repositories/vocab.repository';
import { scoreCase } from '../golden/score';
import type { GoldenCase } from '../golden/golden';
import type { ModelOutput } from '../schema';
import { MemoryVocabRepository } from '../testing/fakes';
import { DESCRIPTION, generatorOutput } from '../testing/generator-output';
import { FactAssembler } from './fact-assembler.service';

const meta: ModelCallMeta = {
  model: 'claude-sonnet-5-5',
  providerRequestId: null,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  costUsd: 0,
  latencyMs: 0,
};

const input: PostingInput = {
  jobId: 'j',
  title: null,
  description: DESCRIPTION,
  truncated: false,
};

const opening = (arrangements: string[], quote: string) => ({
  ...generatorOutput().openings[0],
  arrangements,
  quote,
});

describe('FactAssembler arrangement', () => {
  let vocabulary: Vocabulary;
  beforeAll(async () => {
    vocabulary = await new MemoryVocabRepository().snapshot();
  });
  const assemble = (openings: unknown[]) =>
    new FactAssembler().assemble(
      generatorOutput({ openings }) as unknown as ModelOutput,
      meta,
      input,
      vocabulary,
    );

  it('derives arrangement from the openings, not the model', () => {
    const out = assemble([
      opening(['remote'], 'remote in EMEA'),
      opening(['onsite'], 'Full-time'),
    ]);
    expect(out.doc.arrangement.value).toBe('onsite');
    expect(out.doc.arrangement.quote).toBe('Full-time');
  });

  it('uses the checked opening quote', () => {
    const out = assemble([
      opening(['remote'], 'remote in EMEA'),
      opening(['onsite'], 'Denver office'),
    ]);
    expect(out.doc.arrangement.value).toBe('onsite');
    expect(out.doc.arrangement.quote).toBe('');
    expect(out.doc.arrangement.confidence).toBe('unsure');
    expect(out.quoteFailures).toBe(1);
  });

  it('is what the eval scores', () => {
    const out = assemble([opening(['onsite'], 'Full-time')]);
    const c = {
      id: 'c',
      input: { title: null, description: DESCRIPTION },
      expected: {},
      drafted: { arrangement: { value: 'onsite', reviewed: true } },
    } as unknown as GoldenCase;
    expect(scoreCase(out.doc, c).facts.arrangement).toMatchObject({
      correct: 1,
      total: 1,
    });
  });
});
