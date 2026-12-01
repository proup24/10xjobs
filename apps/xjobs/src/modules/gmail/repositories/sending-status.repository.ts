import { Injectable } from '@nestjs/common';
import { isBlank } from '@xjobs/email';
import { DatabaseService } from 'src/database';

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const BOOL = 'pg/bool@1';
const INT = 'pg/int4@1';

/** What the sending status reads about a user, in one round trip. */
export interface SendingStatusInputs {
  paused: boolean;
  pausedReason: 'user' | 'burst' | null;
  /** The user's stored templates (user-wide and per profile); empty when none. */
  templates: Array<{ subject: string; body: string }>;
  name: string | null;
  /** The user's primary LinkedIn contact (else the oldest) has a non-blank value. */
  hasLinkedin: boolean;
  /** Counted sends (sent, or failed and maybe sent): the last 24 h and the 7 days before. */
  sends: { last24h: number; prior7d: number };
  /** Published profiles without a resume that a pending email is waiting on. */
  noResume: Array<{ profileId: string; label: string }>;
  /** The kill switch was ever on: email_runtime."firstOnAt" is set. */
  everOn: boolean;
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
      raw.sql`SELECT subject, body FROM email_templates WHERE "userId" = ${userId}::uuid AND language = 'en'`
        .returnsRow({ subject: TEXT, body: TEXT })
        .build(),
    );
    const [user] = await db.query(
      raw.sql`SELECT name FROM users WHERE id = ${userId}::uuid`
        .returnsRow({ name: TEXT })
        .build(),
    );
    // The rule of post_email_block: the primary LinkedIn contact, else the oldest.
    const linkedin = await db.query(
      raw.sql`SELECT value FROM contacts WHERE "userId" = ${userId}::uuid AND kind = 'linkedin'
        ORDER BY "isPrimary" DESC, "createdAt", id LIMIT 1`
        .returnsRow({ value: TEXT })
        .build(),
    );
    // As the burst guard (email_burst_trips): the last 24 h count only from resumedAt when that
    // is within them (GREATEST ignores a null). The predicate of email_counted_sends, inline: that function is not callable by roles
    // other than its owner.
    const [counts] = await db.query(
      raw.sql`SELECT
          count(*) FILTER (WHERE COALESCE("sentAt", "claimedAt") > GREATEST(
              now() - interval '24 hours',
              (SELECT "resumedAt" FROM email_settings WHERE "userId" = ${userId}::uuid)))::int AS last24h,
          count(*) FILTER (WHERE COALESCE("sentAt", "claimedAt") > now() - interval '8 days'
                             AND COALESCE("sentAt", "claimedAt") <= now() - interval '24 hours')::int AS prior7d
        FROM email_sends
        WHERE "userId" = ${userId}::uuid
          AND (status = 'sent' OR (status = 'failed' AND "maybeSent"))`
        .returnsRow({ last24h: INT, prior7d: INT })
        .build(),
    );
    const [runtime] = await db.query(
      raw.sql`SELECT ("firstOnAt" IS NOT NULL) AS "everOn" FROM email_runtime WHERE id = 1`
        .returnsRow({ everOn: BOOL })
        .build(),
    );
    const noResume = await db.query(
      raw.sql`SELECT p.id, COALESCE(k.label, p.position) AS label
        FROM profiles p
        LEFT JOIN role_kinds k ON k.code = p.position
        WHERE p."userId" = ${userId}::uuid AND p.state = 'published' AND p."resumeKey" IS NULL
          AND EXISTS (SELECT 1 FROM email_sends s
                       WHERE s."userId" = p."userId" AND s."profileId" = p.id AND s.status = 'pending')
        ORDER BY p."createdAt", p.id`
        .returnsRow({ id: UUID, label: TEXT })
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
      hasLinkedin: !isBlank(linkedin[0]?.value as string | undefined),
      sends: {
        last24h: (counts?.last24h as number | undefined) ?? 0,
        prior7d: (counts?.prior7d as number | undefined) ?? 0,
      },
      noResume: noResume.map((r) => ({
        profileId: r.id as string,
        label: r.label as string,
      })),
      everOn: (runtime?.everOn as boolean | undefined) ?? false,
    };
  }
}
