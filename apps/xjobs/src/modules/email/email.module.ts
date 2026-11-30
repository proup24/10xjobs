import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseModule } from 'src/database';
import { GmailModule } from 'src/modules/gmail';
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

type EmailEnv = {
  EMAIL_SENDING_KEY?: string;
  PROCESSOR_EXTRACTION_MODEL: string;
};

/** Sends the users' application emails from their Gmail: gate, claim, one send. */
@Module({
  imports: [DatabaseModule, GmailModule, StorageModule],
  providers: [
    { provide: EmailSendsRepository, useClass: PrismaEmailSendsRepository },
    {
      provide: EMAIL_GATE_SETTINGS,
      inject: [ConfigService],
      useFactory: (
        config: ConfigService<EmailEnv, true>,
      ): EmailGateSettings => ({
        sendingKey: config.get('EMAIL_SENDING_KEY', { infer: true }),
        extractionModel: config.get('PROCESSOR_EXTRACTION_MODEL', {
          infer: true,
        }),
      }),
    },
    EmailGateService,
    EmailSendService,
  ],
  exports: [EmailSendService, EmailGateService, EmailSendsRepository],
})
export class EmailModule {}
