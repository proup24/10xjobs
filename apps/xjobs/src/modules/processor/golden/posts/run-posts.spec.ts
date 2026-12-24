import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PostDetail } from '../../../ingest/normalize/record';
import type { ProcessorConfig } from '../../config/processor.config';
import {
  ProviderUnavailableError,
  TransientModelError,
  UsageLimitError,
} from '../../models/errors';
import type { ModelCallMeta } from '../../models/types';
import { fixtureHiringPost } from '../../schema/fixture-post.testing';
import type {
  PostDocument,
  PostModelOutput,
} from '../../schema/post-extraction';
import type { AttemptLog } from '../../services/attempt-log';
import { ExtractionFailed } from '../../services/extraction-pipeline.service';
import { FactAssembler } from '../../services/fact-assembler.service';
import { GenerationService } from '../../services/generation.service';
import { PostAssembler } from '../../services/post-assembler.service';
import { PostPipeline } from '../../services/post-pipeline.service';
import { ProcessorGuard } from '../../services/processor-guard.service';
import {
  FakeExtractionModel,
  MemoryProcessorRepository,
  MemoryVocabRepository,
} from '../../testing/fakes';
import type { PostGoldenCase, PostGoldenRole } from './golden-posts';
import type { RoleKindRead } from './role-kind-retry';
import {
  postCasesReportFile,
  postReportFile,
  runPostEval,
  postRunPasses,
  subsetRunOk,
} from './run-posts';
import { summarizePosts } from './score-posts';

const EXT = 'anthropic/claude-opus-5.5';
const config: ProcessorConfig = {
  extractionModel: EXT,
  concurrency: 1,
  maxAttempts: 3,
  claimTimeoutMs: 900_000,
  dailyBudgetUsd: 0,
  weeklyStopAt: 0.85,
  generationTries: 2,
};

const source = (id: string, text: string): PostDetail =>
  ({
    id,
    url: `https://www.linkedin.com/posts/${id}`,
    author: null,
    text,
    truncated: false,
    attachedUrls: [],
    postedAt: null,
    original: null,
    links: { emails: [], linkedinJobIds: [], atsPostings: [], other: [] },
  }) as unknown as PostDetail;

const goldenCase = (id: string): PostGoldenCase => ({
  rawItemId: `raw-${id}`,
  sources: [source(id, `Some thoughts on careers, post ${id}.`)],
  verdict: {
    value: 'not_hiring',
    reason: 'advice_or_commentary',
    reviewed: true,
  },
  roles: [],
  note: null,
});

const notHiring: PostModelOutput = {
  verdict: {
    value: 'not_hiring',
    reason: 'advice_or_commentary',
    quote: 'Some thoughts on careers',
    confidence: 'sure',
  },
  roles: [],
};

