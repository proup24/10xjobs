export {
  channelIngestConfig,
  type ChannelIngestConfig,
  INGEST_WAITING_CHANNELS,
} from './channels';

export const ingestConfig = {
  /** Bucket holding one file per collection batch. */
  bucket: 'collection-batches',
  /** Item errors kept in a batch report; `invalid` always has the full count. */
  maxReportErrors: 100,
  /** How often the ingest worker re-enqueues stranded pending batches. */
  sweepEveryMs: 300_000,
  /** A pending batch older than this is considered stranded. */
  staleAfterMs: 600_000,
  /**
   * Largest batch file the collector uploads, in bytes. The cloud project's
   * upload limit is 50 MB (the Free plan's ceiling, so it cannot be raised);
   * a file over this fails its run with its size instead of the bare
   * storage error, and `db:recover-run` can fetch its rows again.
   */
  maxBatchFileBytes: 45_000_000,
  /** Greenhouse hosts whose posting URLs name a board and job id. */
  greenhouseHosts: [
    'boards.greenhouse.io',
    'job-boards.greenhouse.io',
    'boards.eu.greenhouse.io',
    'job-boards.eu.greenhouse.io',
  ],
} as const;
export { normalizeConfig } from './normalize';
