import { Inject, Injectable, Logger } from '@nestjs/common';
import { type Template, validateTemplate } from '@xjobs/email';
import {
  ExtractionModel,
  ModelOutputError,
  ProcessorRepository,
  ProviderUnavailableError,
  UsageLimitError,
} from 'src/modules/processor';
import { buildPostInput } from 'src/modules/processor/rules/post-input';
import { EMAIL_CONFIG } from '../config/email.config';
import {
  type DraftInput,
  EmailSendsRepository,
} from '../repositories/email-sends.repository';
import { checkDraft } from '../writer/check-draft';
import { EMAIL_WRITER_MODEL, EmailWriter } from '../writer/email-writer';
import { pickTech } from '../writer/pick-tech';
import { translateTemplate } from '../writer/translate';
import { MAIL_SERVER_CHECK, type MailServerCheck } from './mail-server';

/**
 * `drafted` (ready: the claim may send it), `held` (held for good, by a check, a required
 * question, a failed translation or the last failed try), `deferred` (a Claude call or a step
 * failed; due again later), `none` (nothing to do: not a due pending automatic row in that
 * state, or a rule blocks it for the claim).
 */
export type DraftResult = 'drafted' | 'held' | 'deferred' | 'none';

export interface DraftOutcome {
  result: DraftResult;
  /** The row's user; null when the row was not loaded. */
  userId: string | null;
}

/** The post's language: its first code when the detector is sure, else the default `en`. */
function postLanguage(input: DraftInput): string {
  const l = input.postingLanguages;
  return l?.confident && l.codes[0] ? l.codes[0] : 'en';
}

/**
 * Everything a pending automatic row needs before its claim, so no Claude call runs inside the
 * claim's Gmail bound: the draft (the writer, then the checks), then the template in the draft's
 * language (translated once and saved when the user has none and translates).
 */
@Injectable()
export class EmailDraftService {
  private readonly logger = new Logger(EmailDraftService.name);

  constructor(
    private readonly repo: EmailSendsRepository,
    private readonly writer: EmailWriter,
    private readonly processor: ProcessorRepository,
    @Inject(EMAIL_WRITER_MODEL) private readonly model: ExtractionModel,
    @Inject(MAIL_SERVER_CHECK) private readonly mailServer: MailServerCheck,
  ) {}

  /** Drafts a due pending automatic row with no draft. Never throws but for its own writes. */
  async draft(id: string): Promise<DraftOutcome> {
    let userId: string | null = null;
    try {
      const input = await this.repo.loadForDraft(id);
      if (!input) return { result: 'none', userId: null };
      userId = input.userId;
      // No mail server: held before any Claude call is spent on the draft.
      if ((await this.mailServer(input.toAddress)) === 'no') {
        await this.repo.recordHeld(id, 'no_mail_server');
        this.logger.log(`Email ${id} (user ${userId}) held: no_mail_server`);
        return { result: 'held', userId };
      }
      const post = await this.processor.loadJob(input.postJobId);
      if (!post) return this.failed(id, userId, 'post missing');
      const { postText } = buildPostInput(post);
      const language = await this.writerLanguage(input);
      const tech = pickTech(
        input.techRequirements,
        input.skills,
        input.techLabels,
      );
      const out = await this.writer.write({
        jobId: input.jobId,
        postText,
        extractedTitle: input.extractedTitle,
        language,
        tech,
        profile: {
          position: input.position,
          yearsOfExperience: input.yearsOfExperience,
        },
      });
      const checked = checkDraft(out, {
        postText,
        extractedTitle: input.extractedTitle,
        tech,
      });
      await this.repo.recordDraft(
        id,
        language,
        checked.slots,
        checked.questions,
        checked.hold,
      );
      if (checked.hold) {
        this.logger.log(`Email ${id} (user ${userId}) held: ${checked.hold}`);
        return { result: 'held', userId };
      }
      this.logger.log(`Email ${id} (user ${userId}) drafted (${language})`);
      return { result: 'drafted', userId };
    } catch (error) {
      return this.failed(id, userId, error);
    }
  }

  /**
   * A drafted row whose draft language the user has no template in, and who translates: the
   * `en` template it would use is translated and saved where it lives (the profile's override,
   * else user-wide). A translation that fails its checks (or bad output) holds the row
   * `translation_failed`. `drafted` when the template is ready (or not needed).
   */
  async prepareTemplate(id: string): Promise<DraftOutcome> {
    let userId: string | null = null;
    try {
      const t = await this.repo.loadForTranslation(id);
      if (!t) return { result: 'none', userId: null };
      userId = t.userId;
      const ready = { result: 'drafted', userId } as const;
      if (t.language === 'en' || t.otherLanguages !== 'translate') return ready;
      if (await this.repo.findTemplate(t.userId, t.profileId, t.language))
        return ready;
      // An invalid source fails at send time as `template invalid`.
      if (!validateTemplate(t.template).ok) return ready;
      let translated: Template | null;
      try {
        translated = await translateTemplate(
          this.model,
          t.template,
          t.language,
        );
      } catch (error) {
        if (!(error instanceof ModelOutputError)) throw error;
        translated = null;
      }
      if (!translated) {
        await this.repo.recordHeld(id, 'translation_failed');
        this.logger.warn(
          `Email ${id} (user ${userId}) held: translation_failed`,
        );
        return { result: 'held', userId };
      }
      await this.repo.saveTranslation(
        t.userId,
        t.templateFromProfile ? t.profileId : null,
        t.language,
        translated,
      );
      this.logger.log(
        `Email ${id} (user ${userId}): template translated (${t.language})`,
      );
      return ready;
    } catch (error) {
      return this.failed(id, userId, error);
    }
  }

  /**
   * The language the fit line is written in: the post's, except `en` when the user keeps their
   * template as is and has none in the post's language (the whole email is then in `en`).
   */
  private async writerLanguage(input: DraftInput): Promise<string> {
    const language = postLanguage(input);
    if (language === 'en' || input.otherLanguages !== 'as_is') return language;
    const own = await this.repo.findTemplate(
      input.userId,
      input.profileId,
      language,
    );
    return own ? language : 'en';
  }

  /**
   * A usage limit or Claude unavailable (an auth failure, no credential, no binary) is no fault
   * of the row: due again in 5 minutes, no try counted. Any other error (a model error, a failed step or write) counts a try; the last one
   * holds the row draft_failed. `error` is an Error or a code.
   */
  private async failed(
    id: string,
    userId: string | null,
    error: unknown,
  ): Promise<DraftOutcome> {
    const kind =
      typeof error === 'string'
        ? error
        : error instanceof Error
          ? error.name
          : typeof error;
    const who = `Email ${id} (user ${userId ?? 'unknown'})`;
    // ProviderUnavailableError: Claude can't be reached at all (an auth failure, no
    // credential, the binary failed to start): never the row's fault.
    if (
      error instanceof UsageLimitError ||
      error instanceof ProviderUnavailableError
    ) {
      await this.repo.delayDraft(id, kind);
      this.logger.warn(`${who}: Claude unavailable (${kind}), delayed`);
      return { result: 'deferred', userId };
    }
    const tries = await this.repo.deferDraft(id, kind);
    if (tries === 0) return { result: 'none', userId };
    if (tries >= EMAIL_CONFIG.draftTries) {
      await this.repo.recordHeld(id, 'draft_failed');
      this.logger.warn(
        `${who} held: draft_failed after ${tries} tries (${kind})`,
      );
      return { result: 'held', userId };
    }
    this.logger.warn(`${who}: ${kind} on try ${tries}, deferred`);
    return { result: 'deferred', userId };
  }
}
