import { randomBytes } from 'node:crypto';
import { DEFAULT_TEMPLATE } from '@xjobs/email';
import type { GmailConfig } from 'src/config/environment.validation';
import {
  GmailAccessTokens,
  GmailSendClient,
  GoogleOAuthClient,
  type RefreshResult,
  type SendResult,
} from 'src/modules/gmail';
import { encryptToken } from 'src/modules/gmail/crypto/token-cipher';
import { MemoryGmailConnectionsRepository } from 'src/modules/gmail/repositories/testing/memory-gmail-connections.repository';
import { RESUMES_BUCKET } from 'src/modules/users/services/profiles.service';
import { MemoryStorageService } from 'src/modules/storage/testing';
import { EMAIL_CONFIG } from '../config/email.config';
import { MemoryEmailSendsRepository } from '../repositories/testing/memory-email-sends.repository';
import type { EmailGateService } from './email-gate.service';
import { EmailSendService } from './email-send.service';

const USER = '00000000-0000-7000-8000-0000000000a1';
const ROW = '00000000-0000-7000-8000-0000000000e1';
const ROW2 = '00000000-0000-7000-8000-0000000000e2';
const T0 = new Date('2026-11-30T10:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const RESUME_KEY = `${USER}/p1/resume.pdf`;
const PDF = Buffer.from('%PDF-1.4 resume');

const cfg: GmailConfig = {
  clientId: 'id',
  clientSecret: 's',
  tokenKey: randomBytes(32),
  redirectUrl: 'https://x/cb',
  testingMode: false,
};

let now = T0;
const clock = () => now;

class FakeGoogle extends GoogleOAuthClient {
  calls = 0;
  results: RefreshResult[] = [];
  override async refreshAccessToken(): Promise<RefreshResult> {
    this.calls += 1;
    return (
      this.results.shift() ?? {
        ok: true,
        accessToken: `at-${this.calls}`,
        expiresAt: new Date(now.getTime() + HOUR),
      }
    );
  }
}

class FakeGmail extends GmailSendClient {
  calls: { accessToken: string; raw: string }[] = [];
  results: SendResult[] = [];
  override async send(accessToken: string, raw: string): Promise<SendResult> {
    this.calls.push({ accessToken, raw });
    return (
      this.results.shift() ?? {
        ok: true,
        messageId: `m-${this.calls.length}`,
        threadId: `t-${this.calls.length}`,
      }
    );
  }
}

async function setup(
  opts: {
    on?: boolean;
    source?: 'auto' | 'hand';
    postedAt?: Date | null;
    resume?: boolean;
    template?: { subject: string; body: string };
    /** GMAIL_CONFIG as the module provides it; null when the Gmail env is unset. */
    gmailConfig?: GmailConfig | null;
    /** The connection's address; the row's From is always sam@gmail.com. */
    connectionAddress?: string;
  } = {},
) {
  now = T0;
  const ciphertext = encryptToken('rt-secret', cfg.tokenKey);
  const repo = new MemoryEmailSendsRepository(clock);
  repo.add({
    id: ROW,
    userId: USER,
    source: opts.source ?? 'auto',
    dueAt: T0,
    createdAt: T0,
    input: {
      toAddress: 'Jobs@Acme.test',
      roleTitle: 'Senior Backend Engineer',
      company: null,
      postedAt: opts.postedAt === undefined ? T0 : opts.postedAt,
      from: 'sam@gmail.com',
      refreshTokenCiphertext: ciphertext,
      template: opts.template ?? DEFAULT_TEMPLATE,
      values: {
        name: 'Sam Sender',
        linkedin: 'https://www.linkedin.com/in/sam',
      },
      resume: { key: RESUME_KEY, filename: 'sam.pdf' },
      matchReasons: [{ rule: 'stack', ok: true }],
    },
  });
  const storage = new MemoryStorageService();
  if (opts.resume !== false) await storage.put(RESUMES_BUCKET, RESUME_KEY, PDF);
  const connections = new MemoryGmailConnectionsRepository();
  await connections.upsert({
    userId: USER,
    address: opts.connectionAddress ?? 'sam@gmail.com',
    refreshTokenCiphertext: ciphertext,
    scopes: [],
    connectedAt: T0,
    expiresAt: null,
  });
  const google = new FakeGoogle(cfg);
  const gmailConfig = opts.gmailConfig === undefined ? cfg : opts.gmailConfig;
  const tokens = new GmailAccessTokens(connections, gmailConfig, google, clock);
  const gmail = new FakeGmail();
  const gate = { on: () => opts.on ?? true } as unknown as EmailGateService;
  const service = new EmailSendService(
    repo,
    gate,
    tokens,
    gmail,
    storage,
    connections,
    clock,
  );
  return { repo, storage, connections, google, tokens, gmail, service };
}

const row = (repo: MemoryEmailSendsRepository) => repo.rows.get(ROW)!;

describe('EmailSendService.send', () => {
  it('sends and records the ids, subject and body as put in the MIME', async () => {
    const { repo, gmail, service } = await setup();
    expect(await service.send(ROW)).toEqual({ result: 'sent', userId: USER });
    const r = row(repo);
    expect(r.status).toBe('sent');
    expect(r.attempts).toBe(1);
    expect(r.sent).toMatchObject({
      subject: 'Application to Senior Backend Engineer',
      filename: 'sam.pdf',
      messageId: 'm-1',
      threadId: 't-1',
      matchReasons: [{ rule: 'stack', ok: true }],
    });
    expect(r.sent?.body).toContain(
      'Reaching out regarding the Senior Backend Engineer position',
    );
    expect(r.sent?.body).toContain('https://www.linkedin.com/in/sam');
    expect(r.sent?.body.endsWith('Best,\nSam Sender')).toBe(true);
    expect(gmail.calls).toHaveLength(1);
    const raw = gmail.calls[0].raw;
    expect(raw).toContain('From: sam@gmail.com');
    expect(raw).toContain('To: Jobs@Acme.test');
    expect(raw).toContain('Application to Senior Backend Engineer');
    // The text part carries exactly the stored body.
    expect(raw).toContain(
      Buffer.from(r.sent!.body, 'utf8').toString('base64').slice(0, 60),
    );
    expect(gmail.calls[0].accessToken).toBe('at-1');
  });

  it('gate off, hand row: skipped sending_off (never held), nothing sent', async () => {
    const { repo, gmail, service } = await setup({ on: false, source: 'hand' });
    expect(await service.send(ROW)).toEqual({
      result: 'skipped',
      userId: USER,
    });
    expect(row(repo)).toMatchObject({
      status: 'skipped',
      reason: 'sending_off',
    });
    expect(gmail.calls).toHaveLength(0);
  });

  it('gate off: held, nothing sent', async () => {
    const { repo, gmail, google, service } = await setup({ on: false });
    expect(await service.send(ROW)).toEqual({ result: 'held', userId: USER });
    expect(row(repo).status).toBe('pending');
    expect(row(repo).attempts).toBe(0);
    expect(gmail.calls).toHaveLength(0);
    expect(google.calls).toBe(0);
  });

  it('passes through none, busy and skipped claims without sending', async () => {
    const { repo, gmail, service } = await setup();
    repo.nextClaim = { result: 'busy', reason: null };
    expect(await service.send(ROW)).toEqual({ result: 'busy', userId: null });
    repo.nextClaim = { result: 'skipped', reason: 'blocked_address' };
    expect(await service.send(ROW)).toEqual({
      result: 'skipped',
      userId: USER,
    });
    expect(await service.send('00000000-0000-7000-8000-00000000ffff')).toEqual({
      result: 'none',
      userId: null,
    });
    expect(gmail.calls).toHaveLength(0);
  });

  it('503 then 200: retry after the first delay, then sent', async () => {
    const { repo, gmail, service } = await setup();
    gmail.results = [{ ok: false, kind: 'transient', status: 503 }];
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(row(repo)).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastError: 'gmail 503',
    });
    expect(row(repo).dueAt).toEqual(
      new Date(T0.getTime() + EMAIL_CONFIG.retryDelaysMs[0]),
    );
    now = row(repo).dueAt;
    expect(await service.send(ROW)).toEqual({ result: 'sent', userId: USER });
    expect(row(repo)).toMatchObject({ status: 'sent', attempts: 2 });
    expect(gmail.calls).toHaveLength(2);
  });

  it('the second retry waits the second delay', async () => {
    const { repo, gmail, service } = await setup();
    gmail.results = [
      { ok: false, kind: 'transient', status: 429 },
      { ok: false, kind: 'transient', status: null },
    ];
    await service.send(ROW);
    now = row(repo).dueAt;
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(row(repo).dueAt).toEqual(
      new Date(now.getTime() + EMAIL_CONFIG.retryDelaysMs[1]),
    );
    expect(row(repo).lastError).toBe('gmail network');
  });

  it('gives up after the last delay', async () => {
    const { repo, gmail, service } = await setup({
      postedAt: new Date(T0.getTime() + 2 * DAY),
    });
    gmail.results = Array.from({ length: 6 }, () => ({
      ok: false as const,
      kind: 'transient' as const,
      status: 500,
    }));
    const results: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      results.push((await service.send(ROW)).result);
      now = row(repo).dueAt;
    }
    expect(results).toEqual([
      'retry',
      'retry',
      'retry',
      'retry',
      'retry',
      'failed',
    ]);
    expect(row(repo)).toMatchObject({ status: 'failed', attempts: 6 });
  });

  it('400: failed at once', async () => {
    const { repo, gmail, service } = await setup();
    gmail.results = [{ ok: false, kind: 'permanent', status: 400 }];
    expect(await service.send(ROW)).toEqual({ result: 'failed', userId: USER });
    expect(row(repo)).toMatchObject({
      status: 'failed',
      lastError: 'gmail 400',
    });
  });

  it('refresh invalid_grant: held via holdNoGmail, connection revoked, no Gmail call', async () => {
    const { repo, connections, google, gmail, service } = await setup();
    google.results = [{ ok: false, kind: 'invalid_grant', status: 400 }];
    expect(await service.send(ROW)).toEqual({ result: 'held', userId: USER });
    expect(row(repo)).toMatchObject({ status: 'pending', attempts: 0 });
    expect(row(repo).heldNoGmail).toBe(1);
    expect((await connections.get(USER))?.status).toBe('revoked');
    expect(gmail.calls).toHaveLength(0);
  });

  it('refresh refused, no connection row: held via holdNoGmail, nothing marked', async () => {
    const { repo, connections, gmail, service } = await setup();
    await connections.delete(USER);
    const mark = vi.spyOn(connections, 'markRevoked');
    expect(await service.send(ROW)).toEqual({ result: 'held', userId: USER });
    expect(row(repo).heldNoGmail).toBe(1);
    expect(mark).not.toHaveBeenCalled();
    expect(gmail.calls).toHaveLength(0);
  });

  it('stored token undecryptable: connection revoked, then held', async () => {
    const { repo, connections, google, gmail, service } = await setup();
    connections.rows.get(USER)!.refreshTokenCiphertext = 'not-a-ciphertext';
    expect(await service.send(ROW)).toEqual({ result: 'held', userId: USER });
    expect(row(repo).heldNoGmail).toBe(1);
    expect((await connections.get(USER))?.status).toBe('revoked');
    expect(google.calls).toBe(0);
    expect(gmail.calls).toHaveLength(0);
  });

  it('refresh refused by Google (a 4xx other than invalid_grant): held, the connection is not marked', async () => {
    const { repo, connections, google, gmail, service } = await setup();
    google.results = [{ ok: false, kind: 'refused', status: 403 }];
    expect(await service.send(ROW)).toEqual({ result: 'held', userId: USER });
    expect(row(repo).heldNoGmail).toBe(1);
    expect((await connections.get(USER))?.status).toBe('connected');
    expect(gmail.calls).toHaveLength(0);
  });

  it('a token from a connection whose address is not the From: refetched, then retried in a minute, no Gmail call', async () => {
    const { repo, google, gmail, service } = await setup({
      connectionAddress: 'other@gmail.com',
    });
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(row(repo)).toMatchObject({
      status: 'pending',
      attempts: 0,
      lastError: 'connection changed',
    });
    expect(google.calls).toBe(2);
    expect(gmail.calls).toHaveLength(0);
  });

  it('a cached token for the same connection and From is reused', async () => {
    const { repo, google, gmail, service } = await setup();
    expect(await service.send(ROW)).toMatchObject({ result: 'sent' });
    expect(google.calls).toBe(1);
    expect(gmail.calls).toHaveLength(1);
    // Same connection, a second row: the cached token goes out.
    repo.add({
      id: ROW2,
      userId: USER,
      source: 'auto',
      dueAt: T0,
      createdAt: T0,
      input: { ...row(repo).input },
    });
    expect(await service.send(ROW2)).toMatchObject({ result: 'sent' });
    expect(google.calls).toBe(1);
    expect(gmail.calls).toHaveLength(2);
  });

  it('a slow resume download past the abandon time: no Gmail call, retried in a minute', async () => {
    const { repo, storage, gmail, service } = await setup();
    const get = storage.get.bind(storage);
    storage.get = async (b, k) => {
      now = new Date(T0.getTime() + EMAIL_CONFIG.abandonBeforeSendMs);
      return get(b, k);
    };
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(row(repo)).toMatchObject({
      status: 'pending',
      attempts: 0,
      lastError: 'too slow before send',
    });
    expect(gmail.calls).toHaveLength(0);
  });

  it('just under the abandon time: sent', async () => {
    const { storage, gmail, service } = await setup();
    const get = storage.get.bind(storage);
    storage.get = async (b, k) => {
      now = new Date(T0.getTime() + EMAIL_CONFIG.abandonBeforeSendMs - 1);
      return get(b, k);
    };
    expect(await service.send(ROW)).toEqual({ result: 'sent', userId: USER });
    expect(gmail.calls).toHaveLength(1);
  });

  it('a 401 whose retry would go past the abandon time: one Gmail call only, retried in a minute', async () => {
    const { repo, gmail, service } = await setup();
    const send = gmail.send.bind(gmail);
    gmail.send = async (t, r) => {
      const result = await send(t, r);
      now = new Date(T0.getTime() + EMAIL_CONFIG.abandonBeforeSendMs);
      return result;
    };
    gmail.results = [{ ok: false, kind: 'invalid_grant', status: 401 }];
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(gmail.calls).toHaveLength(1);
    expect(row(repo)).toMatchObject({
      status: 'pending',
      lastError: 'too slow before send',
    });
  });

  it('a resume download that never answers times out: an engine error, retried in a minute', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { repo, storage, gmail, service } = await setup();
      storage.get = () => new Promise<Buffer>(() => undefined);
      const done = service.send(ROW);
      await vi.advanceTimersByTimeAsync(EMAIL_CONFIG.resumeTimeoutMs);
      expect(await done).toEqual({ result: 'retry', userId: USER });
      expect(row(repo)).toMatchObject({
        status: 'pending',
        lastError: 'engine error',
      });
      expect(gmail.calls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refresh refused, Gmail env unset: held, the connection is not marked', async () => {
    const { repo, connections, gmail, service } = await setup({
      gmailConfig: null,
    });
    expect(await service.send(ROW)).toEqual({ result: 'held', userId: USER });
    expect(row(repo).heldNoGmail).toBe(1);
    expect((await connections.get(USER))?.status).toBe('connected');
    expect(gmail.calls).toHaveLength(0);
  });

  it('refresh transient: retry on the schedule', async () => {
    const { repo, google, gmail, service } = await setup();
    google.results = [{ ok: false, kind: 'transient', status: 503 }];
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(row(repo)).toMatchObject({
      status: 'pending',
      lastError: 'token refresh 503',
    });
    expect(gmail.calls).toHaveLength(0);
  });

  it('Gmail 401: forgets the token, refreshes and sends once more', async () => {
    const { repo, google, gmail, service } = await setup();
    gmail.results = [{ ok: false, kind: 'invalid_grant', status: 401 }];
    expect(await service.send(ROW)).toEqual({ result: 'sent', userId: USER });
    expect(google.calls).toBe(2);
    expect(gmail.calls.map((c) => c.accessToken)).toEqual(['at-1', 'at-2']);
    expect(row(repo).sent?.messageId).toBe('m-2');
  });

  it('Gmail 401 twice: connection revoked, held via holdNoGmail, two calls only', async () => {
    const { repo, connections, google, gmail, service } = await setup();
    gmail.results = [
      { ok: false, kind: 'invalid_grant', status: 401 },
      { ok: false, kind: 'invalid_grant', status: 401 },
    ];
    expect(await service.send(ROW)).toEqual({ result: 'held', userId: USER });
    expect(row(repo).heldNoGmail).toBe(1);
    expect((await connections.get(USER))?.status).toBe('revoked');
    expect(gmail.calls).toHaveLength(2);
    // The revoked connection is not refreshed again.
    now = row(repo).dueAt;
    expect(await service.send(ROW)).toEqual({ result: 'held', userId: USER });
    expect(google.calls).toBe(2);
    expect(gmail.calls).toHaveLength(2);
  });

  it('Gmail 401 then a refresh invalid_grant: held, connection revoked', async () => {
    const { repo, google, connections, gmail, service } = await setup();
    gmail.results = [{ ok: false, kind: 'invalid_grant', status: 401 }];
    google.results = [
      {
        ok: true,
        accessToken: 'at-1',
        expiresAt: new Date(T0.getTime() + HOUR),
      },
      { ok: false, kind: 'invalid_grant', status: 400 },
    ];
    expect(await service.send(ROW)).toEqual({ result: 'held', userId: USER });
    expect(row(repo).heldNoGmail).toBe(1);
    expect((await connections.get(USER))?.status).toBe('revoked');
    expect(gmail.calls).toHaveLength(1);
  });

  it('uncertain: records nothing, the row stays sending, recovery marks it maybe sent', async () => {
    const { repo, gmail, service } = await setup();
    gmail.results = [{ ok: false, kind: 'uncertain', status: null }];
    expect(await service.send(ROW)).toEqual({
      result: 'uncertain',
      userId: USER,
    });
    expect(row(repo).status).toBe('sending');
    expect(gmail.calls).toHaveLength(1);
    now = new Date(T0.getTime() + EMAIL_CONFIG.stuckSendingMs + 1);
    expect(await repo.recoverStuck()).toBe(1);
    expect(row(repo)).toMatchObject({
      status: 'failed',
      maybeSent: true,
      lastError: 'may have been sent, check Gmail',
    });
    // Not retried: the claim finds nothing to send.
    expect(await service.send(ROW)).toEqual({ result: 'none', userId: null });
    expect(gmail.calls).toHaveLength(1);
  });

  it('auto: a retry that would land past postedAt + 3 days fails', async () => {
    const { repo, gmail, service } = await setup({
      postedAt: new Date(T0.getTime() - 3 * DAY + 30_000),
    });
    gmail.results = [{ ok: false, kind: 'transient', status: 503 }];
    expect(await service.send(ROW)).toEqual({ result: 'failed', userId: USER });
    expect(row(repo)).toMatchObject({
      status: 'failed',
      lastError: 'gmail 503',
    });
  });

  it('auto: no postedAt never retries', async () => {
    const { repo, gmail, service } = await setup({ postedAt: null });
    gmail.results = [{ ok: false, kind: 'transient', status: 503 }];
    expect(await service.send(ROW)).toEqual({ result: 'failed', userId: USER });
    expect(row(repo).status).toBe('failed');
  });

  it('hand: retries within 24 hours of the row, then fails', async () => {
    const { repo, gmail, service } = await setup({
      source: 'hand',
      postedAt: null,
    });
    gmail.results = [
      { ok: false, kind: 'transient', status: 503 },
      { ok: false, kind: 'transient', status: 503 },
    ];
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    // The next retry (5 min) would land after createdAt + 24 h.
    now = new Date(T0.getTime() + DAY - 2 * MIN);
    row(repo).dueAt = now;
    expect(await service.send(ROW)).toEqual({ result: 'failed', userId: USER });
  });

  it('a missing resume object: failed with resume missing, no Gmail call', async () => {
    const { repo, gmail, service } = await setup({ resume: false });
    expect(await service.send(ROW)).toEqual({ result: 'failed', userId: USER });
    expect(row(repo)).toMatchObject({
      status: 'failed',
      lastError: 'resume missing',
    });
    expect(gmail.calls).toHaveLength(0);
  });

  it('no profile (resume null): failed with resume missing', async () => {
    const { repo, gmail, service } = await setup();
    repo.rows.get(ROW)!.input.resume = null;
    expect(await service.send(ROW)).toEqual({ result: 'failed', userId: USER });
    expect(row(repo).lastError).toBe('resume missing');
    expect(gmail.calls).toHaveLength(0);
  });

  it('an invalid template: failed with template invalid', async () => {
    const { repo, gmail, service } = await setup({
      template: { subject: 'Hi {fit}', body: 'Body' },
    });
    expect(await service.send(ROW)).toEqual({ result: 'failed', userId: USER });
    expect(row(repo).lastError).toBe('template invalid');
    expect(gmail.calls).toHaveLength(0);
  });

  it('a rendered subject over the limit: failed with template invalid', async () => {
    const { repo, gmail, service } = await setup();
    repo.rows.get(ROW)!.input.roleTitle = 'x'.repeat(200);
    expect(await service.send(ROW)).toEqual({ result: 'failed', userId: USER });
    expect(row(repo).lastError).toBe('template invalid');
    expect(gmail.calls).toHaveLength(0);
  });

  it('fills {company} from the role job and drops the fit part', async () => {
    const { repo, service } = await setup();
    repo.rows.get(ROW)!.input.company = 'Acme';
    expect(await service.send(ROW)).toEqual({ result: 'sent', userId: USER });
    expect(row(repo).sent?.subject).toBe(
      'Application to Senior Backend Engineer at Acme',
    );
    const body = row(repo).sent!.body;
    expect(body).toContain('position at Acme you posted');
    expect(body).toContain('real value to Acme.');
    // {fit} has no value: its part falls away whole, the line keeps its other part.
    expect(body).toContain('\nBased on your needs');
    expect(body).not.toContain('{');
  });

  it('no company: the optional parts holding it fall away and the email sends', async () => {
    const { repo, service } = await setup();
    expect(await service.send(ROW)).toEqual({ result: 'sent', userId: USER });
    expect(row(repo).sent?.subject).toBe(
      'Application to Senior Backend Engineer',
    );
    expect(row(repo).sent?.body).not.toContain(' at ');
  });

  it('a bare {company} with no company fails once with missing company', async () => {
    const { repo, gmail, service } = await setup({
      template: { subject: 'Hi {role}', body: 'At {company}' },
    });
    expect(await service.send(ROW)).toEqual({ result: 'failed', userId: USER });
    expect(row(repo).status).toBe('failed');
    expect(row(repo).lastError).toBe('missing company');
    expect(gmail.calls).toHaveLength(0);
  });

  it('a role title with braces renders and sends as written', async () => {
    const { repo, gmail, service } = await setup();
    repo.rows.get(ROW)!.input.roleTitle = 'Engineer {Remote}';
    expect(await service.send(ROW)).toEqual({ result: 'sent', userId: USER });
    expect(row(repo).sent?.subject).toBe('Application to Engineer {Remote}');
    expect(row(repo).sent?.body).toContain(
      'regarding the Engineer {Remote} position',
    );
    expect(gmail.calls).toHaveLength(1);
  });

  it('a role title with a line break: failed with template invalid', async () => {
    const { repo, gmail, service } = await setup();
    repo.rows.get(ROW)!.input.roleTitle = 'Engineer\nBcc: x@y.z';
    expect(await service.send(ROW)).toEqual({ result: 'failed', userId: USER });
    expect(row(repo).lastError).toBe('template invalid');
    expect(gmail.calls).toHaveLength(0);
  });

  it('a blank value the template uses: back in a minute, nothing sent', async () => {
    const { repo, gmail, service } = await setup();
    repo.rows.get(ROW)!.input.values.name = '  ';
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(row(repo)).toMatchObject({
      status: 'pending',
      attempts: 0,
      lastError: 'missing value',
    });
    expect(repo.calls).toContain('recordEngineRetry');
    expect(row(repo).dueAt).toEqual(new Date(T0.getTime() + MIN));
    expect(gmail.calls).toHaveLength(0);
  });

  it('blank as in SQL: a no-break space or BOM value is blank, a zero-width space is not', async () => {
    const { repo, gmail, service } = await setup();
    repo.rows.get(ROW)!.input.values.linkedin = '\u00a0\ufeff ';
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(row(repo).lastError).toBe('missing value');
    now = row(repo).dueAt;
    repo.rows.get(ROW)!.input.values.linkedin =
      '\u00a0https://www.linkedin.com/in/sam\u3000';
    repo.rows.get(ROW)!.input.values.name = '\u200b';
    expect(await service.send(ROW)).toEqual({ result: 'sent', userId: USER });
    expect(row(repo).sent?.body).toContain('https://www.linkedin.com/in/sam\n');
    expect(gmail.calls).toHaveLength(1);
  });

  it('a bad address (buildMime throws): failed with bad address', async () => {
    const { repo, gmail, service } = await setup();
    repo.rows.get(ROW)!.input.toAddress = 'Jobs <jobs@acme.test>';
    expect(await service.send(ROW)).toEqual({ result: 'failed', userId: USER });
    expect(row(repo).lastError).toBe('bad address');
    expect(gmail.calls).toHaveLength(0);
  });

  it('an engine error before Gmail: retry in a minute', async () => {
    const { repo, storage, gmail, service } = await setup();
    storage.get = () => Promise.reject(new Error('storage down'));
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(row(repo)).toMatchObject({
      status: 'pending',
      attempts: 0,
      lastError: 'engine error',
    });
    expect(row(repo).dueAt).toEqual(new Date(T0.getTime() + MIN));
    expect(gmail.calls).toHaveLength(0);
  });

  it('engine errors keep the Gmail backoff: after five, a 503 still retries after the first delay', async () => {
    const { repo, storage, gmail, service } = await setup({
      postedAt: new Date(T0.getTime() + DAY),
    });
    const get = storage.get.bind(storage);
    storage.get = () => Promise.reject(new Error('storage down'));
    for (let i = 0; i < 5; i += 1) {
      expect((await service.send(ROW)).result).toBe('retry');
      expect(row(repo).attempts).toBe(0);
      now = row(repo).dueAt;
    }
    storage.get = get;
    gmail.results = [{ ok: false, kind: 'transient', status: 503 }];
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(row(repo)).toMatchObject({ status: 'pending', attempts: 1 });
    expect(row(repo).dueAt).toEqual(
      new Date(now.getTime() + EMAIL_CONFIG.retryDelaysMs[0]),
    );
  });

  it('a record call that throws is not followed by another write or Gmail call', async () => {
    const { repo, gmail, service } = await setup();
    gmail.results = [{ ok: false, kind: 'permanent', status: 400 }];
    repo.failNext.recordFailure = new Error('connection lost');
    expect(await service.send(ROW)).toEqual({
      result: 'uncertain',
      userId: USER,
    });
    expect(repo.calls).toEqual(['claim', 'loadForSend', 'recordFailure']);
    expect(row(repo).status).toBe('sending');
    expect(gmail.calls).toHaveLength(1);
  });

  it('a holdNoGmail that throws is not followed by another write', async () => {
    const { repo, google, gmail, service } = await setup();
    google.results = [{ ok: false, kind: 'invalid_grant', status: 400 }];
    repo.failNext.holdNoGmail = new Error('connection lost');
    expect((await service.send(ROW)).result).toBe('uncertain');
    expect(repo.calls).toEqual(['claim', 'loadForSend', 'holdNoGmail']);
    expect(gmail.calls).toHaveLength(0);
  });

  it('a recordEngineRetry that throws leaves the row sending', async () => {
    const { repo, storage, service } = await setup();
    storage.get = () => Promise.reject(new Error('storage down'));
    repo.failNext.recordEngineRetry = new Error('connection lost');
    expect((await service.send(ROW)).result).toBe('uncertain');
    expect(repo.calls).toEqual(['claim', 'loadForSend', 'recordEngineRetry']);
    expect(row(repo).status).toBe('sending');
  });

  it('a thrown write after the send: the row stays sending, recovery marks it maybe sent, no second call', async () => {
    const { repo, gmail, service } = await setup();
    repo.failRecordSent = new Error('connection lost');
    expect(await service.send(ROW)).toEqual({
      result: 'uncertain',
      userId: USER,
    });
    expect(row(repo).status).toBe('sending');
    expect(gmail.calls).toHaveLength(1);
    now = new Date(T0.getTime() + EMAIL_CONFIG.stuckSendingMs + 1);
    expect(await repo.recoverStuck()).toBe(1);
    expect(row(repo)).toMatchObject({ status: 'failed', maybeSent: true });
    expect(await service.send(ROW)).toEqual({ result: 'none', userId: null });
    expect(gmail.calls).toHaveLength(1);
  });

  it('a row gone after the claim: gone, nothing sent', async () => {
    const { repo, gmail, service } = await setup();
    repo.loadReturnsNull = true;
    expect(await service.send(ROW)).toEqual({ result: 'gone', userId: null });
    expect(gmail.calls).toHaveLength(0);
  });

  it('never logs the address, subject, body or tokens', async () => {
    const { gmail, google, service } = await setup();
    const lines: string[] = [];
    const spy = vi
      .spyOn(
        (service as unknown as { logger: { warn: (m: string) => void } })
          .logger,
        'warn',
      )
      .mockImplementation((m: string) => void lines.push(m));
    const log = vi
      .spyOn(
        (service as unknown as { logger: { log: (m: string) => void } }).logger,
        'log',
      )
      .mockImplementation((m: string) => void lines.push(m));
    gmail.results = [
      { ok: false, kind: 'invalid_grant', status: 401 },
      { ok: false, kind: 'uncertain', status: null },
    ];
    google.results = [];
    await service.send(ROW);
    spy.mockRestore();
    log.mockRestore();
    expect(lines.length).toBeGreaterThan(0);
    const all = lines.join('\n');
    for (const secret of [
      'Jobs@Acme.test',
      'jobs@acme.test',
      'sam@gmail.com',
      'Application to',
      'at-1',
      'at-2',
      'rt-secret',
    ])
      expect(all).not.toContain(secret);
    expect(all).toContain(ROW);
    expect(all).toContain(USER);
  });
});
