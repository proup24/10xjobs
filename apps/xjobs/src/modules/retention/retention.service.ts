import { Inject, Injectable, Optional } from '@nestjs/common';
import { ingestConfig } from '../ingest/config';
import { StorageService } from '../storage';
import { RETENTION } from './config/retention.config';
import { RetentionRepository } from './retention.repository';
import { retentionCutoffs, type RetentionStep } from './retention.types';

/** The sweep's database steps, in order; the batch folders go between `units` and `orphanRawItems`. */
export const RETENTION_ORDER: RetentionStep[] = [
  'sightings',
  'rawVersions',
  'normalizedVersions',
  'extractions',
  'attempts',
  'units',
  'orphanRawItems',
  'batches',
  'segmentRuns',
];

/** Injection token for the clock (milliseconds), so a spec needs no fake timers. */
export const RETENTION_CLOCK = Symbol('RETENTION_CLOCK');

export interface RetentionStepReport {
  step: RetentionStep | 'batchFolders';
  /** Rows (for `units`: jobs); for `batchFolders`, (channel, day) folders swept, empty ones included. */
  deleted: number;
  ms: number;
}

export interface RetentionReport {
  dryRun: boolean;
  steps: RetentionStepReport[];
  budgetHit: boolean;
}

export interface RetentionRunOptions {
  now: Date;
  dryRun: boolean;
  /** Null: no limit. A dry run ignores it. */
  budgetMs: number | null;
  /** Batch files this many days past the window are also deleted; null: no lower bound. */
  fileCatchUpDays: number | null;
}

const DAY_MS = 86_400_000;
const FILES_AFTER: RetentionStep = 'units';

@Injectable()
export class RetentionService {
  private readonly clock: () => number;

  constructor(
    private readonly repository: RetentionRepository,
    private readonly storage: StorageService,
    @Optional() @Inject(RETENTION_CLOCK) clock?: () => number,
  ) {
    this.clock = clock ?? Date.now;
  }

  async run(o: RetentionRunOptions): Promise<RetentionReport> {
    const c = retentionCutoffs(o.now);
    const start = this.clock();
    const spent = () =>
      !o.dryRun && o.budgetMs !== null && this.clock() - start >= o.budgetMs;
    const report: RetentionReport = {
      dryRun: o.dryRun,
      steps: [],
      budgetHit: false,
    };

    const timed = async (
      step: RetentionStepReport['step'],
      work: () => Promise<number>,
    ) => {
      const at = this.clock();
      const deleted = await work();
      report.steps.push({ step, deleted, ms: this.clock() - at });
    };

    const database = (step: RetentionStep) =>
      timed(step, async () => {
        if (o.dryRun) return this.repository.count(step, c);
        let total = 0;
        while (!spent()) {
          const n = await this.repository.deleteSome(
            step,
            c,
            RETENTION.batchSize,
          );
          total += n;
          if (n < RETENTION.batchSize) return total;
        }
        report.budgetHit = true;
        return total;
      });

    const files = () =>
      timed('batchFolders', async () => {
        const from =
          o.fileCatchUpDays === null
            ? null
            : new Date(c.window.getTime() - o.fileCatchUpDays * DAY_MS);
        const folders = await this.repository.batchFileFolders(c, from);
        if (o.dryRun) return folders.length;
        let deleted = 0;
        for (const { channel, day } of folders) {
          if (spent()) {
            report.budgetHit = true;
            break;
          }
          await this.storage.deletePrefix(
            ingestConfig.bucket,
            `${channel}/${day}`,
          );
          deleted++;
        }
        return deleted;
      });

    for (const step of RETENTION_ORDER) {
      await database(step);
      if (report.budgetHit) return report;
      if (step === FILES_AFTER) {
        await files();
        if (report.budgetHit) return report;
      }
    }
    return report;
  }
}
