import { randomBytes } from 'node:crypto';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { HttpExceptionFilter } from 'src/common/filters';
import { ResponseInterceptor } from 'src/common/interceptors';
import type { GmailConfig } from 'src/config/environment.validation';
import { UserTokenVerifier } from 'src/modules/auth/services';
import { GmailController } from './gmail.controller';
import { GMAIL_CONFIG, GoogleOAuthClient } from './google/google-oauth.client';
import { GmailConnectionsRepository } from './repositories/gmail-connections.repository';
import { MemoryGmailConnectionsRepository } from './repositories/testing/memory-gmail-connections.repository';
import {
  GMAIL_CLOCK,
  GmailConnectionService,
} from './services/gmail-connection.service';

const USER = '00000000-0000-7000-8000-0000000000a1';
const SEND = 'https://www.googleapis.com/auth/gmail.send';

const CONFIG: GmailConfig = {
  clientId: 'client-id',
  clientSecret: 'client-secret',
  tokenKey: randomBytes(32),
  redirectUrl: 'https://app.example.com/api/gmail/callback',
  testingMode: true,
};

const ROUTES = [
  ['POST', '/start'],
  ['POST', '/finish'],
  ['GET', ''],
  ['DELETE', ''],
] as const;

describe('/api/me/gmail', () => {
  let app: INestApplication;
  let base: string;
  let repo: MemoryGmailConnectionsRepository;
  const google = {
    authUrl: (p: { state: string; codeChallenge: string }) =>
      new GoogleOAuthClient(CONFIG).authUrl(p),
    exchange: vi.fn(async () => ({
      refreshToken: 'rt',
      scopes: [SEND],
      email: 'me@gmail.com',
    })),
    revoke: vi.fn(async () => undefined),
  };

  async function start(config: GmailConfig | null) {
    repo = new MemoryGmailConnectionsRepository();
    const moduleRef = await Test.createTestingModule({
      controllers: [GmailController],
      providers: [
        GmailConnectionService,
        { provide: GmailConnectionsRepository, useValue: repo },
        { provide: GoogleOAuthClient, useValue: google },
        { provide: GMAIL_CONFIG, useValue: config },
        { provide: GMAIL_CLOCK, useValue: () => new Date() },
        // The token is the user id.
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
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/api/me/gmail`;
  }

  afterEach(async () => {
    await app?.close();
  });

  const call = (
    method: string,
    path: string,
    init: { user?: string | null; body?: unknown } = {},
  ) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        ...(init.user === null
          ? {}
          : { authorization: `Bearer ${init.user ?? USER}` }),
        'content-type': 'application/json',
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });

  it.each(ROUTES)('401s %s %s without a bearer', async (method, path) => {
    await start(CONFIG);
    const res = await call(method, path, {
      user: null,
      body: method === 'POST' ? { code: 'c', state: 's' } : undefined,
    });
    expect(res.status).toBe(401);
  });

  it.each(ROUTES)(
    '503s %s %s when Gmail is not configured',
    async (method, path) => {
      await start(null);
      const res = await call(method, path, {
        body: method === 'POST' ? { code: 'c', state: 's' } : undefined,
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({
        message: 'gmail_not_configured',
      });
    },
  );

  it('connects through start and finish, reports, then disconnects', async () => {
    await start(CONFIG);
    const started = await call('POST', '/start');
    expect(started.status).toBe(200);
    const { data } = (await started.json()) as { data: { url: string } };
    const state = new URL(data.url).searchParams.get('state');

    const finished = await call('POST', '/finish', {
      body: { code: 'the-code', state },
    });
    expect(finished.status).toBe(200);
    expect(((await finished.json()) as { data: unknown }).data).toMatchObject({
      status: 'connected',
      address: 'me@gmail.com',
    });

    const got = await call('GET', '');
    expect(((await got.json()) as { data: unknown }).data).toMatchObject({
      status: 'connected',
    });

    const gone = await call('DELETE', '');
    expect(gone.status).toBe(200);
    expect(((await gone.json()) as { data: unknown }).data).toEqual({
      status: 'none',
      address: null,
      connectedAt: null,
      expiresAt: null,
    });
    expect(repo.rows.size).toBe(0);
  });

  it("400s someone else's state with state_invalid", async () => {
    await start(CONFIG);
    const { data } = (await (
      await call('POST', '/start', { user: 'someone-else' })
    ).json()) as { data: { url: string } };
    const state = new URL(data.url).searchParams.get('state');
    const res = await call('POST', '/finish', { body: { code: 'c', state } });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ message: 'state_invalid' });
    expect(repo.rows.size).toBe(0);
  });

  it('400s a finish body without code or state', async () => {
    await start(CONFIG);
    for (const body of [
      { state: 's' },
      { code: 'c' },
      { code: '', state: 's' },
    ])
      expect((await call('POST', '/finish', { body })).status).toBe(400);
  });
});
