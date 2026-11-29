import { randomBytes } from 'node:crypto';
import {
  environmentSchema,
  gmailConfig,
  workerProcessEnvironmentSchema,
} from './environment.validation';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  SUPABASE_URL: 'http://localhost:8000',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  ENGINE_API_KEY: 'k'.repeat(32),
};
const key = randomBytes(32).toString('base64');
const gmail = {
  GOOGLE_OAUTH_CLIENT_ID: 'id',
  GOOGLE_OAUTH_CLIENT_SECRET: 'secret',
  GMAIL_TOKEN_KEY: key,
  GMAIL_OAUTH_REDIRECT_URL: 'https://app.example.com/api/gmail/callback',
};

describe.each([
  ['api', environmentSchema],
  ['worker', workerProcessEnvironmentSchema],
] as const)('gmail env (%s)', (_name, schema) => {
  it('passes with none set', () => {
    expect(schema.safeParse(base).success).toBe(true);
  });

  it('passes with all four and defaults testing mode to true', () => {
    const r = schema.safeParse({ ...base, ...gmail });
    expect(r.success).toBe(true);
    expect(r.data?.GMAIL_TESTING_MODE).toBe(true);
  });

  it('fails with three of four, naming the missing one', () => {
    const { GOOGLE_OAUTH_CLIENT_SECRET: _omit, ...three } = gmail;
    const r = schema.safeParse({ ...base, ...three });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain(
      'GOOGLE_OAUTH_CLIENT_SECRET',
    );
  });

  it('fails when the key is 16 bytes', () => {
    const r = schema.safeParse({
      ...base,
      ...gmail,
      GMAIL_TOKEN_KEY: randomBytes(16).toString('base64'),
    });
    expect(r.success).toBe(false);
  });
});

describe('gmailConfig', () => {
  it('is null when not configured', () => {
    const r = environmentSchema.parse(base);
    expect(gmailConfig(r)).toBeNull();
  });

  it('returns the decoded key and flags', () => {
    const r = environmentSchema.parse({
      ...base,
      ...gmail,
      GMAIL_TESTING_MODE: 'false',
    });
    const c = gmailConfig(r);
    expect(c?.clientId).toBe('id');
    expect(c?.tokenKey.length).toBe(32);
    expect(c?.testingMode).toBe(false);
    expect(c?.redirectUrl).toBe(gmail.GMAIL_OAUTH_REDIRECT_URL);
  });
});
