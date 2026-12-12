import { Logger } from '@nestjs/common';
import { DEFAULT_TEMPLATE } from '@xjobs/email';
import {
  ClaudeAuthError,
  type ExtractionModel,
  ModelOutputError,
  ProviderUnavailableError,
  TransientModelError,
  UsageLimitError,
} from 'src/modules/processor';
import { postDetail } from 'src/modules/processor/rules/post-input.testing';
import { MemoryProcessorRepository } from 'src/modules/processor/testing/fakes';
import type { DraftInput } from '../repositories/email-sends.repository';
import {
  type MemoryInput,
  MemoryEmailSendsRepository,
} from '../repositories/testing/memory-email-sends.repository';
import { EmailWriter } from '../writer/email-writer';
import type { WriterOutput } from '../writer/slots';
import { EmailDraftService } from './email-draft.service';
import type { MailServerCheck } from './mail-server';

const USER = '00000000-0000-7000-8000-0000000000a1';
const ROW = '00000000-0000-7000-8000-0000000000e1';
const POST = '00000000-0000-7000-8000-0000000000b1';
const ROLE = '00000000-0000-7000-8000-0000000000b2';
const PROFILE = '00000000-0000-7000-8000-0000000000c1';
const T0 = new Date('2026-12-01T10:00:00.000Z');
let now = T0;
const POST_TEXT =
  'Northwind Labs is hiring a Senior Backend Engineer. TypeScript and Postgres. Remote in Europe.';

const meta = {
  model: 'm',
  providerRequestId: null,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  costUsd: 0,
  latencyMs: 0,
};

const OUT: WriterOutput = {
  company: 'Northwind Labs',
  titleAsPosted: 'Senior Backend Engineer',
  requiredSubject: null,
  fit: 'I have built TypeScript services on Postgres for 7 years.',
  questions: [],
};

const sendInput: MemoryInput = {
  toAddress: 'jobs@northwind.test',
  roleTitle: 'Senior Backend Engineer',
  company: null,
  postedAt: T0,
  from: 'sam@gmail.com',
  refreshTokenCiphertext: 'c',
  template: DEFAULT_TEMPLATE,
  templateFromProfile: false,
  profileId: PROFILE,
  profile: {
    position: 'Backend engineer',
    yearsOfExperience: 7,
    noticePeriodDays: 30,
  },
  otherLanguages: 'translate',
  values: { name: 'Sam', linkedin: 'https://www.linkedin.com/in/sam' },
  resume: { key: 'k', filename: 'sam.pdf' },
  matchReasons: [],
};

const draftInput = (
  over: Partial<Omit<DraftInput, 'id' | 'userId'>> = {},
): Omit<DraftInput, 'id' | 'userId'> => ({
  jobId: ROLE,
  postJobId: POST,
  profileId: PROFILE,
  toAddress: 'jobs@northwind.test',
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
    ['go', 'Go'],
  ]),
  position: 'Backend engineer',
  yearsOfExperience: 7,
  otherLanguages: 'translate',
  ...over,
});

function setup(
  opts: {
    out?: WriterOutput | (() => never);
    input?: Partial<Omit<DraftInput, 'id' | 'userId'>>;
    source?: 'auto' | 'hand';
    mailServer?: MailServerCheck;
  } = {},
) {
  now = T0;
  const repo = new MemoryEmailSendsRepository(() => now);
  repo.add({
    id: ROW,
    userId: USER,
    source: opts.source ?? 'auto',
    dueAt: T0,
    createdAt: T0,
    input: sendInput,
    draftInput: draftInput(opts.input),
  });
  const processor = new MemoryProcessorRepository(() => T0);
  processor.addJob({
    id: POST,
    kind: 'post',
    postSources: [postDetail({ text: POST_TEXT })],
  });
  const calls: Parameters<ExtractionModel['generate']>[] = [];
  const model = {
    generate: (...args: Parameters<ExtractionModel['generate']>) => {
      calls.push(args);
      const out = opts.out ?? OUT;
      return Promise.resolve({
        output: typeof out === 'function' ? out() : out,
        meta,
      });
    },
  } as ExtractionModel;
  const service = new EmailDraftService(
    repo,
    new EmailWriter(model),
    processor,
    model,
    opts.mailServer ?? (async () => 'yes'),
  );
  return { repo, service, calls, row: () => repo.rows.get(ROW)! };
}

