import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseModule } from 'src/database';
import { GmailCoreModule } from 'src/modules/gmail';
import { emailGateSettingsFrom } from 'src/modules/processor';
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
import { EmailSendService } from './services/email-send.service';

/** Sends the users' application emails from their Gmail: gate, claim, one send. */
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
    EmailGateService,
    EmailSendService,
  ],
  exports: [EmailSendService, EmailGateService, EmailSendsRepository],
})
export class EmailModule {}
