import { join } from 'node:path';
import {
  ProviderUnavailableError,
  TransientModelError,
  UsageLimitError,
} from '../../models/errors';
import type { Vocabulary } from '../../repositories/vocab.repository';
import { buildPostInput } from '../../rules/post-input';
import { AttemptLog } from '../../services/attempt-log';
import { ExtractionFailed } from '../../services/extraction-pipeline.service';
import type { PostPipeline } from '../../services/post-pipeline.service';
import {
  type PauseState,
  PROVIDER_PAUSE_MS,
  type ProcessorGuard,
  USAGE_LIMIT_FALLBACK_MS,
} from '../../services/processor-guard.service';
import { callStats, reportFileName } from '../score';
import type { PostDocument } from '../../schema/post-extraction';
import type { PostGoldenCase } from './golden-posts';
import {
  type RoleKindRead,
  type RoleKindRetry,
  missedChecks,
  readOf,
  retryPasses,
} from './role-kind-retry';
import {
  type PostEvalReport,
  type PostResult,
  type PostScore,
  scorePost,
} from './score-posts';

/** Where `processor:eval -- --posts` writes the report of a run with `generator`. */
export const postReportFile = (generator: string): string =>
  join(__dirname, reportFileName(generator));

/** Where a `--case` run writes its report, so a partial run never overwrites the full one. */
export const postCasesReportFile = (generator: string): string =>
  postReportFile(generator).replace(/\.json$/, '.cases.json');

export interface PostEvalRun {
  scores: PostScore[];
  /** Case indices not run because a usage limit, the weekly reserve or the provider stopped the run. */
  notRun: number[];
  /** Why the run stopped; reason `auth` when the provider was unavailable. */
  limitStop: PauseState | null;
  /** Each checked role a first read missed, with its retry reads; sorted by index then caseId; [] when `retryRoleKind` is off. */
  retries: RoleKindRetry[];
  /** What the retry reads that ran cost; never part of a `PostScore`. */
  retryCost: { reads: number; generatorCalls: number; costUsd: number };
}

/** One read of one post: the first (scored), or a retry of the roles in `caseIds`. */
interface QueueItem {
  c: PostGoldenCase;
  index: number;
  read: 1 | 2 | 3;
  /** The checked roles a retry re-reads; [] for a first read. */
  caseIds: string[];
}

const STOP_REASONS = new Set(['usage_limit', 'weekly_reserve', 'auth']);

/** The run passes only when the bars hold, every case generated and none was left unrun. */
export const postRunPasses = (
  report: Pick<PostEvalReport, 'pass'>,
  run: Pick<PostEvalRun, 'scores' | 'notRun'>,
): boolean =>
  report.pass &&
  run.notRun.length === 0 &&
  run.scores.every((s) => s.failed === null);

/** A subset run has no bars; it is fine when every case generated and nothing stopped it. */
export const subsetRunOk = (
  run: Pick<PostEvalRun, 'notRun'> & { scores: Pick<PostScore, 'failed'>[] },
): boolean =>
  run.notRun.length === 0 && run.scores.every((s) => s.failed === null);

/**
 * Runs every post case (or only those at the `only` indices; scores keep the
 * case's index in `cases`) through the pipeline in memory: no repository, no
 * database, nothing saved. A transient failure is retried up to `maxTries`;
 * a usage limit (or the weekly reserve the model's limits report to `guard`)
 * or an unavailable provider stops the run, and the cases left are listed, not scored. Every try's
 * calls count toward the case's calls and cost.
 *
 * With `retryRoleKind`, a post whose first read missed a checked role kind is
 * read again, up to `ROLE_KIND_RETRIES` more times, for the roles that missed
 * (read 3 only for those read 2 got right). Retry reads share the workers,
 * `maxTries` and the limit stop; they go to the front of the queue so a post's
 * reads finish close together. Only first reads are scored: retry reads land
 * in `retries` and their calls in `retryCost`. A limit stop lists only first
 * reads in `notRun`; every retry left unfinished is marked `notRun` and fails.
 */
