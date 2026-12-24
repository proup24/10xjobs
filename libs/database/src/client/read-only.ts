/** The part of a pg connection this needs. */
interface Connection {
  query(sql: string): Promise<{ rows: Record<string, unknown>[] }>;
}

/**
 * @description Makes every transaction of this connection read-only, and
 * throws when that did not take. Set by a statement, not a startup option: a
 * pooler may drop startup options without saying so.
 */
export async function forceReadOnly(connection: Connection): Promise<void> {
  await connection.query('SET default_transaction_read_only = on');
  const { rows } = await connection.query('SHOW default_transaction_read_only');
  if (rows[0]?.['default_transaction_read_only'] !== 'on')
    throw new Error(
      'The database connection could not be made read-only; nothing was run',
    );
}
