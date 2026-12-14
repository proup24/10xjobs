import type { StorageService } from 'src/modules/storage';
import { ingestConfig } from '../config';
import type { BatchFile } from '../types';
import {
  BATCH_FILE_CONTENT_TYPE,
  BatchFileTooLargeError,
  serializeBatchFile,
} from './batch-file';

/**
 * Serializes `file` and stores it at `key`, or throws
 * `BatchFileTooLargeError` (uploading nothing) when it is over
 * `ingestConfig.maxBatchFileBytes`.
 */
export async function storeBatchFile(
  storage: StorageService,
  key: string,
  file: BatchFile,
  rows: number,
): Promise<void> {
  const data = serializeBatchFile(file);
  if (data.length > ingestConfig.maxBatchFileBytes)
    throw new BatchFileTooLargeError(
      data.length,
      rows,
      ingestConfig.maxBatchFileBytes,
    );
  await storage.put(ingestConfig.bucket, key, data, BATCH_FILE_CONTENT_TYPE);
}
