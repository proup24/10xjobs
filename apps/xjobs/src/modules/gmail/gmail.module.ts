import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type GmailConfig,
  gmailConfig,
} from 'src/config/environment.validation';
import { DatabaseModule } from 'src/database';
import { GmailController } from './gmail.controller';
import { SendingController } from './sending.controller';
import { GmailSendClient } from './google/gmail-send.client';
import { GMAIL_CONFIG, GoogleOAuthClient } from './google/google-oauth.client';
import {
  GmailConnectionsRepository,
  PrismaGmailConnectionsRepository,
} from './repositories/gmail-connections.repository';
import {
  PrismaSendingStatusRepository,
  SendingStatusRepository,
} from './repositories/sending-status.repository';
import { GmailAccessTokens } from './services/gmail-access-tokens.service';
import { GmailConnectionService } from './services/gmail-connection.service';
import { SendingStatusService } from './services/sending-status.service';

type GmailEnv = Parameters<typeof gmailConfig>[0];

/**
 * The users' Gmail connections: OAuth start and finish, status and disconnect.
 * Boots without the Gmail env (`GMAIL_CONFIG` null); the routes then answer 503.
 */
@Module({
  imports: [DatabaseModule],
  controllers: [GmailController, SendingController],
  providers: [
    {
      provide: GMAIL_CONFIG,
      inject: [ConfigService],
      useFactory: (config: ConfigService<GmailEnv, true>): GmailConfig | null =>
        gmailConfig({
          GOOGLE_OAUTH_CLIENT_ID: config.get('GOOGLE_OAUTH_CLIENT_ID', {
            infer: true,
          }),
          GOOGLE_OAUTH_CLIENT_SECRET: config.get('GOOGLE_OAUTH_CLIENT_SECRET', {
            infer: true,
          }),
          GMAIL_TOKEN_KEY: config.get('GMAIL_TOKEN_KEY', { infer: true }),
          GMAIL_OAUTH_REDIRECT_URL: config.get('GMAIL_OAUTH_REDIRECT_URL', {
            infer: true,
          }),
          GMAIL_TESTING_MODE: config.get('GMAIL_TESTING_MODE', { infer: true }),
        }),
    },
    GoogleOAuthClient,
    GmailSendClient,
    GmailAccessTokens,
    {
      provide: GmailConnectionsRepository,
      useClass: PrismaGmailConnectionsRepository,
    },
    GmailConnectionService,
    {
      provide: SendingStatusRepository,
      useClass: PrismaSendingStatusRepository,
    },
    SendingStatusService,
  ],
  exports: [
    GMAIL_CONFIG,
    GmailConnectionService,
    GmailConnectionsRepository,
    GmailAccessTokens,
    GmailSendClient,
  ],
})
export class GmailModule {}
