import { Injectable } from '@nestjs/common';
import { DatabaseService } from 'src/database';

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const JSONB = 'pg/jsonb@1';
const TIMESTAMPTZ = 'pg/timestamptz-date@1';

export interface GmailConnectionRow {
  userId: string;
  address: string;
  refreshTokenCiphertext: string;
  scopes: string[];
  connectedAt: Date;
  expiresAt: Date | null;
  status: 'connected' | 'revoked';
  revokedAt: Date | null;
  sendingSince: Date | null;
}

export interface GmailConnectionInput {
  userId: string;
  address: string;
  refreshTokenCiphertext: string;
  scopes: string[];
  connectedAt: Date;
  expiresAt: Date | null;
}

/** Every read and write of the users' Gmail connections. */
export abstract class GmailConnectionsRepository {
  /** Inserts or replaces the user's connection: `connected`, `revokedAt` cleared. */
  abstract upsert(c: GmailConnectionInput): Promise<void>;
  abstract get(userId: string): Promise<GmailConnectionRow | null>;
  abstract delete(userId: string): Promise<void>;
  /** Marks the connection revoked (Google refused its refresh token). No row: no-op. */
  abstract markRevoked(userId: string, at: Date): Promise<void>;
}

@Injectable()
export class PrismaGmailConnectionsRepository extends GmailConnectionsRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  private get db() {
    return this.database.db;
  }

  async upsert(c: GmailConnectionInput): Promise<void> {
    const { raw } = this.db;
    await this.db.query(
      raw.sql`INSERT INTO gmail_connections
          ("userId", address, "refreshTokenCiphertext", scopes, "connectedAt", "expiresAt",
           status, "revokedAt", "createdAt", "updatedAt")
        VALUES (${c.userId}::uuid, ${c.address}::text, ${c.refreshTokenCiphertext}::text,
          ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(c.scopes)}::jsonb)),
          ${c.connectedAt.toISOString()}::timestamptz,
          NULLIF(${c.expiresAt ? c.expiresAt.toISOString() : ''}::text, '')::timestamptz,
          'connected', NULL, now(), now())
        ON CONFLICT ("userId") DO UPDATE SET
          address = EXCLUDED.address,
          "refreshTokenCiphertext" = EXCLUDED."refreshTokenCiphertext",
          scopes = EXCLUDED.scopes,
          "connectedAt" = EXCLUDED."connectedAt",
          "expiresAt" = EXCLUDED."expiresAt",
          status = 'connected', "revokedAt" = NULL, "updatedAt" = now()
        RETURNING "userId"`
        .returnsRow({ userId: UUID })
        .build(),
    );
  }

  async get(userId: string): Promise<GmailConnectionRow | null> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT "userId", address, "refreshTokenCiphertext", to_jsonb(scopes) AS scopes,
          "connectedAt", "expiresAt", status, "revokedAt", "sendingSince"
        FROM gmail_connections WHERE "userId" = ${userId}::uuid`
        .returnsRow({
          userId: UUID,
          address: TEXT,
          refreshTokenCiphertext: TEXT,
          scopes: JSONB,
          connectedAt: TIMESTAMPTZ,
          expiresAt: TIMESTAMPTZ,
          status: TEXT,
          revokedAt: TIMESTAMPTZ,
          sendingSince: TIMESTAMPTZ,
        })
        .build(),
    );
    if (!row) return null;
    return {
      userId: row.userId as string,
      address: row.address as string,
      refreshTokenCiphertext: row.refreshTokenCiphertext as string,
      scopes: row.scopes as string[],
      connectedAt: row.connectedAt as Date,
      expiresAt: (row.expiresAt as Date | null) ?? null,
      status: row.status as GmailConnectionRow['status'],
      revokedAt: (row.revokedAt as Date | null) ?? null,
      sendingSince: (row.sendingSince as Date | null) ?? null,
    };
  }

  async delete(userId: string): Promise<void> {
    const { raw } = this.db;
    await this.db.query(
      raw.sql`DELETE FROM gmail_connections WHERE "userId" = ${userId}::uuid
        RETURNING "userId"`
        .returnsRow({ userId: UUID })
        .build(),
    );
  }

  async markRevoked(userId: string, at: Date): Promise<void> {
    const { raw } = this.db;
    await this.db.query(
      raw.sql`UPDATE gmail_connections
        SET status = 'revoked',
          "revokedAt" = COALESCE("revokedAt", ${at.toISOString()}::timestamptz), "updatedAt" = now()
        WHERE "userId" = ${userId}::uuid
        RETURNING "userId"`
        .returnsRow({ userId: UUID })
        .build(),
    );
  }
}
