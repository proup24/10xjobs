import { forceReadOnly } from './read-only';

/** A connection that answers SHOW with `shown`. */
const connection = (shown: string) => {
  const statements: string[] = [];
  return {
    statements,
    query: (sql: string) => {
      statements.push(sql);
      return Promise.resolve({
        rows: sql.startsWith('SHOW')
          ? [{ default_transaction_read_only: shown }]
          : [],
      });
    },
  };
};

describe('forceReadOnly', () => {
  it('sets the session read-only and checks it', async () => {
    const c = connection('on');
    await forceReadOnly(c);
    expect(c.statements).toEqual([
      'SET default_transaction_read_only = on',
      'SHOW default_transaction_read_only',
    ]);
  });

  it('refuses a connection where the setting did not take', async () => {
    await expect(forceReadOnly(connection('off'))).rejects.toThrow(/read-only/);
  });
});
