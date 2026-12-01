import { DEFAULT_TEMPLATE } from '@xjobs/email';
import { describe, expect, it } from 'vitest';
import { withCatalog } from './support/pg.js';

const valid = (subject: string, body: string) =>
  withCatalog(async (client) => {
    const { rows } = await client.query<{ ok: boolean }>(
      'select public.email_template_valid($1, $2) as ok',
      [subject, body],
    );
    return rows[0].ok;
  });

describe('email_template_valid, personal email grammar', () => {
  it('accepts the new default', async () => {
    expect(await valid(DEFAULT_TEMPLATE.subject, DEFAULT_TEMPLATE.body)).toBe(
      true,
    );
  });

  it('refuses {fit} outside [[ ]]', async () => {
    expect(await valid('Hello', 'Hi {fit}')).toBe(false);
    expect(await valid('Hello', 'Hi [[{fit}]] and {fit}')).toBe(false);
    expect(await valid('Hello', 'Hi [[{fit}]]')).toBe(true);
  });

  it('refuses a part that spans two lines', async () => {
    expect(await valid('Hello', '[[Hi {name},\nthanks]]')).toBe(false);
  });
});
