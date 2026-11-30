import { MODULE_METADATA } from '@nestjs/common/constants';
import type { ConfigService } from '@nestjs/config';
import { GmailCoreModule } from './gmail-core.module';
import { emailGateKey } from 'src/modules/processor';
import { SENDING_ON } from './services/sending-status.service';
import { GMAIL_CONFIG } from './google/google-oauth.client';

type Factory = { provide: unknown; useFactory: (c: ConfigService) => unknown };

function configFactory(token: unknown = GMAIL_CONFIG): Factory['useFactory'] {
  const providers: unknown[] =
    Reflect.getMetadata(MODULE_METADATA.PROVIDERS, GmailCoreModule) ?? [];
  const provider = providers.find(
    (p): p is Factory =>
      typeof p === 'object' && p !== null && (p as Factory).provide === token,
  );
  if (!provider) throw new Error('provider is not provided');
  return provider.useFactory;
}

const configOf = (env: Record<string, unknown>) =>
  ({ get: (key: string) => env[key] }) as unknown as ConfigService;

describe('GmailModule', () => {
  it('provides a null GMAIL_CONFIG without the Gmail env, so the engine still boots', () => {
    expect(configFactory()(configOf({ GMAIL_TESTING_MODE: true }))).toBeNull();
  });

  it('provides the Gmail settings when the env is set', () => {
    const key = Buffer.alloc(32, 7);
    expect(
      configFactory()(
        configOf({
          GOOGLE_OAUTH_CLIENT_ID: 'id',
          GOOGLE_OAUTH_CLIENT_SECRET: 'secret',
          GMAIL_TOKEN_KEY: key.toString('base64'),
          GMAIL_OAUTH_REDIRECT_URL:
            'https://app.example.com/api/gmail/callback',
          GMAIL_TESTING_MODE: false,
        }),
      ),
    ).toEqual({
      clientId: 'id',
      clientSecret: 'secret',
      tokenKey: key,
      redirectUrl: 'https://app.example.com/api/gmail/callback',
      testingMode: false,
    });
  });

  describe('SENDING_ON', () => {
    const model = 'claude-test-model';
    const on = (key: string | undefined) =>
      (
        configFactory(SENDING_ON)(
          configOf({
            EMAIL_SENDING_KEY: key,
            PROCESSOR_EXTRACTION_MODEL: model,
          }),
        ) as () => boolean
      )();

    it('is on when the env key is the current gate key', () => {
      expect(on(emailGateKey(model))).toBe(true);
    });

    it('is off for an unset, empty or different key', () => {
      expect(on(undefined)).toBe(false);
      expect(on('')).toBe(false);
      expect(on('nope')).toBe(false);
    });
  });
});
