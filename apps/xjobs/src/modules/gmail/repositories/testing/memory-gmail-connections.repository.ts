import {
  type GmailConnectionInput,
  type GmailConnectionRow,
  GmailConnectionsRepository,
} from '../gmail-connections.repository';

/** In-memory fake with the same behavior as the Postgres repository. */
export class MemoryGmailConnectionsRepository extends GmailConnectionsRepository {
  readonly rows = new Map<string, GmailConnectionRow>();

  async upsert(c: GmailConnectionInput): Promise<void> {
    const existing = this.rows.get(c.userId);
    this.rows.set(c.userId, {
      userId: c.userId,
      address: c.address,
      refreshTokenCiphertext: c.refreshTokenCiphertext,
      scopes: [...c.scopes],
      connectedAt: c.connectedAt,
      expiresAt: c.expiresAt,
      status: 'connected',
      revokedAt: null,
      sendingSince: existing?.sendingSince ?? null,
    });
  }

  async get(userId: string): Promise<GmailConnectionRow | null> {
    const row = this.rows.get(userId);
    return row ? { ...row, scopes: [...row.scopes] } : null;
  }

  async delete(userId: string): Promise<void> {
    this.rows.delete(userId);
  }

  async markRevoked(userId: string, at: Date): Promise<void> {
    const row = this.rows.get(userId);
    if (row)
      this.rows.set(userId, {
        ...row,
        status: 'revoked',
        revokedAt: row.revokedAt ?? at,
      });
  }
}
