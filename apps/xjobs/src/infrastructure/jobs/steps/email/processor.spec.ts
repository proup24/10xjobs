import { UnrecoverableError } from 'bullmq';
import { Logger } from '@nestjs/common';
import type { EmailSendOutcome, EmailSendResult } from 'src/modules/email';
import { EmailGateService } from 'src/modules/email/services/email-gate.service';
import { EmailSendService } from 'src/modules/email/services/email-send.service';
import { MemoryEmailSendsRepository } from 'src/modules/email/repositories/testing/memory-email-sends.repository';
import { processEmailJob } from './processor';

const USER = '00000000-0000-7000-8000-0000000000a1';

function deps() {
  const order: string[] = [];
  const step =
    <T>(name: string, value: T) =>
    async () => {
      order.push(name);
      return value;
    };
  return {
    order,
    service: {
      send: vi.fn<(id: string) => Promise<EmailSendOutcome>>(async () => ({
        result: 'sent',
        userId: USER,
      })),
    },
    gate: { sync: vi.fn<() => Promise<void>>(step('sync', undefined)) },
    repo: {
      recoverStuck: vi.fn<() => Promise<number>>(step('recoverStuck', 1)),
      sweepSettle: vi.fn<() => Promise<number>>(step('sweepSettle', 2)),
      sweepEnqueue: vi.fn<(limit: number) => Promise<number>>(
        step('sweepEnqueue', 3),
      ),
      listDue: vi.fn<(limit: number) => Promise<string[]>>(
        step('listDue', ['e1', 'e2']),
      ),
      nextDue: vi.fn<(userId: string) => Promise<string | null>>(
        async () => 'e9',
      ),
    },
    queue: {
      enqueue: vi.fn<(id: string) => Promise<void>>(async () => undefined),
    },
  };
}
const job = (name: string, data: unknown = {}) => ({ name, data });

