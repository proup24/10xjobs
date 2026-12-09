import { describe, expect, it } from 'vitest';
import { SEND_FIT_CASES } from '@xjobs/database/matches';
import { withCatalog } from './support/pg.js';

const sql = (text: string, params: unknown[] = []) =>
  withCatalog((c) => c.query(text, params));

// The SQL function is the rule; the TypeScript sendFit mirrors it over the same cases.
describe('public.email_send_fit agrees with the shared send fit cases', () => {
  it.each(SEND_FIT_CASES.map((c) => [c.name, c] as const))(
    '%s',
    async (_n, c) => {
      const { rows } = await sql(
        'SELECT public.email_send_fit($1::jsonb, $2) AS code',
        [JSON.stringify(c.checks), c.reviewedRule],
      );
      expect(rows[0].code, c.name).toBe(c.code);
    },
  );
});
