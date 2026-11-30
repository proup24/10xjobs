import { Module } from '@nestjs/common';
import { GmailCoreModule } from './gmail-core.module';
import { GmailController } from './gmail.controller';
import { SendingController } from './sending.controller';

/**
 * The users' Gmail connections: OAuth start and finish, status and disconnect.
 * Boots without the Gmail env (`GMAIL_CONFIG` null); the routes then answer 503.
 */
@Module({
  imports: [GmailCoreModule],
  controllers: [GmailController, SendingController],
  exports: [GmailCoreModule],
})
export class GmailModule {}
