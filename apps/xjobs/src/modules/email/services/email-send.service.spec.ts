import { Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DEFAULT_TEMPLATE, renderTemplate, type Template } from '@xjobs/email';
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
import {
  type ExtractionModel,
  ModelOutputError,
  ProviderUnavailableError,
  TransientModelError,
  UsageLimitError,
} from 'src/modules/processor';
import { postDetail } from 'src/modules/processor/rules/post-input.testing';
import { MemoryProcessorRepository } from 'src/modules/processor/testing/fakes';
import { EMAIL_CONFIG } from '../config/email.config';
import type { DraftInput } from '../repositories/email-sends.repository';
import { MemoryEmailSendsRepository } from '../repositories/testing/memory-email-sends.repository';
import { EmailWriter } from '../writer/email-writer';
import type { DraftSlots, WriterOutput } from '../writer/slots';
import { translationSchema } from '../writer/translate';
import { EmailDraftService } from './email-draft.service';
import type { EmailGateService } from './email-gate.service';
import { EmailSendService } from './email-send.service';
import type { MailServerCheck } from './mail-server';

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

const POST = '00000000-0000-7000-8000-0000000000b1';
const POST2 = '00000000-0000-7000-8000-0000000000b2';
const PROFILE = '00000000-0000-7000-8000-0000000000c1';

/** The draft of a row the engine drafted earlier: the role's title, nothing else. */
const DRAFTED: { language: string; slots: DraftSlots } = {
  language: 'en',
  slots: {
    company: null,
    title: 'Senior Backend Engineer',
    requiredSubject: null,
    fit: null,
    tech: [],
  },
};

const EN_POST =
  'Northwind Labs is hiring a Senior Backend Engineer. TypeScript and Postgres, remote in Europe.';
const FR_POST =
  'Chez Atelier Lumen, nous recrutons un Développeur Back-end confirmé. Stack : TypeScript, Postgres.';
const EN_OUT: WriterOutput = {
  company: 'Northwind Labs',
  titleAsPosted: 'Senior Backend Engineer',
  requiredSubject: null,
  fit: 'I have built TypeScript services on Postgres for 7 years.',
  questions: [],
};
const FR_OUT: WriterOutput = {
  company: 'Atelier Lumen',
  titleAsPosted: 'Développeur Back-end confirmé',
  requiredSubject: null,
  fit: 'Je conçois des services TypeScript sur Postgres depuis 7 ans, ce qui correspond à votre besoin.',
  questions: [],
};
/** DEFAULT_TEMPLATE in French, as the translator returns it. */
const FR_TEMPLATE: Template = {
  subject: 'Candidature au poste de {role}[[ chez {company}]]',
  body: [
    'Bonjour,',
    '',
    'Je vous contacte au sujet du poste de {role}[[ chez {company}]] que vous avez publié sur LinkedIn.',
    '',
    "[[{fit}]] [[D'après vos besoins, je pense pouvoir apporter une vraie valeur à {company}.]]",
    '',
    "J'ai joint mon CV à cet e-mail, retrouvez-moi sur LinkedIn et n'hésitez pas à me contacter : {linkedin}",
    '',
    "J'aimerais beaucoup échanger avec vous et votre équipe à propos de ce poste !",
    '',
    'Cordialement,',
    '{name}',
  ].join('\n'),
};

/** What loadForDraft returns for a row, by the post's language. */
const draftInput = (
  over: Partial<Omit<DraftInput, 'id' | 'userId'>> = {},
): Omit<DraftInput, 'id' | 'userId'> => ({
  jobId: POST,
  postJobId: POST,
  profileId: PROFILE,
  toAddress: 'Jobs@Acme.test',
  extractedTitle: 'Backend Engineer',
  techRequirements: [
    {
      technology: { code: 'ts', text: 'TypeScript' },
      kind: 'main',
      importance: 9,
    },
    {
      technology: { code: 'pg', text: 'Postgres' },
      kind: 'must',
      importance: 7,
    },
  ],
  postingLanguages: { codes: ['en'], confident: true },
  skills: [
    { technology: 'ts', isMain: true },
    { technology: 'pg', isMain: false },
  ],
  techLabels: new Map([
    ['ts', 'TypeScript'],
    ['pg', 'Postgres'],
  ]),
  position: 'Backend engineer',
  yearsOfExperience: 7,
  otherLanguages: 'translate',
  ...over,
});

