import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  BODY_MAX,
  renderTemplate,
  SUBJECT_MAX,
  type Template,
  usedPlaceholders,
  validateTemplate,
} from '@xjobs/email';
import type { GmailConfig } from 'src/config/environment.validation';
import {
  buildMime,
  GMAIL_CONFIG,
  GmailAccessTokens,
  GmailConnectionsRepository,
  GmailSendClient,
  type SendResult,
} from 'src/modules/gmail';
import {
  StorageObjectNotFoundError,
  StorageService,
} from 'src/modules/storage';
import { RESUMES_BUCKET } from 'src/modules/users/services/profiles.service';
import { EMAIL_CONFIG } from '../config/email.config';
import {
  EmailSendsRepository,
  type SendInput,
} from '../repositories/email-sends.repository';
import { EmailGateService } from './email-gate.service';

/** The clock; `new Date()` unless a test replaces it. */
export const EMAIL_CLOCK = Symbol('EMAIL_CLOCK');

/**
 * After a Gmail call: `sent`, `retry` (pending again on its backoff, or in a minute after an
 * engine error), `failed` (gave up), `uncertain` (the row was left `sending`: Gmail may have
 * sent it, or recording the outcome failed; email_recover_stuck marks it maybe sent after 5
 * minutes and it is never sent again). Nothing was sent for the rest: `skipped` (a rule skipped
 * the row), `held` (a hold, the kill switch, or no usable Gmail), `busy` (another row of the
 * user is sending), `gone` (the claimed row vanished), `none` (not pending or not due).
 */
export type EmailSendResult =
  | 'sent'
  | 'retry'
  | 'failed'
  | 'uncertain'
  | 'skipped'
  | 'held'
  | 'busy'
  | 'gone'
  | 'none';

export interface EmailSendOutcome {
  result: EmailSendResult;
  /**
   * The row's user, whose next due row may go now: set after a Gmail outcome, a retry, a skip
   * or a hold (the worker chains `nextDue` after `sent`, `retry`, `failed`, `skipped` and
   * `held`); null for `busy`, `gone` and `none`. Set after `uncertain` too, but never chained.
   */
  userId: string | null;
}

/** A deterministic problem found before Gmail: the row fails at once. */
class Fail extends Error {}
/** A blank value a placeholder in use needs: the next claim holds the row. */
class Later extends Error {}
/** A write of the row's outcome threw: nothing else may write it; recovery takes over. */
class WriteFailed extends Error {
  constructor(readonly write: string) {
    super(`${write} failed`);
  }
}

/** What goes out: not empty, within the TS lengths, a one-line subject. Braces may appear. */
function sendable(t: Template): boolean {
  return (
    t.subject.trim() !== '' &&
    t.body.trim() !== '' &&
    t.subject.length <= SUBJECT_MAX &&
    t.body.length <= BODY_MAX &&
    !/[\r\n]/.test(t.subject)
  );
}

/** Sends one email row: claim, render, attach, send, record. */
@Injectable()
export class EmailSendService {
  private readonly logger = new Logger(EmailSendService.name);

