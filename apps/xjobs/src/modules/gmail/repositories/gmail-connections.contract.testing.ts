import { expect, it } from 'vitest';
import type {
  GmailConnectionInput,
  GmailConnectionsRepository,
} from './gmail-connections.repository';

/** A connection to upsert; the user must exist where the repository needs it to. */
export function connectionFor(
  userId: string,
  overrides: Partial<GmailConnectionInput> = {},
): GmailConnectionInput {
  return {
    userId,
    address: 'me@gmail.com',
    refreshTokenCiphertext: 'cipher-1',
    scopes: ['https://www.googleapis.com/auth/gmail.send', 'openid', 'email'],
    connectedAt: new Date('2026-11-29T10:00:00.000Z'),
    expiresAt: new Date('2026-12-06T10:00:00.000Z'),
    ...overrides,
  };
}

/** The behavior both implementations share. `userId` is a function so Postgres can seed users. */
export function gmailConnectionsContract(
  repo: () => GmailConnectionsRepository,
  newUser: () => Promise<string>,
): void {
  it('returns null for an unknown user', async () => {
    expect(await repo().get(await newUser())).toBeNull();
  });

  it('upsert stores a connected row', async () => {
    const userId = await newUser();
    await repo().upsert(connectionFor(userId));
    expect(await repo().get(userId)).toMatchObject({
      userId,
      address: 'me@gmail.com',
      refreshTokenCiphertext: 'cipher-1',
      scopes: ['https://www.googleapis.com/auth/gmail.send', 'openid', 'email'],
      connectedAt: new Date('2026-11-29T10:00:00.000Z'),
      expiresAt: new Date('2026-12-06T10:00:00.000Z'),
      status: 'connected',
      revokedAt: null,
    });
  });

  it('upserting twice keeps one row with the second values', async () => {
    const userId = await newUser();
    await repo().upsert(connectionFor(userId));
    await repo().upsert(
      connectionFor(userId, { address: 'other@gmail.com', expiresAt: null }),
    );
    expect(await repo().get(userId)).toMatchObject({
      address: 'other@gmail.com',
      expiresAt: null,
    });
  });

  it('markRevoked sets the status and the time', async () => {
    const userId = await newUser();
    await repo().upsert(connectionFor(userId));
    const at = new Date('2026-11-30T09:00:00.000Z');
    await repo().markRevoked(userId, at);
    expect(await repo().get(userId)).toMatchObject({
      status: 'revoked',
      revokedAt: at,
    });
  });

  it('markRevoked keeps the first revokedAt', async () => {
    const userId = await newUser();
    await repo().upsert(connectionFor(userId));
    const t1 = new Date('2026-11-30T09:00:00.000Z');
    await repo().markRevoked(userId, t1);
    await repo().markRevoked(userId, new Date('2026-11-30T10:00:00.000Z'));
    expect(await repo().get(userId)).toMatchObject({
      status: 'revoked',
      revokedAt: t1,
    });
  });

  it('a new upsert after a revoke connects again and clears revokedAt', async () => {
    const userId = await newUser();
    await repo().upsert(connectionFor(userId));
    await repo().markRevoked(userId, new Date('2026-11-30T09:00:00.000Z'));
    await repo().upsert(connectionFor(userId));
    expect(await repo().get(userId)).toMatchObject({
      status: 'connected',
      revokedAt: null,
    });
  });

  it('markRevoked on an unknown user does nothing', async () => {
    const userId = await newUser();
    await repo().markRevoked(userId, new Date());
    expect(await repo().get(userId)).toBeNull();
  });

  it('delete removes the row and tolerates a missing one', async () => {
    const userId = await newUser();
    await repo().upsert(connectionFor(userId));
    await repo().delete(userId);
    expect(await repo().get(userId)).toBeNull();
    await repo().delete(userId);
  });
}
