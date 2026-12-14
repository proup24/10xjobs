import { Injectable } from '@nestjs/common';
import { Channel } from 'src/common/enums';
import type {
  LinkedinJobBoardRunConfig,
  SegmentResult,
  SegmentSearch,
} from '../types/collector';
import { reachedChargeCap } from '../utils/collected-job';
import { oneSearchInput } from '../utils/linkedin-board-run';
import {
  ApifyActorProvider,
  type ApifyRunResult,
} from './apify/apify.provider';
import {
  harvestGroupKey,
  type HarvestJobSearchInput,
  linkedinBoardKeyword,
  toHarvestJobSearchInput,
} from './mappers/linkedin-job-board.mapper';

/**
 * Apify trigger for the LinkedIn job board: one actor run per search. Segments
 * group builders by their search (`harvestGroupKey`: place and work type,
 * every experience level merged into one search), so a segment runs one
 * search and every item the run returns belongs to every member. The input
 * never depends on the segment's window: the actor is asked for the past 24 hours.
 * Nothing is matched by text, and the run's `maxItems` and charge cap bound
 * that one search alone.
 */
@Injectable()
export class LinkedinJobBoardCollector {
  /** The actor and its limits; fixed for every run of this collector. */
  static readonly config: Readonly<LinkedinJobBoardRunConfig> = {
    actor: 'harvestapi/linkedin-job-search',
    // 1,000 rows at $0.001 plus the $0.001 start, with margin; the cap only
    // stops a runaway run.
    maxRunChargeUsd: 1.1,
    maxRowsPerSearch: 1000,
    // harvestapi returned about 1.6 rows a second on 2026-12-10, so 1,000
    // rows take about 10 minutes. The 300-second default aborted every run
    // over about 450 rows, which Apify still charged, and none of its rows
    // were kept.
    waitSecs: 900,
  };

  readonly channel = Channel.LINKEDIN_JOB_BOARD;
  constructor(private readonly actor: ApifyActorProvider) {}

  /** The actor input, built before any Apify call (see {@link oneSearchInput}). */
  private input(segment: SegmentSearch, rows: number): HarvestJobSearchInput {
    return oneSearchInput(
      segment,
      (first) =>
        toHarvestJobSearchInput(
          linkedinBoardKeyword(segment.queries),
          first.params,
          rows,
        ),
      harvestGroupKey,
    );
  }

  /** The actor and the input `collect` sends for the segment; throws like `input`. */
  inputFor(segment: SegmentSearch): {
    actor: string;
    input: Record<string, unknown>;
  } {
    const config = LinkedinJobBoardCollector.config;
    return {
      actor: config.actor,
      input: { ...this.input(segment, config.maxRowsPerSearch) },
    };
  }

  async collect(segment: SegmentSearch): Promise<SegmentResult> {
    const config = LinkedinJobBoardCollector.config;
    const maxChargeUsd = config.maxRunChargeUsd;
    // Throws for a place with no geoId; that failure must reach the caller.
    const { input } = this.inputFor(segment);
    const run = await this.actor.run(config.actor, input, {
      maxChargeUsd,
      waitSecs: config.waitSecs,
    });
    return this.resultFrom(segment, run);
  }

  /**
   * The segment's result from a finished run's items: what `collect` returns
   * after the run, and what `db:recover-run` builds from a failed run's
   * dataset, so both attribute items the same way.
   */
  resultFrom(
    segment: SegmentSearch,
    run: Pick<ApifyRunResult, 'items' | 'costUsd' | 'runId' | 'statusMessage'>,
  ): SegmentResult {
    const config = LinkedinJobBoardCollector.config;
    const rows = config.maxRowsPerSearch;
    const { items, costUsd, runId, statusMessage } = run;
    // The actor reports no position; `rank` is dataset order (the new search has no sort).
    const found = items.map((payload, i) => ({ rank: i + 1, payload }));
    // Full only at the row limit; LinkedIn's total is stored, never judged.
    const truncated = items.length >= rows;
    return {
      itemsByQuery: new Map(segment.queries.map(({ id }) => [id, [...found]])),
      unattributed: [],
      truncatedQueryIds: truncated ? segment.queries.map(({ id }) => id) : [],
      fetched: items.length,
      statusMessage,
      searchTotals: searchTotals(items[0]),
      costUsd,
      capped: reachedChargeCap(costUsd, config.maxRunChargeUsd),
      source: { actor: config.actor, apifyRunId: runId },
    };
  }
}

/** What LinkedIn said matched the search: the first item's `_meta.pagination`, else null. */
function searchTotals(first: unknown): unknown {
  const meta = (first as { _meta?: { pagination?: unknown } } | undefined)
    ?._meta;
  return meta?.pagination ?? null;
}
