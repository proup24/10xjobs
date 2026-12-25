import type pg from 'pg';
import { expect, it } from 'vitest';
import { withCatalog } from './support/pg.js';

/**
 * Policies in public with an auth.*() call that Postgres would run per row.
 * Supabase's auth_rls_initplan advisor is not enough: it passes an expression
 * once any one call in it is wrapped. So this removes every wrapped call, as
 * Postgres prints it, and looks for any call left.
 *
 * The call must be alone in its select: (select auth.jwt()) ->> 'x' passes,
 * (select auth.jwt() ->> 'x') does not. A call inside a helper function is not seen.
 */
async function plainAuthCalls(client: pg.Client): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(String.raw`
    SELECT tablename || '.' || policyname AS name
      FROM pg_policies
     WHERE schemaname = 'public'
       AND regexp_replace(concat_ws(' ', qual, with_check),
             '\( SELECT auth\.\w+\(\) AS \w+\)', '', 'g') ~ 'auth\.\w+\('
     ORDER BY 1`);
  return rows.map((r) => r.name);
}

it('calls auth functions once per query in every policy in public', async () => {
  const names = await withCatalog(plainAuthCalls);
  expect(
    names,
    `Put each auth call alone in its own select, as in (select auth.uid()), in: ${names.join(', ')}`,
  ).toEqual([]);
});

it('catches a plain call left inside EXISTS, and passes a fully wrapped policy', async () => {
  const names = await withCatalog(async (client) => {
    await client.query('BEGIN');
    try {
      await client.query(`
        CREATE TABLE public.rls_guard_probe ("userId" uuid);
        CREATE POLICY half_wrapped ON public.rls_guard_probe FOR SELECT TO authenticated
          USING ("userId" = (select auth.uid()) AND EXISTS (
            SELECT 1 FROM public.rls_guard_probe p WHERE p."userId" = auth.uid()));
        CREATE POLICY half_wrapped_insert ON public.rls_guard_probe FOR INSERT TO authenticated
          WITH CHECK ("userId" = auth.uid());
        CREATE POLICY wrapped ON public.rls_guard_probe FOR DELETE TO authenticated
          USING ("userId" = (select auth.uid()) AND EXISTS (
            SELECT 1 FROM public.rls_guard_probe p WHERE p."userId" = (select auth.uid())));`);
      return await plainAuthCalls(client);
    } finally {
      await client.query('ROLLBACK');
    }
  });
  expect(names.filter((n) => n.startsWith('rls_guard_probe.'))).toEqual([
    'rls_guard_probe.half_wrapped',
    'rls_guard_probe.half_wrapped_insert',
  ]);
});
