import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mailServerOf } from '@xjobs/email/mail-server';
import { DatabaseModule } from 'src/database';
import { GmailCoreModule } from 'src/modules/gmail';
import type { ProcessorEnvironmentVariables } from 'src/config';
import {
  claudeBin,
  createClaudeExtractionModel,
  emailGateSettingsFrom,
  ProcessorRepository,
} from 'src/modules/processor';
import { PrismaProcessorRepository } from 'src/modules/processor/repositories/processor.repository';
import { StorageModule } from 'src/modules/storage';
import {
  EmailSendsRepository,
  PrismaEmailSendsRepository,
} from './repositories/email-sends.repository';
import {
  EMAIL_GATE_SETTINGS,
  EmailGateService,
  type EmailGateSettings,
} from './services/email-gate.service';
import { EMAIL_WRITER_MODEL, EmailWriter } from './writer/email-writer';
import { EmailDraftService } from './services/email-draft.service';
import { EmailSendService } from './services/email-send.service';
import { MAIL_SERVER_CHECK } from './services/mail-server';

/** Sends the users' application emails from their Gmail: gate, draft, claim, one send. */
@Module({
  imports: [DatabaseModule, GmailCoreModule, StorageModule],
  providers: [
    { provide: EmailSendsRepository, useClass: PrismaEmailSendsRepository },
    {
      provide: EMAIL_GATE_SETTINGS,
      inject: [ConfigService],
      useFactory: (config: ConfigService): EmailGateSettings =>
        emailGateSettingsFrom(config),
    },
    {
      provide: EMAIL_WRITER_MODEL,
      inject: [ConfigService],
      // Same model, effort and timeout as the processor, so the sending key
      // keeps matching. Building it needs no credential: the runner reads
      // CLAUDE_CODE_OAUTH_TOKEN / ANTHROPIC_API_KEY only when it is called.
      useFactory: (
        config: ConfigService<ProcessorEnvironmentVariables, true>,
      ) =>
        createClaudeExtractionModel({
          model: config.get('PROCESSOR_EXTRACTION_MODEL', { infer: true }),
          effort: config.get('PROCESSOR_EFFORT', { infer: true }),
          timeoutMs: config.get('PROCESSOR_CALL_TIMEOUT_MS', { infer: true }),
          bin: claudeBin(process.env),
        }),
    },
    // The draft reads the post's text as the processor does (loadJob only).
    { provide: ProcessorRepository, useClass: PrismaProcessorRepository },
    {
      provide: MAIL_SERVER_CHECK,
      useValue: (address: string) => mailServerOf(address),
    },
    EmailWriter,
    EmailDraftService,
    EmailGateService,
    EmailSendService,
  ],
  exports: [
    EmailWriter,
    EmailSendService,
    EmailGateService,
    EmailSendsRepository,
  ],
})
export class EmailModule {}
