import { Logger } from '@nestjs/common';
import { Channel } from 'src/common/enums';
import { processIngestJob } from './processor';

// Ingest must never load the embedding model's native runtime.
vi.mock('@huggingface/transformers', () => {
  throw new Error('ingest loaded @huggingface/transformers');
});

type OnPending = (batch: {
  channel: Channel;
  jobIds: string[];
}) => Promise<void>;

function deps() {
  let onPending: OnPending | undefined;
  return {
    ingest: {
      ingestBatch: vi.fn(
        async (_id: string, opts: { onPending: OnPending }) => {
          onPending = opts.onPending;
          return {};
        },
      ),
    },
    repo: { listStalePending: vi.fn(async () => []) },
    queue: { enqueue: vi.fn(async () => undefined) },
    processQueue: {
      enqueue: vi.fn(async (_id: string, _kind?: string) => undefined),
    },
    embedQueue: { enqueue: vi.fn(async (_id: string) => undefined) },
    pending: () => onPending!,
  };
}

async function ingest(d: ReturnType<typeof deps>) {
  await processIngestJob(
    {
      name: 'ingest-batch',
      data: { batchId: 'b1' },
      attemptsMade: 0,
      opts: { attempts: 1 },
    },
    d as never,
  );
  return d.pending();
}

describe('processIngestJob onPending', () => {
  afterEach(() => vi.restoreAllMocks());

  it('nudges the processor and the embed queue for a LinkedIn job-board batch', async () => {
    const d = deps();
    const onPending = await ingest(d);
    await onPending({
      channel: Channel.LINKEDIN_JOB_BOARD,
      jobIds: ['j1', 'j2'],
    });
    expect(d.processQueue.enqueue.mock.calls).toEqual([['j1'], ['j2']]);
    expect(d.embedQueue.enqueue.mock.calls).toEqual([['j1'], ['j2']]);
  });

  it('nudges every job to the processor before any job to the embed queue', async () => {
    const d = deps();
    const order: string[] = [];
    d.processQueue.enqueue.mockImplementation(async (id: string) => {
      order.push(`process ${id}`);
    });
    d.embedQueue.enqueue.mockImplementation(async (id: string) => {
      order.push(`embed ${id}`);
    });
    const onPending = await ingest(d);
    await onPending({
      channel: Channel.LINKEDIN_JOB_BOARD,
      jobIds: ['j1', 'j2'],
    });
    expect(order).toEqual(['process j1', 'process j2', 'embed j1', 'embed j2']);
  });

  it('nudges the embed queue for a posts batch', async () => {
    const d = deps();
    const onPending = await ingest(d);
    await onPending({ channel: Channel.LINKEDIN_POSTS, jobIds: ['p1'] });
    expect(d.processQueue.enqueue.mock.calls).toEqual([['p1', 'post']]);
    expect(d.embedQueue.enqueue.mock.calls).toEqual([['p1']]);
  });

  it('a failed embed nudge is logged and never stops the processor nudges', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const d = deps();
    d.embedQueue.enqueue.mockRejectedValue(new Error('redis down at host-x'));
    const onPending = await ingest(d);
    await expect(
      onPending({ channel: Channel.LINKEDIN_JOB_BOARD, jobIds: ['j1', 'j2'] }),
    ).resolves.toBeUndefined();
    expect(d.processQueue.enqueue.mock.calls).toEqual([['j1'], ['j2']]);
    expect(d.embedQueue.enqueue.mock.calls).toEqual([['j1'], ['j2']]);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0][0])).toContain('j1');
    expect(String(warn.mock.calls[0][0])).not.toContain('host-x');
  });

  it('a Greenhouse batch nudges neither queue', async () => {
    const d = deps();
    const onPending = await ingest(d);
    await onPending({ channel: Channel.GREEN_HOUSE, jobIds: ['g1'] });
    expect(d.processQueue.enqueue).not.toHaveBeenCalled();
    expect(d.embedQueue.enqueue).not.toHaveBeenCalled();
  });
});
