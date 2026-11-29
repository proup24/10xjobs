import { Injectable } from '@nestjs/common';
import { DatabaseService } from 'src/database';

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const BOOL = 'pg/bool@1';

/** What the sending status reads about a user, in one round trip. */
export interface SendingStatusInputs {
  paused: boolean;
  pausedReason: 'user' | 'burst' | null;
  /** The user's stored templates (user-wide and per profile); empty when none. */
  templates: Array<{ subject: string; body: string }>;
  name: string | null;
  hasLinkedin: boolean;
}

/** Reads behind `GET /api/me/sending`. */
export abstract class SendingStatusRepository {
  abstract read(userId: string): Promise<SendingStatusInputs>;
}

@Injectable()
export class PrismaSendingStatusRepository extends SendingStatusRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  async read(userId: string): Promise<SendingStatusInputs> {
    const db = this.database.db;
    const { raw } = db;
    const [settings] = await db.query(
      raw.sql`SELECT paused, "pausedReason" FROM email_settings WHERE "userId" = ${userId}::uuid`
        .returnsRow({ paused: BOOL, pausedReason: TEXT })
        .build(),
    );
    const templates = await db.query(
      raw.sql`SELECT subject, body FROM email_templates WHERE "userId" = ${userId}::uuid`
        .returnsRow({ subject: TEXT, body: TEXT })
        .build(),
    );
    const [user] = await db.query(
      raw.sql`SELECT name FROM users WHERE id = ${userId}::uuid`
        .returnsRow({ name: TEXT })
        .build(),
    );
    const linkedin = await db.query(
      raw.sql`SELECT id FROM contacts WHERE "userId" = ${userId}::uuid AND kind = 'linkedin' LIMIT 1`
        .returnsRow({ id: UUID })
        .build(),
    );
    return {
      paused: (settings?.paused as boolean | undefined) ?? false,
      pausedReason:
        (settings?.pausedReason as 'user' | 'burst' | null | undefined) ?? null,
      templates: templates.map((t) => ({
        subject: t.subject as string,
        body: t.body as string,
      })),
      name: (user?.name as string | null | undefined) ?? null,
      hasLinkedin: linkedin.length > 0,
    };
  }
}