describe('EmailDraftService.draft', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn'] as const)
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('drafts: the checked slots, the language and the questions', async () => {
    const s = setup({
      out: {
        ...OUT,
        questions: [{ quote: 'Remote in Europe', required: 'no', why: 'x' }],
      },
    });
    expect(await s.service.draft(ROW)).toEqual({
      result: 'drafted',
      userId: USER,
    });
    expect(s.row().status).toBe('pending');
    expect(s.row().draft).toEqual({
      language: 'en',
      slots: {
        company: 'Northwind Labs',
        title: 'Senior Backend Engineer',
        requiredSubject: null,
        fit: OUT.fit,
        tech: ['TypeScript', 'Postgres'],
      },
    });
    expect(s.row().questions).toEqual([
      { quote: 'Remote in Europe', required: 'no', why: 'x' },
    ]);
    // The writer read the post text, the language, the picked technologies and the profile.
    const d = s.calls[0][0].description;
    expect(d).toContain(POST_TEXT);
    expect(d).toContain('Language: en');
    expect(d).toContain('TypeScript, Postgres');
    expect(d).toContain('Backend engineer');
  });

  it('holds needs_answers and saves questions', async () => {
    const s = setup({
      out: {
        ...OUT,
        questions: [
          {
            quote: 'Remote in Europe',
            required: 'yes',
            why: 'must answer',
          },
        ],
      },
    });
    expect(await s.service.draft(ROW)).toEqual({
      result: 'held',
      userId: USER,
    });
    expect(s.row()).toMatchObject({ status: 'held', reason: 'needs_answers' });
    expect(s.row().questions).toEqual([
      { quote: 'Remote in Europe', required: 'yes', why: 'must answer' },
    ]);
    // One call: the draft and the hold together.
    expect(s.repo.calls).toContain('recordDraft:needs_answers');
    expect(s.row().draft).not.toBeNull();
  });

  it('drafts a fit line naming an unpicked technology as written (unchecked)', async () => {
    const s = setup({ out: { ...OUT, fit: 'I write Go and TypeScript.' } });
    expect((await s.service.draft(ROW)).result).toBe('drafted');
    expect(s.row()).toMatchObject({ status: 'pending' });
    expect(s.row().draft?.slots.fit).toBe('I write Go and TypeScript.');
  });

  it('defers on a transient model error and holds draft_failed at 5', async () => {
    const s = setup({
      out: () => {
        throw new TransientModelError('timeout');
      },
    });
    for (let i = 1; i <= 4; i += 1) {
      expect(await s.service.draft(ROW)).toEqual({
        result: 'deferred',
        userId: USER,
      });
      expect(s.row()).toMatchObject({
        status: 'pending',
        draftAttempts: i,
        lastError: 'TransientModelError',
      });
      expect(s.row().dueAt).toEqual(new Date(now.getTime() + 5 * 60_000));
      now = s.row().dueAt;
    }
    expect(await s.service.draft(ROW)).toEqual({
      result: 'held',
      userId: USER,
    });
    expect(s.row()).toMatchObject({
      status: 'held',
      reason: 'draft_failed',
      draftAttempts: 5,
    });
  });

  it('bad output counts a try too', async () => {
    const s = setup({
      out: () => {
        throw new ModelOutputError('bad json');
      },
    });
    expect((await s.service.draft(ROW)).result).toBe('deferred');
    expect(s.row().draftAttempts).toBe(1);
  });

  it.each([
    ['a usage limit', () => new UsageLimitError('limit', null)],
    ['an auth failure', () => new ClaudeAuthError()],
    [
      'a missing credential or binary',
      () => new ProviderUnavailableError('no claude credential'),
    ],
  ])('%s delays without counting a try', async (_label, make) => {
    const s = setup({
      out: () => {
        throw make();
      },
    });
    for (let i = 0; i < 6; i += 1) {
      now = s.row().dueAt;
      expect((await s.service.draft(ROW)).result).toBe('deferred');
      expect(s.row().dueAt).toEqual(new Date(now.getTime() + 5 * 60_000));
    }
    expect(s.row()).toMatchObject({ status: 'pending', draftAttempts: 0 });
    expect(s.repo.calls).not.toContain('deferDraft');
  });

  it("the post's language when confident", async () => {
    const s = setup({
      input: { postingLanguages: { codes: ['fr', 'en'], confident: true } },
    });
    await s.service.draft(ROW);
    expect(s.calls[0][0].description).toContain('Language: fr');
    expect(s.row().draft?.language).toBe('fr');
  });

  it('unconfident language uses en', async () => {
    const s = setup({
      input: { postingLanguages: { codes: ['fr'], confident: false } },
    });
    await s.service.draft(ROW);
    expect(s.calls[0][0].description).toContain('Language: en');
    expect(s.row().draft?.language).toBe('en');
  });

  it('no facts: en, and no technology picked', async () => {
    const s = setup({
      input: { postingLanguages: null, techRequirements: [] },
    });
    await s.service.draft(ROW);
    expect(s.calls[0][0].description).toContain('Language: en');
    expect(s.calls[0][0].description).toContain('Technologies to name: none');
  });

  it('as_is writes the fit line in en when there is no template in the language', async () => {
    const s = setup({
      input: {
        postingLanguages: { codes: ['fr'], confident: true },
        otherLanguages: 'as_is',
      },
    });
    await s.service.draft(ROW);
    expect(s.calls[0][0].description).toContain('Language: en');
    expect(s.row().draft?.language).toBe('en');
  });

  it('as_is with a template in the language writes it in that language', async () => {
    const s = setup({
      input: {
        postingLanguages: { codes: ['fr'], confident: true },
        otherLanguages: 'as_is',
      },
    });
    s.repo.templates.push({
      userId: USER,
      profileId: null,
      language: 'fr',
      template: DEFAULT_TEMPLATE,
      translated: false,
    });
    await s.service.draft(ROW);
    expect(s.row().draft?.language).toBe('fr');
  });

  it('no mail server: held no_mail_server, the writer never called, the check got the row address', async () => {
    const asked: string[] = [];
    const s = setup({
      mailServer: async (a) => {
        asked.push(a);
        return 'no';
      },
    });
    expect(await s.service.draft(ROW)).toEqual({
      result: 'held',
      userId: USER,
    });
    expect(s.repo.calls).toContain('recordHeld:no_mail_server');
    expect(s.row().status).toBe('held');
    expect(s.row().reason).toBe('no_mail_server');
    expect(s.calls).toHaveLength(0);
    expect(asked).toEqual(['jobs@northwind.test']);
  });

  it('unknown mail server: drafted as usual', async () => {
    const s = setup({ mailServer: async () => 'unknown' });
    expect((await s.service.draft(ROW)).result).toBe('drafted');
    expect(s.calls).toHaveLength(1);
  });

  it('none: a blocked row, a hand row or a drafted row; no writer call', async () => {
    const blocked = setup();
    blocked.row().draftInput = null;
    expect((await blocked.service.draft(ROW)).result).toBe('none');
    const hand = setup({ source: 'hand' });
    expect((await hand.service.draft(ROW)).result).toBe('none');
    const drafted = setup();
    await drafted.service.draft(ROW);
    expect((await drafted.service.draft(ROW)).result).toBe('none');
    expect(blocked.calls).toHaveLength(0);
    expect(hand.calls).toHaveLength(0);
    expect(drafted.calls).toHaveLength(1);
  });

  it('logs ids and codes only', async () => {
    const s = setup({
      out: {
        ...OUT,
        questions: [{ quote: 'Remote in Europe', required: 'yes', why: 'w' }],
      },
    });
    const lines: string[] = [];
    const logger = (s.service as unknown as { logger: object }).logger;
    for (const level of ['log', 'warn'] as const)
      vi.spyOn(
        logger as Record<string, (m: unknown) => void>,
        level,
      ).mockImplementation((m: unknown) => void lines.push(String(m)));
    await s.service.draft(ROW);
    const all = lines.join('\n');
    expect(all).toContain(ROW);
    for (const text of ['Northwind', 'TypeScript', 'Remote in Europe', 'Sam'])
      expect(all).not.toContain(text);
  });
});