const meta = {
  model: 'm',
  providerRequestId: null,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  costUsd: 0,
  latencyMs: 0,
};

/** The writer's and the translator's model: one answer (or throw) per call kind. */
class FakeModel {
  writes = 0;
  translations = 0;
  writer: () => unknown = () => EN_OUT;
  translator: () => unknown = () => FR_TEMPLATE;
  readonly model = {
    generate: async (_input: unknown, req: { schema: unknown }) => {
      if (req.schema === translationSchema) {
        this.translations += 1;
        return { output: this.translator(), meta };
      }
      this.writes += 1;
      return { output: this.writer(), meta };
    },
  } as unknown as ExtractionModel;
}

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
    /** An automatic row comes drafted (DRAFTED) unless this is false. */
    drafted?: boolean;
    draftInput?: Partial<Omit<DraftInput, 'id' | 'userId'>>;
    otherLanguages?: 'translate' | 'as_is';
    mailServer?: MailServerCheck;
  } = {},
) {
  now = T0;
  const ciphertext = encryptToken('rt-secret', cfg.tokenKey);
  const repo = new MemoryEmailSendsRepository(clock);
  const source = opts.source ?? 'auto';
  repo.add({
    id: ROW,
    userId: USER,
    source,
    dueAt: T0,
    createdAt: T0,
    draft:
      source === 'auto' && opts.drafted !== false
        ? structuredClone(DRAFTED)
        : null,
    draftInput: draftInput({
      otherLanguages: opts.otherLanguages ?? 'translate',
      ...opts.draftInput,
    }),
    input: {
      toAddress: 'Jobs@Acme.test',
      roleTitle: 'Senior Backend Engineer',
      company: null,
      postedAt: opts.postedAt === undefined ? T0 : opts.postedAt,
      from: 'sam@gmail.com',
      refreshTokenCiphertext: ciphertext,
      template: opts.template ?? DEFAULT_TEMPLATE,
      templateFromProfile: false,
      profileId: PROFILE,
      profile: {
        position: 'Backend engineer',
        yearsOfExperience: 7,
        noticePeriodDays: 30,
      },
      otherLanguages: opts.otherLanguages ?? 'translate',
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
  const processor = new MemoryProcessorRepository(clock);
  processor.addJob({
    id: POST,
    kind: 'post',
    postSources: [postDetail({ text: EN_POST })],
  });
  processor.addJob({
    id: POST2,
    kind: 'post',
    postSources: [postDetail({ text: FR_POST })],
  });
  const fake = new FakeModel();
  const drafts = new EmailDraftService(
    repo,
    new EmailWriter(fake.model),
    processor,
    fake.model,
    opts.mailServer ?? (async () => 'yes'),
  );
  const service = new EmailSendService(
    repo,
    gate,
    tokens,
    gmail,
    storage,
    connections,
    drafts,
    opts.mailServer ?? (async () => 'yes'),
    clock,
  );
  return {
    repo,
    storage,
    connections,
    google,
    tokens,
    gmail,
    service,
    fake,
    processor,
  };
}

const row = (repo: MemoryEmailSendsRepository) => repo.rows.get(ROW)!;

/** The role title as a hand row (roleTitle) and as a drafted automatic row (the slots) carry it. */
function setTitle(repo: MemoryEmailSendsRepository, title: string): void {
  const r = row(repo);
  r.input.roleTitle = title;
  if (r.draft) r.draft.slots.title = title;
}

// Quiet: the tests that check the logs spy on the service's logger.
beforeEach(() => {
  for (const level of ['log', 'warn'] as const)
    vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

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

  it('auto row, no mail server at send time: held no_mail_server, skipped, nothing sent', async () => {
    const asked: string[] = [];
    const { repo, gmail, service } = await setup({
      mailServer: async (a) => {
        asked.push(a);
        return 'no';
      },
    });
    expect(await service.send(ROW)).toEqual({
      result: 'skipped',
      userId: USER,
    });
    expect(repo.calls).toContain('recordHeld:no_mail_server');
    expect(row(repo)).toMatchObject({
      status: 'held',
      reason: 'no_mail_server',
    });
    expect(asked).toContain('Jobs@Acme.test');
    expect(gmail.calls).toHaveLength(0);
  });

  it('hand row, no mail server: skipped no_mail_server, no hold, nothing sent', async () => {
    const { repo, gmail, service } = await setup({
      source: 'hand',
      mailServer: async () => 'no',
    });
    expect(await service.send(ROW)).toEqual({
      result: 'skipped',
      userId: USER,
    });
    expect(repo.calls).toContain('recordSkipped:no_mail_server');
    expect(repo.calls.some((c) => c.startsWith('recordHeld'))).toBe(false);
    expect(row(repo)).toMatchObject({
      status: 'skipped',
      reason: 'no_mail_server',
    });
    expect(gmail.calls).toHaveLength(0);
  });

  it('unknown mail server: sent as usual', async () => {
    const { gmail, service } = await setup({
      mailServer: async () => 'unknown',
    });
    expect((await service.send(ROW)).result).toBe('sent');
    expect(gmail.calls).toHaveLength(1);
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
      draft: structuredClone(DRAFTED),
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
    setTitle(repo, 'x'.repeat(200));
    expect(await service.send(ROW)).toEqual({ result: 'failed', userId: USER });
    expect(row(repo).lastError).toBe('template invalid');
    expect(gmail.calls).toHaveLength(0);
  });

  it('hand: fills {company} from the role job and drops the fit part', async () => {
    const { repo, service } = await setup({ source: 'hand' });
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

  it('hand: a bare {company} with no company fails once with missing company', async () => {
    const { repo, gmail, service } = await setup({
      source: 'hand',
      template: { subject: 'Hi {role}', body: 'At {company}' },
    });
    expect(await service.send(ROW)).toEqual({ result: 'failed', userId: USER });
    expect(row(repo).status).toBe('failed');
    expect(row(repo).lastError).toBe('missing company');
    expect(gmail.calls).toHaveLength(0);
  });

  it('hand: a role title with braces renders and sends as written', async () => {
    const { repo, gmail, service } = await setup({ source: 'hand' });
    setTitle(repo, 'Engineer {Remote}');
    expect(await service.send(ROW)).toEqual({ result: 'sent', userId: USER });
    expect(row(repo).sent?.subject).toBe('Application to Engineer {Remote}');
    expect(row(repo).sent?.body).toContain(
      'regarding the Engineer {Remote} position',
    );
    expect(gmail.calls).toHaveLength(1);
  });

  it('a role title with a line break: failed with template invalid', async () => {
    const { repo, gmail, service } = await setup();
    setTitle(repo, 'Engineer\nBcc: x@y.z');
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
    expect(repo.calls).toEqual([
      'needsDraft',
      'loadForTranslation',
      'claim',
      'loadForSend',
      'recordFailure',
    ]);
    expect(row(repo).status).toBe('sending');
    expect(gmail.calls).toHaveLength(1);
  });

  it('a holdNoGmail that throws is not followed by another write', async () => {
    const { repo, google, gmail, service } = await setup();
    google.results = [{ ok: false, kind: 'invalid_grant', status: 400 }];
    repo.failNext.holdNoGmail = new Error('connection lost');
    expect((await service.send(ROW)).result).toBe('uncertain');
    expect(repo.calls).toEqual([
      'needsDraft',
      'loadForTranslation',
      'claim',
      'loadForSend',
      'holdNoGmail',
    ]);
    expect(gmail.calls).toHaveLength(0);
  });

  it('a recordEngineRetry that throws leaves the row sending', async () => {
    const { repo, storage, service } = await setup();
    storage.get = () => Promise.reject(new Error('storage down'));
    repo.failNext.recordEngineRetry = new Error('connection lost');
    expect((await service.send(ROW)).result).toBe('uncertain');
    expect(repo.calls).toEqual([
      'needsDraft',
      'loadForTranslation',
      'claim',
      'loadForSend',
      'recordEngineRetry',
    ]);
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

describe('EmailSendService.send: drafting and the language', () => {
  /** A second undrafted French row of the user, on its own post. */
  function addFrenchRow(repo: MemoryEmailSendsRepository): void {
    const first = row(repo);
    repo.add({
      id: ROW2,
      userId: USER,
      source: 'auto',
      dueAt: now,
      createdAt: now,
      draftInput: draftInput({
        jobId: POST2,
        postJobId: POST2,
        postingLanguages: { codes: ['fr'], confident: true },
        extractedTitle: 'Développeur Back-end',
      }),
      input: structuredClone(first.input),
    });
  }

  const french = {
    drafted: false,
    draftInput: {
      jobId: POST2,
      postJobId: POST2,
      postingLanguages: { codes: ['fr'], confident: true },
      extractedTitle: 'Développeur Back-end',
    },
  };

  it('drafts then sends exactly the rendered slots', async () => {
    const { repo, gmail, fake, service } = await setup({ drafted: false });
    expect(await service.send(ROW)).toEqual({ result: 'sent', userId: USER });
    expect(fake.writes).toBe(1);
    expect(row(repo).draft?.language).toBe('en');
    const expected = renderTemplate(DEFAULT_TEMPLATE, {
      role: 'Senior Backend Engineer',
      company: 'Northwind Labs',
      fit: EN_OUT.fit!,
      name: 'Sam Sender',
      linkedin: 'https://www.linkedin.com/in/sam',
    });
    expect(row(repo).sent).toMatchObject({
      subject: 'Application to Senior Backend Engineer at Northwind Labs',
      body: expected.body,
    });
    expect(expected.body).toContain(`\n${EN_OUT.fit} Based on your needs`);
    expect(gmail.calls).toHaveLength(1);
    // Drafted before the claim, never inside it.
    expect(repo.calls.indexOf('recordDraft')).toBeLessThan(
      repo.calls.indexOf('claim'),
    );
  });

  it('holds needs_answers and saves questions', async () => {
    const { repo, gmail, fake, service } = await setup({ drafted: false });
    fake.writer = () => ({
      ...EN_OUT,
      questions: [
        { quote: 'remote in Europe', required: 'yes', why: 'must say' },
        { quote: 'TypeScript and Postgres', required: 'unsure', why: 'maybe' },
      ],
    });
    expect(await service.send(ROW)).toEqual({
      result: 'skipped',
      userId: USER,
    });
    expect(row(repo)).toMatchObject({
      status: 'held',
      reason: 'needs_answers',
    });
    expect(row(repo).questions).toEqual([
      { quote: 'remote in Europe', required: 'yes', why: 'must say' },
      { quote: 'TypeScript and Postgres', required: 'unsure', why: 'maybe' },
    ]);
    expect(repo.calls).not.toContain('claim');
    expect(gmail.calls).toHaveLength(0);
  });

  it('defers on a transient model error and holds draft_failed at 5', async () => {
    const { repo, gmail, fake, service } = await setup({ drafted: false });
    fake.writer = () => {
      throw new TransientModelError('timeout');
    };
    for (let i = 1; i <= 4; i += 1) {
      expect(await service.send(ROW)).toEqual({
        result: 'retry',
        userId: USER,
      });
      expect(row(repo)).toMatchObject({ status: 'pending', draftAttempts: i });
      now = row(repo).dueAt;
    }
    expect(await service.send(ROW)).toEqual({
      result: 'skipped',
      userId: USER,
    });
    expect(row(repo)).toMatchObject({ status: 'held', reason: 'draft_failed' });
    expect(fake.writes).toBe(5);
    expect(repo.calls).not.toContain('claim');
    expect(gmail.calls).toHaveLength(0);
  });

  it('a usage limit retries later without counting a try', async () => {
    const { repo, fake, service } = await setup({ drafted: false });
    fake.writer = () => {
      throw new UsageLimitError('limit', null);
    };
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(row(repo)).toMatchObject({ status: 'pending', draftAttempts: 0 });
    expect(row(repo).dueAt).toEqual(new Date(T0.getTime() + 5 * MIN));
  });

  it('translates once and sends the French email', async () => {
    const { repo, gmail, fake, service } = await setup(french);
    fake.writer = () => FR_OUT;
    expect(await service.send(ROW)).toEqual({ result: 'sent', userId: USER });
    expect(fake.translations).toBe(1);
    expect(repo.templates).toEqual([
      {
        userId: USER,
        profileId: null,
        language: 'fr',
        template: FR_TEMPLATE,
        translated: true,
      },
    ]);
    expect(row(repo).sent?.subject).toBe(
      'Candidature au poste de Développeur Back-end confirmé chez Atelier Lumen',
    );
    expect(row(repo).sent?.body).toContain(FR_OUT.fit);
    expect(gmail.calls).toHaveLength(1);
  });

  it('reuses a saved translation', async () => {
    const { repo, gmail, fake, service } = await setup(french);
    fake.writer = () => FR_OUT;
    expect((await service.send(ROW)).result).toBe('sent');
    addFrenchRow(repo);
    expect(await service.send(ROW2)).toEqual({ result: 'sent', userId: USER });
    expect(fake.writes).toBe(2);
    expect(fake.translations).toBe(1);
    expect(repo.templates).toHaveLength(1);
    expect(repo.rows.get(ROW2)!.sent?.subject).toBe(
      'Candidature au poste de Développeur Back-end confirmé chez Atelier Lumen',
    );
    expect(gmail.calls).toHaveLength(2);
  });

  it("a profile override's translation is saved as that profile's", async () => {
    const { repo, fake, service } = await setup(french);
    fake.writer = () => FR_OUT;
    row(repo).input.templateFromProfile = true;
    expect((await service.send(ROW)).result).toBe('sent');
    expect(repo.templates.map((t) => t.profileId)).toEqual([PROFILE]);
  });

  it('as_is writes the fit line in en', async () => {
    const { repo, gmail, fake, service } = await setup({
      ...french,
      otherLanguages: 'as_is',
    });
    fake.writer = () => ({ ...EN_OUT, company: 'Atelier Lumen' });
    expect(await service.send(ROW)).toEqual({ result: 'sent', userId: USER });
    expect(row(repo).draft?.language).toBe('en');
    expect(fake.translations).toBe(0);
    // The post's title is French; the writer's English one is not in it: Extract's title.
    expect(row(repo).sent?.subject).toBe(
      'Application to Développeur Back-end at Atelier Lumen',
    );
    expect(row(repo).sent?.body).toContain(EN_OUT.fit);
    expect(gmail.calls).toHaveLength(1);
  });

  it('translation_failed holds', async () => {
    const { repo, gmail, fake, service } = await setup(french);
    fake.writer = () => FR_OUT;
    fake.translator = () => ({
      ...FR_TEMPLATE,
      body: FR_TEMPLATE.body.replace('{linkedin}', ''),
    });
    expect(await service.send(ROW)).toEqual({
      result: 'skipped',
      userId: USER,
    });
    expect(row(repo)).toMatchObject({
      status: 'held',
      reason: 'translation_failed',
    });
    expect(repo.templates).toEqual([]);
    expect(gmail.calls).toHaveLength(0);
  });

  it('bad translator output holds translation_failed too', async () => {
    const { repo, fake, service } = await setup(french);
    fake.writer = () => FR_OUT;
    fake.translator = () => {
      throw new ModelOutputError('bad json');
    };
    expect((await service.send(ROW)).result).toBe('skipped');
    expect(row(repo).reason).toBe('translation_failed');
  });

  it('a translator usage limit delays the row 5 minutes before the claim, no try counted', async () => {
    const { repo, gmail, fake, service } = await setup(french);
    fake.writer = () => FR_OUT;
    fake.translator = () => {
      throw new UsageLimitError('limit', null);
    };
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(row(repo)).toMatchObject({
      status: 'pending',
      attempts: 0,
      draftAttempts: 0,
      lastError: 'UsageLimitError',
    });
    expect(row(repo).draft?.language).toBe('fr');
    expect(row(repo).dueAt).toEqual(new Date(T0.getTime() + 5 * MIN));
    expect(repo.calls).not.toContain('claim');
    expect(gmail.calls).toHaveLength(0);
  });

  it('a translator with no Claude credential delays the row, no try counted', async () => {
    const { repo, fake, service } = await setup(french);
    fake.writer = () => FR_OUT;
    fake.translator = () => {
      throw new ProviderUnavailableError('no claude credential');
    };
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(row(repo)).toMatchObject({ status: 'pending', draftAttempts: 0 });
    expect(row(repo).dueAt).toEqual(new Date(T0.getTime() + 5 * MIN));
  });

  it('a transient translator error counts a try; the 5th holds draft_failed', async () => {
    const { repo, gmail, fake, service } = await setup(french);
    fake.writer = () => FR_OUT;
    fake.translator = () => {
      throw new TransientModelError('timeout');
    };
    for (let i = 1; i <= 4; i += 1) {
      expect(await service.send(ROW)).toEqual({
        result: 'retry',
        userId: USER,
      });
      expect(row(repo)).toMatchObject({ status: 'pending', draftAttempts: i });
      now = row(repo).dueAt;
    }
    expect(await service.send(ROW)).toEqual({
      result: 'skipped',
      userId: USER,
    });
    expect(row(repo)).toMatchObject({ status: 'held', reason: 'draft_failed' });
    // Drafted once; only the translation was tried again.
    expect(fake.writes).toBe(1);
    expect(fake.translations).toBe(5);
    expect(repo.calls).not.toContain('claim');
    expect(gmail.calls).toHaveLength(0);
  });

  it('a translation gone by the send holds translation_failed', async () => {
    const { repo, gmail, fake, service } = await setup(french);
    fake.writer = () => FR_OUT;
    // Saved before the claim, deleted before the send.
    repo.saveTranslation = async () => undefined;
    expect(await service.send(ROW)).toEqual({
      result: 'skipped',
      userId: USER,
    });
    expect(row(repo)).toMatchObject({
      status: 'held',
      reason: 'translation_failed',
      attempts: 1,
    });
    expect(gmail.calls).toHaveLength(0);
  });

  it('a step that throws before the claim defers the row with a try', async () => {
    const { repo, gmail, service } = await setup({ drafted: false });
    repo.loadForDraft = async () => {
      throw new Error('db down');
    };
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: null });
    expect(row(repo)).toMatchObject({
      status: 'pending',
      draftAttempts: 1,
      lastError: 'Error',
    });
    expect(repo.calls).not.toContain('claim');
    expect(gmail.calls).toHaveLength(0);
  });

  it('a post gone before the draft defers the row with a try', async () => {
    const { repo, processor, service } = await setup({ drafted: false });
    processor.jobs.delete(POST);
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(row(repo)).toMatchObject({
      draftAttempts: 1,
      lastError: 'post missing',
    });
  });

  it('a row not yet due is not drafted', async () => {
    const { repo, fake, service } = await setup({ drafted: false });
    row(repo).dueAt = new Date(T0.getTime() + MIN);
    expect(await service.send(ROW)).toEqual({ result: 'none', userId: null });
    expect(fake.writes).toBe(0);
  });

  it.each([
    ['a placeholder', 'Engineer {Remote}'],
    ['an optional bracket', 'Engineer [[x]]'],
    ['a blank', 'Engineer ___'],
  ])(
    'auto: %s left in the rendered email holds check_failed',
    async (_l, title) => {
      const { repo, gmail, service } = await setup();
      setTitle(repo, title);
      expect(await service.send(ROW)).toEqual({
        result: 'skipped',
        userId: USER,
      });
      expect(row(repo)).toMatchObject({
        status: 'held',
        reason: 'check_failed',
      });
      expect(gmail.calls).toHaveLength(0);
    },
  );

  it("auto: a ___ in the user's own template text goes out", async () => {
    const { repo, service } = await setup({
      template: { subject: 'Hi {role}', body: 'Ref ___ for {name}' },
    });
    expect((await service.send(ROW)).result).toBe('sent');
    expect(row(repo).sent?.body).toBe('Ref ___ for Sam Sender');
  });

  it('auto: a ___ in the company holds check_failed', async () => {
    const { repo, service } = await setup();
    row(repo).draft!.slots.company = 'Acme ___';
    expect((await service.send(ROW)).result).toBe('skipped');
    expect(row(repo).reason).toBe('check_failed');
  });

  it('auto: a lone bracket in the title goes out', async () => {
    const { repo, service } = await setup();
    setTitle(repo, 'Engineer [Remote]');
    expect((await service.send(ROW)).result).toBe('sent');
    expect(row(repo).sent?.subject).toBe('Application to Engineer [Remote]');
  });

  it('wrong_language holds', async () => {
    const { repo, gmail, fake, service } = await setup(french);
    fake.writer = () => FR_OUT;
    // A "French" template the user wrote in English.
    repo.templates.push({
      userId: USER,
      profileId: null,
      language: 'fr',
      template: DEFAULT_TEMPLATE,
      translated: false,
    });
    expect(await service.send(ROW)).toEqual({
      result: 'skipped',
      userId: USER,
    });
    expect(row(repo)).toMatchObject({
      status: 'held',
      reason: 'wrong_language',
    });
    expect(fake.translations).toBe(0);
    expect(gmail.calls).toHaveLength(0);
  });

  it('a short email in the expected language goes out', async () => {
    const { service } = await setup({
      template: {
        subject: 'Application to {role}',
        body: 'We are hiring a senior backend engineer who will build and run payment services with our small team.',
      },
    });
    expect((await service.send(ROW)).result).toBe('sent');
  });

  it('a short email in another language holds wrong_language', async () => {
    const { repo, gmail, service } = await setup({
      template: {
        subject: 'Application to {role}',
        body: 'Nous recherchons un développeur backend senior pour rejoindre notre équipe de paiement à Casablanca.',
      },
    });
    await service.send(ROW);
    expect(row(repo)).toMatchObject({
      status: 'held',
      reason: 'wrong_language',
    });
    expect(gmail.calls).toHaveLength(0);
  });

  it('unconfident language uses en', async () => {
    const { repo, gmail, fake, service } = await setup({
      drafted: false,
      template: { subject: 'Hi {role}', body: 'Bonjour {name}' },
      draftInput: {
        jobId: POST2,
        postJobId: POST2,
        postingLanguages: { codes: ['fr'], confident: false },
      },
    });
    fake.writer = () => FR_OUT;
    expect(await service.send(ROW)).toEqual({ result: 'sent', userId: USER });
    expect(row(repo).draft?.language).toBe('en');
    expect(fake.translations).toBe(0);
    // The body is too short for the detector to be sure: the check passes.
    expect(row(repo).sent?.body).toBe('Bonjour Sam Sender');
    expect(gmail.calls).toHaveLength(1);
  });

  it('hand rows never draft', async () => {
    const { repo, gmail, fake, service } = await setup({ source: 'hand' });
    expect(await service.send(ROW)).toEqual({ result: 'sent', userId: USER });
    expect(fake.writes).toBe(0);
    expect(repo.calls).not.toContain('loadForDraft');
    expect(row(repo).draft).toBeNull();
    expect(gmail.calls).toHaveLength(1);
  });

  it('gate off: no draft, the claim holds as before', async () => {
    const { repo, fake, service } = await setup({ on: false, drafted: false });
    expect(await service.send(ROW)).toEqual({ result: 'held', userId: USER });
    expect(fake.writes).toBe(0);
    expect(row(repo).status).toBe('pending');
  });

  it('a claim refusing an undrafted row (not_drafted) retries', async () => {
    const { repo, gmail, service } = await setup({ drafted: false });
    // A rule blocked the row at draft time; it cleared before the claim.
    row(repo).draftInput = null;
    const before = row(repo).dueAt;
    expect(await service.send(ROW)).toEqual({ result: 'retry', userId: USER });
    expect(row(repo)).toMatchObject({ status: 'pending', attempts: 0 });
    expect(row(repo).dueAt).toEqual(before);
    expect(gmail.calls).toHaveLength(0);
  });

  it('auto: a bare {company} with no company holds check_failed', async () => {
    const { repo, gmail, service } = await setup({
      template: { subject: 'Hi {role}', body: 'At {company}' },
    });
    expect(await service.send(ROW)).toEqual({
      result: 'skipped',
      userId: USER,
    });
    expect(row(repo)).toMatchObject({ status: 'held', reason: 'check_failed' });
    expect(gmail.calls).toHaveLength(0);
  });

  it('a required subject replaces the template subject, filled', async () => {
    const { repo, service } = await setup();
    row(repo).draft!.slots.requiredSubject = {
      quote: 'Subject: [Role] - [Name] - [Notice]',
      template: 'Subject: {role} - {name} - {notice}',
    };
    expect((await service.send(ROW)).result).toBe('sent');
    expect(row(repo).sent?.subject).toBe(
      'Subject: Senior Backend Engineer - Sam Sender - 30 days',
    );
  });

  it('a required subject that cannot be filled holds needs_answers', async () => {
    const { repo, gmail, service } = await setup();
    row(repo).draft!.slots.requiredSubject = {
      quote: '[Role] at [Company]',
      template: '{role} at {company}',
    };
    expect((await service.send(ROW)).result).toBe('skipped');
    expect(row(repo)).toMatchObject({
      status: 'held',
      reason: 'needs_answers',
    });
    expect(gmail.calls).toHaveLength(0);
  });

  it('logs ids and codes only', async () => {
    const { repo, service, fake } = await setup(french);
    fake.writer = () => FR_OUT;
    fake.translator = () => ({ subject: 'x', body: 'y' });
    const lines: string[] = [];
    const drafts = (service as unknown as { drafts: { logger: object } })
      .drafts;
    for (const target of [
      (service as unknown as { logger: object }).logger,
      drafts.logger,
    ])
      for (const level of ['log', 'warn'] as const)
        vi.spyOn(
          target as Record<string, (m: unknown) => void>,
          level,
        ).mockImplementation((m: unknown) => void lines.push(String(m)));
    await service.send(ROW);
    expect(row(repo).reason).toBe('translation_failed');
    const all = lines.join('\n');
    expect(all).toContain(ROW);
    expect(all).toContain('translation_failed');
    for (const text of ['Atelier', 'Candidature', 'Bonjour', 'jobs@', 'Sam'])
      expect(all).not.toContain(text);
  });
});
