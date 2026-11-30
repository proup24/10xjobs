import { MODULE_METADATA } from '@nestjs/common/constants';
import type { ConfigService } from '@nestjs/config';
import { emailGateKey } from 'src/modules/processor';
import { EmailModule } from './email.module';
import { EMAIL_GATE_SETTINGS } from './services/email-gate.service';

type Factory = { provide: unknown; useFactory: (c: ConfigService) => unknown };

describe('EmailModule', () => {
  it('reads the kill switch settings the same way the sending status does', () => {
    const providers: unknown[] =
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, EmailModule) ?? [];
    const provider = providers.find(
      (p): p is Factory =>
        typeof p === 'object' &&
        p !== null &&
        (p as Factory).provide === EMAIL_GATE_SETTINGS,
    );
    const key = emailGateKey('m');
    const env: Record<string, unknown> = {
      EMAIL_SENDING_KEY: key,
      PROCESSOR_EXTRACTION_MODEL: 'm',
    };
    expect(
      provider?.useFactory({
        get: (k: string) => env[k],
      } as unknown as ConfigService),
    ).toEqual({ sendingKey: key, extractionModel: 'm' });
  });
});