  constructor(
    private readonly repo: EmailSendsRepository,
    private readonly gate: EmailGateService,
    private readonly tokens: GmailAccessTokens,
    private readonly gmail: GmailSendClient,
    private readonly storage: StorageService,
    private readonly connections: GmailConnectionsRepository,
    @Inject(GMAIL_CONFIG) private readonly gmailConfig: GmailConfig | null,
    @Optional()
    @Inject(EMAIL_CLOCK)
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Claims, sends and records one row. Gmail is called at most once per claim, twice only
   * when it answers 401 to the first (a fresh token, then once more). It never throws after
   * the claim; once Gmail may have sent, or once an outcome write threw, the row is left
   * `sending` for recovery and nothing else is written or sent.
   */
  async send(id: string): Promise<EmailSendOutcome> {
    const claim = await this.repo.claim(id, this.gate.on());
    if (claim.result === 'skipped' || claim.result === 'held')
      return { result: claim.result, userId: claim.userId };
    if (claim.result !== 'sending')
      return { result: claim.result, userId: null };
    const userId = claim.userId;
    const state = { mayHaveSent: false };
    try {
      return await this.sendClaimed(id, state);
    } catch (error) {
      if (error instanceof WriteFailed || state.mayHaveSent) {
        const why =
          error instanceof WriteFailed
            ? `${error.write} threw`
            : 'a write after the Gmail call threw';
        this.logger.warn(
          `Email ${id} (user ${userId}): ${why}; left sending for recovery`,
        );
        return { result: 'uncertain', userId };
      }
      const kind = error instanceof Error ? error.name : typeof error;
      this.logger.warn(
        `Email ${id} (user ${userId}): engine error (${kind}), retrying in a minute`,
      );
      try {
        await this.repo.recordEngineRetry(id, 'engine error');
      } catch {
        this.logger.warn(
          `Email ${id} (user ${userId}): recordEngineRetry threw; left sending for recovery`,
        );
        return { result: 'uncertain', userId };
      }
      return { result: 'retry', userId };
    }
  }

  /** Runs an outcome write; a throw becomes WriteFailed so nothing writes the row again. */
  private async write(name: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch {
      throw new WriteFailed(name);
    }
  }

  private async sendClaimed(
    id: string,
    state: { mayHaveSent: boolean },
  ): Promise<EmailSendOutcome> {
    const input = await this.repo.loadForSend(id);
    if (!input) return { result: 'gone', userId: null };
    const { userId } = input;

    let prepared: { rendered: Template; resume: Buffer; filename: string };
    try {
      prepared = await this.prepare(input);
    } catch (error) {
      if (error instanceof Fail) return this.fail(input, error.message);
      if (error instanceof Later) {
        this.logger.warn(
          `Email ${id} (user ${userId}): a placeholder value is blank, back in a minute`,
        );
        await this.write('recordEngineRetry', () =>
          this.repo.recordEngineRetry(id, error.message),
        );
        return { result: 'retry', userId };
      }
      throw error;
    }

    let token = await this.tokens.get(userId);
    if (!token.ok) return this.tokenProblem(input, token);
    if (!input.from) return this.holdNoGmail(input, 'no connection');

    let raw: string;
    try {
      raw = buildMime({
        from: input.from,
        to: input.toAddress,
        subject: prepared.rendered.subject,
        body: prepared.rendered.body,
        attachment: {
          filename: prepared.filename,
          content: prepared.resume,
        },
      });
    } catch {
      return this.fail(input, 'bad address');
    }

    let result = await this.call(token.accessToken, raw, state);
    if (!result.ok && result.kind === 'invalid_grant') {
      // A 401: the cached token may be stale. A fresh one, then once more.
      this.tokens.forget(userId);
      token = await this.tokens.get(userId);
      if (!token.ok) return this.tokenProblem(input, token);
      result = await this.call(token.accessToken, raw, state);
      if (!result.ok && result.kind === 'invalid_grant') {
        // Gmail refuses a freshly refreshed token: the connection is unusable until the user
        // reconnects, so no row of the user keeps retrying it.
        await this.revoke(userId);
        return this.holdNoGmail(input, 'gmail 401 twice');
      }
    }

    if (result.ok) {
      await this.write('recordSent', () =>
        this.repo.recordSent(id, {
          subject: prepared.rendered.subject,
          body: prepared.rendered.body,
          filename: prepared.filename,
          messageId: result.messageId,
          threadId: result.threadId,
          matchReasons: input.matchReasons,
        }),
      );
      this.logger.log(`Email ${id} (user ${userId}) sent`);
      return { result: 'sent', userId };
    }
    if (result.kind === 'uncertain') {
      this.logger.warn(
        `Email ${id} (user ${userId}): uncertain Gmail outcome (HTTP ${result.status ?? 'none'}); left sending for recovery`,
      );
      return { result: 'uncertain', userId };
    }
    const error = `gmail ${result.status ?? 'network'}`;
    if (result.kind === 'transient') return this.retryOrFail(input, error);
    return this.fail(input, error);
  }

  /** Renders and validates the template and downloads the resume; throws Fail or Later. */
  private async prepare(
    input: SendInput,
  ): Promise<{ rendered: Template; resume: Buffer; filename: string }> {
    if (!validateTemplate(input.template).ok)
      throw new Fail('template invalid');
    const values = {
      role: (input.roleTitle ?? '').trim(),
      name: input.values.name.trim(),
      linkedin: input.values.linkedin.trim(),
    };
    for (const p of usedPlaceholders(input.template)) {
      if (values[p] !== '') continue;
      // No rule holds a role without a title; name and linkedin are the claim's holds.
      if (p === 'role') throw new Fail('template invalid');
      throw new Later('missing value');
    }
    const rendered = renderTemplate(input.template, values);
    // The rendered text too: the length and one-line rules apply to what goes out. A brace in
    // a value (a title like "Engineer {Remote}") is text, not a placeholder.
    if (!sendable(rendered)) throw new Fail('template invalid');
    if (!input.resume) throw new Fail('resume missing');
    let resume: Buffer;
    try {
      resume = await this.storage.get(RESUMES_BUCKET, input.resume.key);
    } catch (error) {
      if (error instanceof StorageObjectNotFoundError)
        throw new Fail('resume missing');
      throw error;
    }
    return { rendered, resume, filename: input.resume.filename };
  }

  /** One Gmail call; `mayHaveSent` stays set unless the answer proves nothing went out. */
  private async call(
    accessToken: string,
    raw: string,
    state: { mayHaveSent: boolean },
  ): Promise<SendResult> {
    state.mayHaveSent = true;
    const result = await this.gmail.send(accessToken, raw);
    if (!result.ok && result.kind !== 'uncertain') state.mayHaveSent = false;
    return result;
  }

  /**
   * `invalid_grant`: GmailAccessTokens already marked the connection revoked. `refused` with a
   * stored connection and the Gmail env set means the stored token can't be decrypted: the
   * connection is marked revoked too. No connection row, or no Gmail env: held only.
   */
  private async tokenProblem(
    input: SendInput,
    token: {
      kind: 'invalid_grant' | 'transient' | 'refused';
      status: number | null;
    },
  ): Promise<EmailSendOutcome> {
    if (token.kind === 'transient')
      return this.retryOrFail(
        input,
        `token refresh ${token.status ?? 'network'}`,
      );
    if (
      token.kind === 'refused' &&
      this.gmailConfig !== null &&
      (await this.connections.get(input.userId)) !== null
    ) {
      await this.revoke(input.userId);
      return this.holdNoGmail(input, 'token undecryptable');
    }
    return this.holdNoGmail(input, `token ${token.kind}`);
  }

  private async revoke(userId: string): Promise<void> {
    await this.connections.markRevoked(userId, this.now());
    this.tokens.forget(userId);
    this.logger.warn(`Gmail connection marked revoked: user ${userId}`);
  }

  private async holdNoGmail(
    input: SendInput,
    why: string,
  ): Promise<EmailSendOutcome> {
    this.logger.warn(
      `Email ${input.id} (user ${input.userId}): no usable Gmail (${why}), held`,
    );
    await this.write('holdNoGmail', () => this.repo.holdNoGmail(input.id));
    return { result: 'held', userId: input.userId };
  }

  private async fail(
    input: SendInput,
    error: string,
  ): Promise<EmailSendOutcome> {
    this.logger.warn(
      `Email ${input.id} (user ${input.userId}) failed: ${error}`,
    );
    await this.write('recordFailure', () =>
      this.repo.recordFailure(input.id, error, null),
    );
    return { result: 'failed', userId: input.userId };
  }

  /**
   * The next delay by attempt number, when it lands before the bound: postedAt + 3 days for
   * an automatic row (none without postedAt), createdAt + 24 h for a hand row. Else failed.
   */
  private async retryOrFail(
    input: SendInput,
    error: string,
  ): Promise<EmailSendOutcome> {
    const delay = EMAIL_CONFIG.retryDelaysMs[input.attempts - 1];
    const at =
      delay === undefined ? null : new Date(this.now().getTime() + delay);
    const bound =
      input.source === 'hand'
        ? input.firstDueAt.getTime() + EMAIL_CONFIG.handRetryWindowMs
        : input.postedAt
          ? input.postedAt.getTime() + EMAIL_CONFIG.autoRetryWindowMs
          : null;
    if (!at || bound === null || at.getTime() >= bound)
      return this.fail(input, error);
    this.logger.warn(
      `Email ${input.id} (user ${input.userId}): ${error} on attempt ${input.attempts}, retrying`,
    );
    await this.write('recordFailure', () =>
      this.repo.recordFailure(input.id, error, at),
    );
    return { result: 'retry', userId: input.userId };
  }
}