export async function runPostEval(options: {
  cases: PostGoldenCase[];
  pipeline: PostPipeline;
  guard: ProcessorGuard;
  vocabulary: Vocabulary;
  concurrency?: number;
  maxTries?: number;
  /** 0-based indices into `cases` to run; every case when omitted. */
  only?: readonly number[];
  /** Called per scored case, with the extracted document (null when it failed). */
  onScore?: (score: PostScore, doc: PostDocument | null) => void;
  /** Re-read posts whose checked role kind missed (full runs only); default false. */
  retryRoleKind?: boolean;
  /** Called per retry read, with that read's result for each role it re-checked. */
  onRetryRead?: (
    index: number,
    read: 2 | 3,
    results: (RoleKindRead & { caseId: string })[],
  ) => void;
}): Promise<PostEvalRun> {
  const { cases, pipeline, guard, vocabulary } = options;
  const maxTries = options.maxTries ?? 3;
  const scores: PostScore[] = [];
  const notRun: number[] = [];
  let limitStop: PauseState | null = null;
  const retries: RoleKindRetry[] = [];
  /** Retries still waiting for a read; whatever is left at the end was stopped. */
  const unfinished = new Set<RoleKindRetry>();
  const retryCost = { reads: 0, generatorCalls: 0, costUsd: 0 };
  const queue: QueueItem[] = cases
    .map((c, index): QueueItem => ({ c, index, read: 1, caseIds: [] }))
    .filter(
      ({ index }) => options.only === undefined || options.only.includes(index),
    );

  const limitPause = (): PauseState | null => {
    const pause = guard.pauseState();
    return pause && STOP_REASONS.has(pause.reason) ? pause : null;
  };
  const stop = (item: QueueItem, pause: PauseState): void => {
    limitStop ??= pause;
    // Retries left stay in `unfinished` and are marked not run at the end.
    for (const q of [item, ...queue.splice(0)])
      if (q.read === 1) notRun.push(q.index);
  };

  const record = (score: PostScore, doc: PostDocument | null): void => {
    scores.push(score);
    options.onScore?.(score, doc);
  };

  /** Reads one post, with transient tries; null when a limit stopped the run. */
  const readPost = async (
    item: QueueItem,
  ): Promise<{
    result: PostResult;
    doc: PostDocument | null;
    calls: { generatorCalls: number; costUsd: number };
  } | null> => {
    const { c, index } = item;
    const post = buildPostInput({
      id: `golden-post-${index}`,
      closed: false,
      title: null,
      descriptionText: null,
      kind: 'post',
      postSources: c.sources,
    });
    const logs: AttemptLog[] = [];
    for (let attempt = 1; ; attempt++) {
      const log = new AttemptLog(`golden-post-${index}`, { docType: 'post' });
      logs.push(log);
      const calls = () => callStats(logs.flatMap((l) => l.entries()));
      try {
        const assembled = await pipeline.run(post, vocabulary, log);
        return { result: assembled, doc: assembled.doc, calls: calls() };
      } catch (error) {
        // Not a quality failure: the subscription or the provider stopped the run.
        if (error instanceof UsageLimitError) {
          const resetsAt = error.limit?.resetsAt ?? null;
          guard.pauseForUsageLimit(resetsAt, error.message);
          const now = Date.now();
          stop(item, {
            reason: 'usage_limit',
            until:
              resetsAt && resetsAt.getTime() > now
                ? resetsAt
                : new Date(now + USAGE_LIMIT_FALLBACK_MS),
            detail: error.message,
          });
          return null;
        }
        if (error instanceof ProviderUnavailableError) {
          guard.pause(error);
          stop(item, {
            reason: 'auth',
            until: new Date(Date.now() + PROVIDER_PAUSE_MS),
            detail: error.message,
          });
          return null;
        }
        if (error instanceof TransientModelError && attempt < maxTries)
          continue;
        const failed =
          error instanceof ExtractionFailed
            ? error.errors
            : [error instanceof Error ? error.message : String(error)];
        return { result: { failed }, doc: null, calls: calls() };
      }
    }
  };

  const retryOf = (index: number, caseId: string): RoleKindRetry | undefined =>
    retries.find((r) => r.index === index && r.caseId === caseId);

  /** After a first read: one retry per missed checked role, read 2 queued first. */
  const scheduleRetries = (item: QueueItem, score: PostScore): void => {
    const missed = missedChecks(score);
    if (!options.retryRoleKind || missed.length === 0) return;
    for (const m of missed) {
      const retry: RoleKindRetry = {
        index: item.index,
        caseId: m.caseId,
        want: m.want,
        reads: [readOf(score, m.caseId, 1)],
        notRun: false,
        pass: false,
      };
      retries.push(retry);
      unfinished.add(retry);
    }
    // A run already stopped queues nothing more; the retries end up not run.
    if (limitStop) return;
    queue.unshift({
      c: item.c,
      index: item.index,
      read: 2,
      caseIds: missed.map((m) => m.caseId),
    });
  };

  /** After a retry read: record it per role, then queue read 3 for the roles read 2 got right. */
  const recordRetry = (
    item: QueueItem,
    read: 2 | 3,
    score: PostScore,
  ): void => {
    const results = item.caseIds.map((caseId) => ({
      caseId,
      ...readOf(score, caseId, read),
    }));
    options.onRetryRead?.(item.index, read, results);
    const again: string[] = [];
    for (const { caseId, ...result } of results) {
      const retry = retryOf(item.index, caseId);
      if (!retry) continue; // never: read 2 and 3 carry only roles scheduleRetries made
      retry.reads.push(result);
      if (read === 2 && result.pass) again.push(caseId);
      else unfinished.delete(retry);
    }
    if (again.length && !limitStop)
      queue.unshift({ c: item.c, index: item.index, read: 3, caseIds: again });
  };

  const runOne = async (item: QueueItem): Promise<void> => {
    const outcome = await readPost(item);
    if (!outcome) return;
    const score = scorePost(item.c, outcome.result, {
      index: item.index,
      ...outcome.calls,
    });
    if (item.read === 1) {
      record(score, outcome.doc);
      scheduleRetries(item, score);
      return;
    }
    retryCost.reads++;
    retryCost.generatorCalls += outcome.calls.generatorCalls;
    retryCost.costUsd += outcome.calls.costUsd;
    recordRetry(item, item.read, score);
  };

  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const pause = limitPause();
      if (pause) {
        stop(next, pause);
        return;
      }
      await runOne(next);
    }
  };
  await Promise.all(Array.from({ length: options.concurrency ?? 4 }, worker));
  scores.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  notRun.sort((a, b) => a - b);
  for (const retry of retries) {
    if (unfinished.has(retry)) retry.notRun = true;
    retry.pass = retryPasses(retry);
  }
  retries.sort((a, b) =>
    a.index !== b.index
      ? a.index - b.index
      : a.caseId < b.caseId
        ? -1
        : a.caseId > b.caseId
          ? 1
          : 0,
  );
  return { scores, notRun, limitStop, retries, retryCost };
}
