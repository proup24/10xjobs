import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Channel } from 'src/common/enums';
import type { BatchFile } from '../types';
import {
  BatchFileError,
  batchStorageKey,
  parseBatchFile,
  serializeBatchFile,
} from './batch-file';

const file: BatchFile = {
  formatVersion: 1,
  batchId: 'b1',
  channel: Channel.ASHBY,
  segmentRunId: 'r1',
  observedAt: '2026-10-31T23:30:00.000Z',
  source: { actor: 'apify/google-search-scraper', apifyRunId: 'run-1' },
  queries: [{ id: 'q1', keyword: 'node', params: { remote: true } }],
  itemsByQuery: { q1: [{ rank: 1, payload: { hit: { url: 'u' } } }] },
  unattributed: [{ rank: null, payload: { hit: { url: 'v' } } }],
};

describe('batch file', () => {
  it('round-trips', () => {
    expect(parseBatchFile(serializeBatchFile(file))).toEqual(file);
  });

  it('rejects an unknown format version', () => {
    const data = Buffer.from(JSON.stringify({ ...file, formatVersion: 3 }));
    expect(() => parseBatchFile(data)).toThrow(BatchFileError);
  });

  it('rejects invalid JSON', () => {
    expect(() => parseBatchFile(Buffer.from('{nope'))).toThrow(BatchFileError);
  });

  it('rejects a file missing its items', () => {
    const { itemsByQuery: _items, ...rest } = file;
    expect(() => parseBatchFile(Buffer.from(JSON.stringify(rest)))).toThrow(
      BatchFileError,
    );
  });

  it('rejects an unknown channel', () => {
    const data = Buffer.from(JSON.stringify({ ...file, channel: 'MONSTER' }));
    expect(() => parseBatchFile(data)).toThrow(BatchFileError);
  });

  it('keys a batch by channel, UTC day and segment run', () => {
    expect(
      batchStorageKey(Channel.ASHBY, new Date('2026-10-31T23:30:00Z'), 'r1'),
    ).toBe('ASHBY/2026-10-31/r1.json.gz');
  });

  describe('format version 2', () => {
    const v2: BatchFile = { ...file, formatVersion: 2 };

    it('round-trips a version 2 file through gzip', () => {
      const data = serializeBatchFile(v2);
      expect([data[0], data[1]]).toEqual([0x1f, 0x8b]);
      expect(parseBatchFile(data)).toEqual(v2);
    });

    it('still reads a version 1 plain JSON file', () => {
      expect(parseBatchFile(Buffer.from(JSON.stringify(file)))).toEqual(file);
    });

    it('rejects a truncated gzip file as a BatchFileError', () => {
      const gz = serializeBatchFile(v2);
      const truncated = gz.subarray(0, gz.length - 10);
      expect(() => parseBatchFile(truncated)).toThrow(
        new BatchFileError('batch file is not valid gzip'),
      );
    });

    it('rejects version 2 stored as plain JSON', () => {
      const data = Buffer.from(JSON.stringify(v2));
      expect(() => parseBatchFile(data)).toThrow(
        new BatchFileError('batch file version 2 must be gzipped'),
      );
    });

    it('rejects version 1 stored gzipped', () => {
      const data = gzipSync(Buffer.from(JSON.stringify(file)));
      expect(() => parseBatchFile(data)).toThrow(
        new BatchFileError('batch file version 1 must be plain JSON'),
      );
    });

    it('gzips harvest items at least 3.5 times', () => {
      const raw = readFileSync(
        join(__dirname, 'fixtures', 'linkedin-job-harvest.json'),
      );
      const items = JSON.parse(raw.toString('utf8')) as unknown[];
      const harvest: BatchFile = {
        ...v2,
        channel: Channel.LINKEDIN_JOB_BOARD,
        itemsByQuery: {
          q1: items.map((payload, i) => ({ rank: i + 1, payload })),
        },
        unattributed: [],
      };
      expect(
        raw.length / serializeBatchFile(harvest).length,
      ).toBeGreaterThanOrEqual(3.5);
    });

    it('names version 2 keys .json.gz', () => {
      expect(
        batchStorageKey(
          Channel.LINKEDIN_JOB_BOARD,
          new Date('2026-12-14T10:17:00Z'),
          'r1',
        ),
      ).toBe('LINKEDIN_JOB_BOARD/2026-12-14/r1.json.gz');
    });
  });
});