describe('processEmailJob', () => {
  it('sends one email and chains the user next due row', async () => {
    const d = deps();
    expect(await processEmailJob(job('send', { emailId: 'e1' }), d)).toEqual({
      emailId: 'e1',
      result: 'sent',
    });
    expect(d.service.send).toHaveBeenCalledWith('e1');
    expect(d.repo.nextDue).toHaveBeenCalledWith(USER);
    expect(d.queue.enqueue.mock.calls).toEqual([['e9']]);
  });

  it.each<EmailSendResult>(['sent', 'retry', 'failed', 'skipped', 'held'])(
    'chains after %s',
    async (result) => {
      const d = deps();
      d.service.send.mockResolvedValueOnce({ result, userId: USER });
      await processEmailJob(job('send', { emailId: 'e1' }), d);
      expect(d.repo.nextDue).toHaveBeenCalledWith(USER);
      expect(d.queue.enqueue.mock.calls).toEqual([['e9']]);
    },
  );

  it.each<EmailSendResult>(['busy', 'none', 'gone', 'uncertain'])(
    'never chains after %s',
    async (result) => {
      const d = deps();
      // Even with a user id: an uncertain row stays sending and the user's next claim is busy.
      d.service.send.mockResolvedValueOnce({ result, userId: USER });
      await processEmailJob(job('send', { emailId: 'e1' }), d);
      expect(d.repo.nextDue).not.toHaveBeenCalled();
      expect(d.queue.enqueue).not.toHaveBeenCalled();
    },
  );

  it('does not chain without a user id', async () => {
    const d = deps();
    d.service.send.mockResolvedValueOnce({ result: 'held', userId: null });
    await processEmailJob(job('send', { emailId: 'e1' }), d);
    expect(d.repo.nextDue).not.toHaveBeenCalled();
  });

  it('never re-queues the email it just ran', async () => {
    const d = deps();
    d.repo.nextDue.mockResolvedValueOnce('e1');
    await processEmailJob(job('send', { emailId: 'e1' }), d);
    expect(d.queue.enqueue).not.toHaveBeenCalled();
  });

  it('a failed chain does not fail the send job, and logs ids only', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const d = deps();
    d.queue.enqueue.mockRejectedValueOnce(
      new Error('redis down at secret-host'),
    );
    await expect(
      processEmailJob(job('send', { emailId: 'e1' }), d),
    ).resolves.toEqual({ emailId: 'e1', result: 'sent' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(USER);
    expect(String(warn.mock.calls[0][0])).not.toContain('secret-host');
    warn.mockRestore();
  });

  it('refuses an invalid send payload', async () => {
    await expect(
      processEmailJob(job('send', {}), deps()),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('sweeps in order: sync, recover, settle, enqueue rows, then queue the due ones', async () => {
    const d = deps();
    expect(await processEmailJob(job('sweep'), d)).toEqual({
      recovered: 1,
      settled: 2,
      created: 3,
      enqueued: 2,
    });
    expect(d.order).toEqual([
      'sync',
      'recoverStuck',
      'sweepSettle',
      'sweepEnqueue',
      'listDue',
    ]);
    expect(d.repo.sweepEnqueue).toHaveBeenCalledWith(200);
    expect(d.repo.listDue).toHaveBeenCalledWith(200);
    expect(d.queue.enqueue.mock.calls).toEqual([['e1'], ['e2']]);
    expect(d.service.send).not.toHaveBeenCalled();
  });

  it('throws on an unknown job name', async () => {
    await expect(processEmailJob(job('other'), deps())).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });
});

// Review Focus 3: the kill switch turned off between enqueue and claim.
describe('kill switch off between enqueue and send', () => {
  const T0 = new Date('2026-11-30T10:00:00.000Z');
  const ROW = '00000000-0000-7000-8000-0000000000e1';
  const MODEL = 'claude-sonnet-5-5';

  function setup(gate: Pick<EmailGateService, 'on' | 'sync'>) {
    const repo = new MemoryEmailSendsRepository(() => T0);
    repo.add({
      id: ROW,
      userId: USER,
      source: 'auto',
      dueAt: T0,
      createdAt: T0,
      input: {
        toAddress: 'jobs@acme.test',
        roleTitle: 'Senior Backend Engineer',
        company: null,
        postedAt: T0,
        from: 'sam@gmail.com',
        refreshTokenCiphertext: 'ciphertext',
        template: { subject: 's {role}', body: 'b' },
        templateFromProfile: false,
        profileId: null,
        profile: null,
        otherLanguages: 'translate',
        values: { name: 'Sam', linkedin: 'https://www.linkedin.com/in/sam' },
        resume: { key: 'k', filename: 'sam.pdf' },
        matchReasons: [],
      },
    });
    const tokens = { get: vi.fn(), forget: vi.fn() };
    const gmail = { send: vi.fn() };
    const storage = { get: vi.fn() };
    const drafts = { draft: vi.fn() };
    const service = new EmailSendService(
      repo,
      gate as EmailGateService,
      tokens as never,
      gmail as never,
      storage as never,
      { markRevoked: vi.fn() } as never,
      drafts as never,
      async () => 'yes',
      () => T0,
    );
    const queue = {
      enqueue: vi.fn<(id: string) => Promise<void>>(async () => undefined),
    };
    return { repo, tokens, gmail, storage, drafts, service, queue };
  }

  it('a gate that flips off after the enqueue gives held, no Gmail call, the row pending', async () => {
    let on = true;
    const gate = { on: () => on, sync: async () => undefined };
    const s = setup(gate);
    // Enqueued while on (the match step), then the switch goes off before the worker runs.
    await s.queue.enqueue(ROW);
    on = false;
    const result = await processEmailJob(job('send', { emailId: ROW }), {
      service: s.service,
      gate,
      repo: s.repo,
      queue: s.queue,
    });
    expect(result).toEqual({ emailId: ROW, result: 'held' });
    expect(s.gmail.send).not.toHaveBeenCalled();
    expect(s.tokens.get).not.toHaveBeenCalled();
    expect(s.storage.get).not.toHaveBeenCalled();
    const row = s.repo.rows.get(ROW)!;
    expect(row.status).toBe('pending');
    expect(row.attempts).toBe(0);
  });

  it.each([
    ['a restarted engine without the key', undefined],
    ['a key that does not match the pinned model', 'wrong-key'],
  ])('%s: held, no Gmail call', async (_label, sendingKey) => {
    const repo = new MemoryEmailSendsRepository(() => T0);
    const gate = new EmailGateService(repo, {
      sendingKey,
      extractionModel: MODEL,
    });
    expect(gate.on()).toBe(false);
    const s = setup(gate);
    const result = await processEmailJob(job('send', { emailId: ROW }), {
      service: s.service,
      gate,
      repo: s.repo,
      queue: s.queue,
    });
    expect(result).toEqual({ emailId: ROW, result: 'held' });
    expect(s.gmail.send).not.toHaveBeenCalled();
    expect(s.repo.rows.get(ROW)!.status).toBe('pending');
  });

  it('a row held by its draft chains like a skip: the user next row goes', async () => {
    const gate = { on: () => true, sync: async () => undefined };
    const s = setup(gate);
    const NEXT = '00000000-0000-7000-8000-0000000000e2';
    s.repo.add({
      id: NEXT,
      userId: USER,
      source: 'auto',
      dueAt: T0,
      createdAt: new Date(T0.getTime() + 1),
      input: structuredClone(s.repo.rows.get(ROW)!.input),
    });
    s.drafts.draft.mockImplementationOnce(async () => {
      // As email_record_draft with a hold.
      const row = s.repo.rows.get(ROW)!;
      row.status = 'held';
      row.reason = 'needs_answers';
      return { result: 'held', userId: USER };
    });
    const result = await processEmailJob(job('send', { emailId: ROW }), {
      service: s.service,
      gate,
      repo: s.repo,
      queue: s.queue,
    });
    expect(result).toEqual({ emailId: ROW, result: 'skipped' });
    expect(s.queue.enqueue.mock.calls).toEqual([[NEXT]]);
    expect(s.gmail.send).not.toHaveBeenCalled();
  });
});