describe('runPostEval', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'debug', 'error'] as const)
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  async function run(
    respond: ConstructorParameters<typeof FakeExtractionModel>[0],
    cases = ['1', '2', '3'].map(goldenCase),
    only?: number[],
  ) {
    const model = new FakeExtractionModel(respond, EXT);
    const repo = new MemoryProcessorRepository();
    const guard = new ProcessorGuard(repo, config);
    const result = await runPostEval({
      cases,
      pipeline: new PostPipeline(
        new GenerationService(model, new FactAssembler(), config),
        new PostAssembler(new FactAssembler()),
      ),
      guard,
      vocabulary: await new MemoryVocabRepository().snapshot(),
      concurrency: 1,
      only,
    });
    return { result, model, repo };
  }

  it('scores every case in memory, with its calls and cost', async () => {
    const { result, repo } = await run(() => notHiring);

    expect(result.scores.map((s) => [s.index, s.got?.value])).toEqual([
      [0, 'not_hiring'],
      [1, 'not_hiring'],
      [2, 'not_hiring'],
    ]);
    expect(result.scores[0]).toMatchObject({
      generatorCalls: 1,
      costUsd: 0.01,
    });
    expect(result.notRun).toEqual([]);
    expect(result.limitStop).toBeNull();
    // Nothing written anywhere: no attempts, no extractions.
    expect(repo.attempts).toEqual([]);
    expect(repo.extractions).toEqual([]);
  });

  it('runs only the selected cases and keeps their original indices', async () => {
    const { result, model } = await run(
      () => notHiring,
      ['1', '2', '3', '4'].map(goldenCase),
      [3, 1],
    );

    expect(result.scores.map((s) => [s.index, s.rawItemId])).toEqual([
      [1, 'raw-2'],
      [3, 'raw-4'],
    ]);
    expect(model.calls).toHaveLength(2);
    expect(result.notRun).toEqual([]);
  });

  it('hands each score and its extracted document to onScore', async () => {
    const docs: [number | null, string | undefined][] = [];
    const model = new FakeExtractionModel(() => notHiring, EXT);
    const guard = new ProcessorGuard(new MemoryProcessorRepository(), config);
    await runPostEval({
      cases: ['1', '2'].map(goldenCase),
      pipeline: new PostPipeline(
        new GenerationService(model, new FactAssembler(), config),
        new PostAssembler(new FactAssembler()),
      ),
      guard,
      vocabulary: await new MemoryVocabRepository().snapshot(),
      concurrency: 1,
      only: [1],
      onScore: (s, doc) => docs.push([s.index, doc?.verdict.quote]),
    });

    expect(docs).toEqual([[1, 'Some thoughts on careers']]);
  });

  it('scores a generation that never validates as failed', async () => {
    const { result } = await run(() => ({
      ...notHiring,
      verdict: { ...notHiring.verdict, quote: 'not in the post' },
    }));

    expect(result.scores[0].failed).toEqual([
      'verdict.quote: not found in the post',
    ]);
    expect(result.scores[0].generatorCalls).toBe(2);
  });

  it('retries a transient failure', async () => {
    let n = 0;
    const { result } = await run(() => {
      if (n++ === 0) throw new TransientModelError('timeout');
      return notHiring;
    });

    expect(result.scores[0].got?.value).toBe('not_hiring');
    expect(result.scores).toHaveLength(3);
  });

  it('stops on a usage limit and lists the cases not run', async () => {
    let n = 0;
    const { result, model } = await run(() => {
      if (n++ === 1)
        throw new UsageLimitError('claude usage limit reached', null);
      return notHiring;
    });

    expect(result.scores.map((s) => s.index)).toEqual([0]);
    expect(result.notRun).toEqual([1, 2]);
    expect(result.limitStop?.reason).toBe('usage_limit');
    expect(model.calls).toHaveLength(2);
  });

  it('stops with the limit from the error itself', async () => {
    const resetsAt = new Date(Date.now() + 3_600_000);
    const { result } = await run(() => {
      throw new UsageLimitError('claude usage limit reached', {
        resetsAt,
      } as never);
    });

    expect(result.limitStop).toEqual({
      reason: 'usage_limit',
      until: resetsAt,
      detail: 'claude usage limit reached',
    });
    expect(result.notRun).toEqual([0, 1, 2]);
  });

  it('stops when the provider is unavailable', async () => {
    let n = 0;
    const { result, model } = await run(() => {
      if (n++ === 1) throw new ProviderUnavailableError('claude could not run');
      return notHiring;
    });

    expect(result.scores.map((s) => s.index)).toEqual([0]);
    expect(result.notRun).toEqual([1, 2]);
    expect(result.limitStop).toMatchObject({
      reason: 'auth',
      detail: 'claude could not run',
    });
    expect(model.calls).toHaveLength(2);
  });

  it('fails the run on a failed generation or a case not run', async () => {
    const passing = { pass: true };
    const ok = await run(() => notHiring);
    expect(postRunPasses(passing, ok.result)).toBe(true);
    expect(postRunPasses({ pass: false }, ok.result)).toBe(false);
    expect(postRunPasses(passing, { ...ok.result, notRun: [3] })).toBe(false);

    const failed = await run(() => ({
      ...notHiring,
      verdict: { ...notHiring.verdict, quote: 'not in the post' },
    }));
    expect(postRunPasses(passing, failed.result)).toBe(false);
  });
});

