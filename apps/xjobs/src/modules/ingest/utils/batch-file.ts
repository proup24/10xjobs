import { gunzipSync, gzipSync } from 'node:zlib';
import { Channel } from 'src/common/enums';
import type { BatchFile, RawCollectedItem } from '../types';

/** The stored batch file cannot be read as format version 1 or 2. */
export class BatchFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BatchFileError';
  }
}

/** A serialized batch file is too large to upload. */
export class BatchFileTooLargeError extends Error {
  constructor(bytes: number, rows: number, limit: number) {
    super(
      `batch file is ${bytes} bytes for ${rows} rows, over the ${limit}-byte limit`,
    );
    this.name = 'BatchFileTooLargeError';
  }
}

const channels = new Set<string>(Object.values(Channel));

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isItemList(value: unknown): value is RawCollectedItem[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        isObject(item) &&
        'payload' in item &&
        (item.rank === null || typeof item.rank === 'number'),
    )
  );
}

/** Content type of a stored batch file (format version 2). */
export const BATCH_FILE_CONTENT_TYPE = 'application/gzip';

function isGzip(data: Buffer): boolean {
  return data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b;
}

/**
 * Encodes a batch file by its version: version 2 is gzipped JSON, version 1
 * plain JSON. The collector writes version 2 only; version 1 stays for files
 * stored before gzip, and for tests that build them.
 */
export function serializeBatchFile(file: BatchFile): Buffer {
  const json = Buffer.from(JSON.stringify(file), 'utf8');
  return file.formatVersion === 2 ? gzipSync(json) : json;
}

/**
 * Reads a stored batch (version 2 gzipped, version 1 plain JSON), or throws
 * `BatchFileError` naming what is wrong.
 */
export function parseBatchFile(data: Buffer): BatchFile {
  const gzipped = isGzip(data);
  let text: string;
  try {
    text = (gzipped ? gunzipSync(data) : data).toString('utf8');
  } catch {
    throw new BatchFileError('batch file is not valid gzip');
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new BatchFileError('batch file is not valid JSON');
  }
  if (!isObject(value)) throw new BatchFileError('batch file is not an object');
  if (value.formatVersion !== 1 && value.formatVersion !== 2)
    throw new BatchFileError(
      `unknown batch format version ${String(value.formatVersion)}`,
    );
  if (value.formatVersion === 2 && !gzipped)
    throw new BatchFileError('batch file version 2 must be gzipped');
  if (value.formatVersion === 1 && gzipped)
    throw new BatchFileError('batch file version 1 must be plain JSON');
  if (typeof value.channel !== 'string' || !channels.has(value.channel))
    throw new BatchFileError('batch file has an unknown channel');
  for (const field of ['batchId', 'segmentRunId', 'observedAt'])
    if (typeof value[field] !== 'string')
      throw new BatchFileError(`batch file is missing ${field}`);
  if (
    !isObject(value.itemsByQuery) ||
    !Object.values(value.itemsByQuery).every(isItemList)
  )
    throw new BatchFileError('batch file is missing itemsByQuery');
  if (!isItemList(value.unattributed))
    throw new BatchFileError('batch file is missing unattributed');
  if (!isObject(value.source) || !Array.isArray(value.queries))
    throw new BatchFileError('batch file is missing source or queries');
  return value as unknown as BatchFile;
}

/** `<channel>/<yyyy-mm-dd UTC>/<segmentRunId>.json.gz` (format version 2). */
export function batchStorageKey(
  channel: Channel,
  observedAt: Date,
  segmentRunId: string,
): string {
  return `${channel}/${observedAt.toISOString().slice(0, 10)}/${segmentRunId}.json.gz`;
}
