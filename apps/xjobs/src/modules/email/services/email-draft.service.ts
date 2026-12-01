import { Injectable, Logger } from '@nestjs/common';
import {
  ClaudeAuthError,
  ProcessorRepository,
  UsageLimitError,
} from 'src/modules/processor';
import { buildPostInput } from 'src/modules/processor/rules/post-input';
import { EMAIL_CONFIG } from '../config/email.config';
import {
  type DraftInput,
  EmailSendsRepository,
} from '../repositories/email-sends.repository';
import { checkDraft } from '../writer/check-draft';
import { EmailWriter } from '../writer/email-writer';
import { pickTech } from '../writer/pick-tech';
import type { WriterOutput } from '../writer/slots';

/**
 * `drafted` (the claim may send it), `held` (held for good, by a check, a required question or
 * the last failed try), `deferred` (the writer failed; due again later), `none` (nothing to
 * draft: not a pending automatic row without a draft, or a rule blocks it for the claim).
 */
export type DraftResult = 'drafted' | 'held' | 'deferred' | 'none';

export interface DraftOutcome {
  result: DraftResult;
  /** The row's user; null for `none` when the row was not loaded. */
  userId: string | null;
}

/** The post's language: its first code when the detector is sure, else the default `en`. */
function postLanguage(input: DraftInput): string {
  const l = input.postingLanguages;
  return l?.confident && l.codes[0] ? l.codes[0] : 'en';
}

/** Drafts one pending automatic row before its claim: the writer, then the checks. */
@Injectable()
export class EmailDraftService {
  private readonly logger = new Logger(EmailDraftService.name);

  constructor(
    private readonly repo: EmailSendsRepository,
    private readonly writer: EmailWriter,
    private readonly processor: ProcessorRepository,
  ) {}

  async draft(id: string): Promise<DraftOutcome> {
    const input = await this.repo.loadForDraft(id);
    if (!input) return { result: 'none', userId: null };
    const { userId } = input;
    const post = await this.processor.loadJob(input.postJobId);
    if (!post) return { result: 'none', userId };
    const { postText } = buildPostInput(post);
    const language = await this.writerLanguage(input);
    const tech = pickTech(
      input.techRequirements,
      input.skills,
      input.techLabels,
    );

    let out: WriterOutput;
    try {
      out = await this.writer.write({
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
    } catch (error) {
      return this.failed(input, error);
    }

    const checked = checkDraft(out, {
      postText,
      extractedTitle: input.extractedTitle,
      tech,
      techForms: input.techForms,
      years: input.yearsOfExperience,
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
   * A usage limit or an auth failure is no fault of the row: due again later, no try counted.
   * Any other writer error counts a try; the last one holds the row draft_failed.
   */
  private async failed(
    input: DraftInput,
    error: unknown,
  ): Promise<DraftOutcome> {
    const { id, userId } = input;
    const kind = error instanceof Error ? error.name : typeof error;
    if (error instanceof UsageLimitError || error instanceof ClaudeAuthError) {
      await this.repo.delayDraft(id, kind);
      this.logger.warn(
        `Email ${id} (user ${userId}): writer unavailable (${kind}), draft delayed`,
      );
      return { result: 'deferred', userId };
    }
    const tries = await this.repo.deferDraft(id, kind);
    if (tries === 0) return { result: 'none', userId };
    if (tries >= EMAIL_CONFIG.draftTries) {
      await this.repo.recordHeld(id, 'draft_failed');
      this.logger.warn(
        `Email ${id} (user ${userId}) held: draft_failed after ${tries} tries (${kind})`,
      );
      return { result: 'held', userId };
    }
    this.logger.warn(
      `Email ${id} (user ${userId}): writer error (${kind}) on try ${tries}, draft deferred`,
    );
    return { result: 'deferred', userId };
  }
}