describe('subset report', () => {
  it('writes to a separate file so a partial run keeps the full report', () => {
    expect(postCasesReportFile(EXT)).toMatch(
      /posts[\\/]last-report\.anthropic-claude-opus-5-5\.cases\.json$/,
    );
    expect(postCasesReportFile(EXT)).not.toBe(postReportFile(EXT));
  });

  it('exits 0 unless a case failed to generate or the run stopped', () => {
    const ok = { scores: [{ failed: null }], notRun: [] };
    expect(subsetRunOk(ok)).toBe(true);
    expect(subsetRunOk({ ...ok, scores: [{ failed: ['x'] }] })).toBe(false);
    expect(subsetRunOk({ ...ok, notRun: [4] })).toBe(false);
  });
});

describe('role-kind retries', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'debug', 'error'] as const)
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  const checkedRole = (title: string): PostGoldenRole => ({
    title,
    applyKinds: [],
    contactEmail: null,
    // fixtureDocument() reads role 0 as 'backend'.
    facts: { roleKind: 'backend' },
    reviewed: true,
    roleKindCheck: true,
  });

  const hiringCase = (
    id: string,
    titles = ['Backend Engineer'],
  ): PostGoldenCase => ({
    rawItemId: `raw-${id}`,
    sources: [source(id, `We are hiring, post ${id}.`)],
    verdict: { value: 'hiring', reason: 'hiring', reviewed: true },
    roles: titles.map(checkedRole),
    note: null,
  });

  /** The fixture post with role 0's kind (and role 1's, default 'backend') set. */
  function post(kinds: string | [string, string]): PostDocument {
    const [k0, k1] = typeof kinds === 'string' ? [kinds, 'backend'] : kinds;
    const doc = fixtureHiringPost();
    doc.roles = doc.roles.map((r, i) => ({
      ...r,
      facts: {
        ...r.facts,
        position: {
          ...r.facts.position,
          value: { ...r.facts.position.value!, roleKind: i === 0 ? k0 : k1 },
        },
      },
    })) as PostDocument['roles'];
    return doc;
  }

  const meta = (costUsd: number): ModelCallMeta => ({
    model: 'm',
    providerRequestId: null,
    inputTokens: 1,
    outputTokens: 1,
    cachedInputTokens: 0,
    costUsd,
    latencyMs: 1,
  });

  type Read = string | [string, string] | Error;

  /**
   * A stub pipeline: each case index answers its reads in order (the last one
   * repeats). Every call logs one generation costing $0.01 before answering.
   */
  function stub(reads: Record<number, Read[]>) {
    const calls = new Map<number, number>();
    const run = vi.fn(
      async (_post: unknown, _vocab: unknown, log: AttemptLog) => {
        const index = Number(/golden-post-(\d+)/.exec(log.label)?.[1]);
        const n = calls.get(index) ?? 0;
        calls.set(index, n + 1);
        log.ok('generation', 'm', meta(0.01));
        const list = reads[index] ?? ['backend'];
        const r = list[Math.min(n, list.length - 1)];
        if (r instanceof Error) throw r;
        return { doc: post(r) };
      },
    );
    return {
      pipeline: { run } as unknown as PostPipeline,
      run,
      callsOf: (index: number) => calls.get(index) ?? 0,
    };
  }

  async function runRetries(
    pipeline: PostPipeline,
    cases: PostGoldenCase[],
    opts: {
      concurrency?: number;
      retryRoleKind?: boolean;
      onRetryRead?: (
        index: number,
        read: 2 | 3,
        results: (RoleKindRead & { caseId: string })[],
      ) => void;
    } = {},
  ) {
    const guard = new ProcessorGuard(new MemoryProcessorRepository(), config);
    return runPostEval({
      cases,
      pipeline,
      guard,
      vocabulary: await new MemoryVocabRepository().snapshot(),
      concurrency: opts.concurrency ?? 1,
      retryRoleKind: opts.retryRoleKind ?? true,
      onRetryRead: opts.onRetryRead,
    });
  }

  it('does not retry a checked role right on its first read', async () => {
    const s = stub({});
    const result = await runRetries(
      s.pipeline,
      ['1', '2'].map((id) => hiringCase(id)),
    );

    expect(s.run).toHaveBeenCalledTimes(2);
    expect(result.retries).toEqual([]);
    expect(result.retryCost).toEqual({
      reads: 0,
      generatorCalls: 0,
      costUsd: 0,
    });
  });

  it('retries a missed role twice and passes it when both retries are right', async () => {
    const s = stub({ 0: ['tech_lead', 'backend', 'backend'] });
    const result = await runRetries(s.pipeline, [hiringCase('1')]);

    expect(s.run).toHaveBeenCalledTimes(3);
    expect(result.retries).toEqual([
      {
        index: 0,
        caseId: '0:backend-engineer',
        want: 'backend',
        reads: [
          {
            read: 1,
            got: 'tech_lead',
            confidence: 'sure',
            pass: false,
            failed: null,
          },
          {
            read: 2,
            got: 'backend',
            confidence: 'sure',
            pass: true,
            failed: null,
          },
          {
            read: 3,
            got: 'backend',
            confidence: 'sure',
            pass: true,
            failed: null,
          },
        ],
        notRun: false,
        pass: true,
      },
    ]);
    // Only the first read is scored, with only its own calls and cost.
    expect(result.scores).toHaveLength(1);
    expect(result.scores[0]).toMatchObject({ generatorCalls: 1 });
    expect(result.scores[0].costUsd).toBeCloseTo(0.01);
    expect(result.scores[0].roleFacts[0].roleKindCheck).toMatchObject({
      pass: false,
      got: 'tech_lead',
    });
    expect(result.retryCost.reads).toBe(2);
    expect(result.retryCost.generatorCalls).toBe(2);
    expect(result.retryCost.costUsd).toBeCloseTo(0.02);
    expect(result.notRun).toEqual([]);
  });

  it('stops after retry 1 when it is wrong', async () => {
    const s = stub({ 0: ['tech_lead', 'tech_lead'] });
    const result = await runRetries(s.pipeline, [hiringCase('1')]);

    expect(s.run).toHaveBeenCalledTimes(2);
    expect(result.retries[0].pass).toBe(false);
    expect(result.retries[0].notRun).toBe(false);
    expect(result.retries[0].reads.map((r) => [r.read, r.pass])).toEqual([
      [1, false],
      [2, false],
    ]);
    expect(result.retryCost.reads).toBe(1);
  });

  it('fails when retry 2 is wrong', async () => {
    const s = stub({ 0: ['tech_lead', 'backend', 'tech_lead'] });
    const result = await runRetries(s.pipeline, [hiringCase('1')]);

    expect(s.run).toHaveBeenCalledTimes(3);
    expect(result.retries[0]).toMatchObject({ pass: false, notRun: false });
    expect(result.retries[0].reads.map((r) => [r.read, r.pass])).toEqual([
      [1, false],
      [2, true],
      [3, false],
    ]);
  });

  it('retries only the roles that missed, and runs retry 2 only for those still passing', async () => {
    const titles = ['Backend Engineer', 'Senior Backend Engineer'];
    const s = stub({
      0: [['tech_lead', 'backend'], ['backend', 'tech_lead'], 'backend'],
      1: [
        ['tech_lead', 'tech_lead'],
        ['backend', 'tech_lead'],
        ['backend', 'backend'],
      ],
    });
    const retryReads: [number, number, string[]][] = [];
    const result = await runRetries(
      s.pipeline,
      [hiringCase('1', titles), hiringCase('2', titles)],
      {
        onRetryRead: (index, read, results) =>
          retryReads.push([index, read, results.map((r) => r.caseId)]),
      },
    );

    expect(s.callsOf(0)).toBe(3);
    expect(s.callsOf(1)).toBe(3);
    expect(retryReads).toEqual([
      [0, 2, ['0:backend-engineer']],
      [0, 3, ['0:backend-engineer']],
      [1, 2, ['1:backend-engineer', '1:senior-backend-engineer']],
      [1, 3, ['1:backend-engineer']],
    ]);
    expect(
      result.retries.map((r) => [r.caseId, r.reads.length, r.pass]),
    ).toEqual([
      // Role 1 read wrong on retry 1 of case 0, but it was never retried.
      ['0:backend-engineer', 3, true],
      ['1:backend-engineer', 3, true],
      ['1:senior-backend-engineer', 2, false],
    ]);
    expect(result.retryCost.reads).toBe(4);
  });

  it('runs a retry queued for the last post after the queue is empty', async () => {
    const s = stub({ 2: ['tech_lead', 'backend', 'backend'] });
    const result = await runRetries(
      s.pipeline,
      ['1', '2', '3'].map((id) => hiringCase(id)),
      { concurrency: 4 },
    );

    expect(s.run).toHaveBeenCalledTimes(5);
    expect(result.retries).toHaveLength(1);
    expect(result.retries[0]).toMatchObject({
      index: 2,
      pass: true,
      notRun: false,
    });
    expect(result.scores.map((sc) => sc.index)).toEqual([0, 1, 2]);
  });

  it('counts a failed retry generation as a wrong read', async () => {
    const s = stub({
      0: [
        'tech_lead',
        new ExtractionFailed(['verdict.quote: not found in the post']),
      ],
    });
    const result = await runRetries(s.pipeline, [hiringCase('1')]);

    expect(s.run).toHaveBeenCalledTimes(2);
    expect(result.retries[0].pass).toBe(false);
    expect(result.retries[0].reads[1]).toEqual({
      read: 2,
      got: null,
      confidence: null,
      pass: false,
      failed: ['verdict.quote: not found in the post'],
    });
    // A failed retry never fails the scored first read.
    expect(result.scores[0].failed).toBeNull();
  });

  it('marks a retry stopped by a usage limit as not run, and keeps the case out of notRun', async () => {
    const limit = () => new UsageLimitError('claude usage limit reached', null);
    const alone = stub({ 0: ['tech_lead', limit()] });
    const single = await runRetries(alone.pipeline, [hiringCase('1')]);

    expect(single.notRun).toEqual([]);
    expect(single.retries[0]).toMatchObject({ notRun: true, pass: false });
    expect(single.retries[0].reads).toHaveLength(1);
    expect(single.limitStop?.reason).toBe('usage_limit');
    expect(single.scores.map((sc) => sc.index)).toEqual([0]);
    expect(single.retryCost.reads).toBe(0);

    // The retry runs before the later first reads; they are listed, not it.
    const s = stub({ 0: ['tech_lead', limit()] });
    const result = await runRetries(
      s.pipeline,
      ['1', '2', '3'].map((id) => hiringCase(id)),
    );

    expect(s.run).toHaveBeenCalledTimes(2);
    expect(result.notRun).toEqual([1, 2]);
    expect(result.retries[0]).toMatchObject({ notRun: true, pass: false });
    expect(result.limitStop?.reason).toBe('usage_limit');
  });

  it('fails the run when a retry was stopped', async () => {
    const limit = () => new UsageLimitError('claude usage limit reached', null);
    const s = stub({ 0: ['tech_lead', limit()] });
    const r = await runRetries(s.pipeline, [hiringCase('1')]);
    const report = summarizePosts(r.scores, r.retries);

    expect(report.roleFacts.roleKindCheck.failed).toHaveLength(1);
    expect(report.roleFacts.pass).toBe(false);
    expect(postRunPasses(report, r)).toBe(false);
  });

  it('retries a transient failure inside a retry read', async () => {
    const s = stub({
      0: [
        'tech_lead',
        new TransientModelError('timeout'),
        'backend',
        'backend',
      ],
    });
    const result = await runRetries(s.pipeline, [hiringCase('1')]);

    expect(s.run).toHaveBeenCalledTimes(4);
    expect(result.retries[0]).toMatchObject({ pass: true, notRun: false });
    expect(result.retries[0].reads.map((r) => r.read)).toEqual([1, 2, 3]);
    // The transient try's call counts toward the retry cost, not the score.
    expect(result.retryCost.reads).toBe(2);
    expect(result.retryCost.generatorCalls).toBe(3);
    expect(result.scores[0].generatorCalls).toBe(1);
  });

  it('never retries with retryRoleKind off', async () => {
    const s = stub({ 0: ['tech_lead', 'backend', 'backend'] });
    const result = await runRetries(s.pipeline, [hiringCase('1')], {
      retryRoleKind: false,
    });

    expect(s.run).toHaveBeenCalledTimes(1);
    expect(result.retries).toEqual([]);
    expect(result.retryCost).toEqual({
      reads: 0,
      generatorCalls: 0,
      costUsd: 0,
    });
    expect(result.scores[0].roleFacts[0].roleKindCheck?.pass).toBe(false);
  });
});
