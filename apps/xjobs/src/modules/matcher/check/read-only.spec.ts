import type { DatabaseClient } from '@xjobs/database';
import { inReadOnlyTransaction } from './read-only';

/** A client whose transactions answer SHOW with `shown`. */
function client(shown: string) {
  const statements: string[] = [];
  const built = (parts: TemplateStringsArray) => {
    const build = () => parts.join('');
    return {
      affectedCount: () => ({ build }),
      returnsRow: () => ({ build }),
    };
  };
  const answer = (statement: string) => {
    statements.push(statement);
    return Promise.resolve([
      { transaction_read_only: shown, now: new Date('2026-12-24T10:00:00Z') },
    ]);
  };
  const tx = { raw: { sql: built }, query: answer, execute: answer };
  const db = {
    transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  } as unknown as DatabaseClient;
  return { db, statements };
}

describe('inReadOnlyTransaction', () => {
  it('makes the transaction read-only before anything else, and gives its time', async () => {
    const { db, statements } = client('on');
    const now = await inReadOnlyTransaction(db, (_database, at) =>
      Promise.resolve(at),
    );
    expect(statements[0]).toBe('SET TRANSACTION READ ONLY');
    expect(now).toEqual(new Date('2026-12-24T10:00:00Z'));
  });

  it('refuses to run when it is not read-only', async () => {
    const work = vi.fn(() => Promise.resolve());
    await expect(inReadOnlyTransaction(client('off').db, work)).rejects.toThrow(
      /read-only/,
    );
    expect(work).not.toHaveBeenCalled();
  });
});
