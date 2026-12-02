import { type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { HttpExceptionFilter } from 'src/common/filters';
import { ResponseInterceptor } from 'src/common/interceptors';
import { UserTokenVerifier } from 'src/modules/auth/services';
import { GMAIL_CONFIG, GoogleOAuthClient } from './google/google-oauth.client';
import { GmailConnectionsRepository } from './repositories/gmail-connections.repository';
import { SendingStatusRepository } from './repositories/sending-status.repository';
import { MemoryGmailConnectionsRepository } from './repositories/testing/memory-gmail-connections.repository';
import { MemorySendingStatusRepository } from './repositories/testing/memory-sending-status.repository';
import { SendingController } from './sending.controller';
import { GmailConnectionService } from './services/gmail-connection.service';
import {
  SENDING_ON,
  SendingStatusService,
} from './services/sending-status.service';

const USER = '00000000-0000-7000-8000-0000000000a1';

describe('GET /api/me/sending', () => {
  let app: INestApplication;
  let url: string;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [SendingController],
      providers: [
        GmailConnectionService,
        SendingStatusService,
        {
          provide: GmailConnectionsRepository,
          useValue: new MemoryGmailConnectionsRepository(),
        },
        {
          provide: SendingStatusRepository,
          useValue: new MemorySendingStatusRepository(),
        },
        { provide: GoogleOAuthClient, useValue: {} },
        { provide: GMAIL_CONFIG, useValue: null },
        { provide: SENDING_ON, useValue: () => false },
        {
          provide: UserTokenVerifier,
          useValue: { verify: async (t: string) => t },
        },
        { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    url = `${await app.getUrl()}/api/me/sending`;
  });
  afterEach(async () => {
    await app.close();
  });

  it('401s without a bearer', async () => {
    expect((await fetch(url)).status).toBe(401);
  });

  it('answers 200 with Gmail unconfigured', async () => {
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${USER}` },
    });
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: unknown };
    expect(data).not.toHaveProperty('burst');
    expect(data).toEqual({
      gmail: {
        status: 'none',
        address: null,
        connectedAt: null,
        expiresAt: null,
      },
      paused: false,
      pausedReason: null,
      missing: ['name', 'linkedin'],
      sendingOn: false,
      everOn: false,
      noResume: [],
    });
  });
});
