import { Injectable } from '@nestjs/common';
import { DEFAULT_TEMPLATE, type Template, trimBlank } from '@xjobs/email';
import { DatabaseService } from 'src/database';

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const INT = 'pg/int4@1';
const JSONB = 'pg/jsonb@1';
const TIMESTAMPTZ = 'pg/timestamptz-date@1';

export type ClaimOutcome = 'none' | 'busy' | 'held' | 'skipped' | 'sending';

/**
 * email_claim's answer. `userId` is the row's user (null when the row does not exist), so a
 * skip can chain to the user's next due row.
 */
export interface Claim {
  result: ClaimOutcome;
  /** The block code for `held` and `skipped`; null otherwise. */
  reason: string | null;
  userId: string | null;
}

/** Everything one claimed (`sending`) row needs to be sent. */
export interface SendInput {
  id: string;
  userId: string;
  source: 'auto' | 'hand';
  /** As written in the post. */
  toAddress: string;
  roleTitle: string | null;
  /** The role job's company name; null when it has none. */
  company: string | null;
  /** Counts this attempt (the claim added it). */
  attempts: number;
  /** The row's createdAt: a hand retry never goes out 24 h after it. */
  firstDueAt: Date;
  /** The role job's postedAt: an automatic retry never goes out 3 days after it. */
  postedAt: Date | null;
  /** The user's Gmail address; null when the connection is gone. */
  from: string | null;
  refreshTokenCiphertext: string | null;
  /** The English template: the profile's override, else the user's, else DEFAULT_TEMPLATE. */
  template: Template;
  /** `users.name` and the primary (else oldest) LinkedIn contact, trimmed; '' when none. */
  values: { name: string; linkedin: string };
  /** The row's profile's resume; null when the profile is gone or has none. */
  resume: { key: string; filename: string } | null;
  /** The row's match's checks now; null without a match. */
  matchReasons: unknown;
}

/** What went out, exactly as put in the MIME, and Gmail's ids. */
export interface SentContent {
  subject: string;
  body: string;
  filename: string;
  messageId: string;
  threadId: string;
  matchReasons: unknown;
}

/** What `EmailGateService.sync` writes. */
export type RuntimeState =
  | {
      on: true;
      gate: { promptHash: string; schemaVersion: number; model: string };
    }
  | { on: false };

/** Every read and write of email sends; the rules live in the SQL functions. */
export abstract class EmailSendsRepository {
  /** email_claim: the final re-check under the user's lock; `sending` counts the attempt. */
  abstract claim(id: string, sendingOn: boolean): Promise<Claim>;
  /** The send input of a `sending` row; null when the row is gone or not sending. */
  abstract loadForSend(id: string): Promise<SendInput | null>;
  /** email_record_sent: sent, the applied decision and the emailed webhook. */
  abstract recordSent(id: string, sent: SentContent): Promise<void>;
  /** email_record_failure: pending again at `retryAt`, or failed (and settled) when null. */
  abstract recordFailure(
    id: string,
    error: string,
    retryAt: Date | null,
  ): Promise<void>;
  /** email_hold_no_gmail: pending in a minute, the attempt given back. */
  abstract holdNoGmail(id: string): Promise<void>;
  /**
   * email_record_engine_retry: an engine error after the claim (not a Gmail failure) puts a
   * sending row back to pending in a minute, the attempt given back, so it keeps its backoff.
   */
  abstract recordEngineRetry(id: string, error: string): Promise<void>;
  /** email_recover_stuck: rows sending for over 5 min become failed, maybe sent. */
  abstract recoverStuck(): Promise<number>;
  /** email_sweep_enqueue: catch-up rows for switched-on users. */
  abstract sweepEnqueue(limit: number): Promise<number>;
  /** email_sweep_settle: pending automatic rows that can no longer go out are skipped. */
  abstract sweepSettle(): Promise<number>;
  /** email_list_due: at most one due row per user, oldest first. */
  abstract listDue(limit: number): Promise<string[]>;
  /** email_next_due: the user's next due row, or null. */
  abstract nextDue(userId: string): Promise<string | null>;
  /**
   * One transaction: one UPDATE of email_runtime (on: sendingOn, the gate fields and
   * firstOnAt = COALESCE(firstOnAt, now()); off: sendingOn = false only), then, when on,
   * sendingSince = now() on connected, unexpired connections that have none.
   */
  abstract syncRuntime(state: RuntimeState): Promise<void>;
}

const trim = (v: unknown): string =>
  typeof v === 'string' ? trimBlank(v) : '';

@Injectable()
export class PrismaEmailSendsRepository extends EmailSendsRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  private get db() {
    return this.database.db;
  }

  async claim(id: string, sendingOn: boolean): Promise<Claim> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT c.result, c.reason,
          (SELECT s."userId" FROM email_sends s WHERE s.id = ${id}::uuid) AS "userId"
        FROM email_claim(${id}::uuid, ${sendingOn}::boolean) c`
        .returnsRow({ result: TEXT, reason: TEXT, userId: UUID })
        .build(),
    );
    return {
      result: (row?.result as ClaimOutcome | undefined) ?? 'none',
      reason: (row?.reason as string | null | undefined) ?? null,
      userId: (row?.userId as string | null | undefined) ?? null,
    };
  }

  async loadForSend(id: string): Promise<SendInput | null> {
    const { raw } = this.db;
    const [r] = await this.db.query(
      raw.sql`SELECT s.id, s."userId", s.source, s."toAddress", s."roleTitle", j."companyName" AS company, s.attempts,
          s."createdAt" AS "firstDueAt", j."postedAt",
          g.address AS "from", g."refreshTokenCiphertext",
          t.subject, t.body, u.name,
          (SELECT c.value FROM contacts c
            WHERE c."userId" = s."userId" AND c.kind = 'linkedin'
            ORDER BY c."isPrimary" DESC, c."createdAt", c.id LIMIT 1) AS linkedin,
          pr."resumeKey", pr."resumeFilename", m.checks AS "matchReasons"
        FROM email_sends s
        JOIN normalized_jobs j ON j.id = s."jobId"
        LEFT JOIN gmail_connections g ON g."userId" = s."userId"
        LEFT JOIN users u ON u.id = s."userId"
        LEFT JOIN profiles pr ON pr.id = s."profileId" AND pr."userId" = s."userId"
        LEFT JOIN job_matches m ON m.id = s."matchId"
        LEFT JOIN LATERAL (
          SELECT t.subject, t.body FROM email_templates t
           WHERE t."userId" = s."userId" AND t.language = 'en'
             AND (t."profileId" = s."profileId" OR t."profileId" IS NULL)
           ORDER BY t."profileId" IS NULL
           LIMIT 1) t ON true
        WHERE s.id = ${id}::uuid AND s.status = 'sending'`
        .returnsRow({
          id: UUID,
          userId: UUID,
          source: TEXT,
          toAddress: TEXT,
          roleTitle: TEXT,
          company: TEXT,
          attempts: INT,
          firstDueAt: TIMESTAMPTZ,
          postedAt: TIMESTAMPTZ,
          from: TEXT,
          refreshTokenCiphertext: TEXT,
          subject: TEXT,
          body: TEXT,
          name: TEXT,
          linkedin: TEXT,
          resumeKey: TEXT,
          resumeFilename: TEXT,
          matchReasons: JSONB,
        })
        .build(),
    );
    if (!r) return null;
    const subject = r.subject as string | null;
    const body = r.body as string | null;
    const resumeKey = r.resumeKey as string | null;
    const resumeFilename = r.resumeFilename as string | null;
    return {
      id: r.id as string,
      userId: r.userId as string,
      source: r.source === 'hand' ? 'hand' : 'auto',
      toAddress: r.toAddress as string,
      roleTitle: (r.roleTitle as string | null) ?? null,
      company: (r.company as string | null) ?? null,
      attempts: r.attempts as number,
      firstDueAt: r.firstDueAt as Date,
      postedAt: (r.postedAt as Date | null) ?? null,
      from: (r.from as string | null) ?? null,
      refreshTokenCiphertext:
        (r.refreshTokenCiphertext as string | null) ?? null,
      template:
        subject !== null && body !== null
          ? { subject, body }
          : { ...DEFAULT_TEMPLATE },
      values: { name: trim(r.name), linkedin: trim(r.linkedin) },
      resume:
        resumeKey && resumeFilename
          ? { key: resumeKey, filename: resumeFilename }
          : null,
      matchReasons: r.matchReasons ?? null,
    };
  }

  async recordSent(id: string, sent: SentContent): Promise<void> {
    const { raw } = this.db;
    await this.db.query(
      raw.sql`SELECT 1 AS ok FROM email_record_sent(${id}::uuid, ${sent.subject}::text,
          ${sent.body}::text, ${sent.filename}::text, ${sent.messageId}::text,
          ${sent.threadId}::text, NULLIF(${JSON.stringify(sent.matchReasons ?? null)}::jsonb, 'null'::jsonb))`
        .returnsRow({ ok: INT })
        .build(),
    );
  }

  async recordFailure(
    id: string,
    error: string,
    retryAt: Date | null,
  ): Promise<void> {
    const { raw } = this.db;
    // No retry: the function's NULL default (the raw SQL takes no JS null).
    const statement = retryAt
      ? raw.sql`SELECT 1 AS ok FROM email_record_failure(${id}::uuid, ${error}::text,
          ${retryAt.toISOString()}::timestamptz)`
      : raw.sql`SELECT 1 AS ok FROM email_record_failure(${id}::uuid, ${error}::text, NULL)`;
    await this.db.query(statement.returnsRow({ ok: INT }).build());
  }

  async holdNoGmail(id: string): Promise<void> {
    const { raw } = this.db;
    await this.db.query(
      raw.sql`SELECT 1 AS ok FROM email_hold_no_gmail(${id}::uuid)`
        .returnsRow({ ok: INT })
        .build(),
    );
  }

  async recordEngineRetry(id: string, error: string): Promise<void> {
    const { raw } = this.db;
    await this.db.query(
      raw.sql`SELECT 1 AS ok FROM email_record_engine_retry(${id}::uuid, ${error}::text)`
        .returnsRow({ ok: INT })
        .build(),
    );
  }

  private async count(
    statement: ReturnType<DatabaseService['db']['raw']['sql']>,
  ): Promise<number> {
    const [row] = await this.db.query(statement.returnsRow({ n: INT }).build());
    return (row?.n as number | undefined) ?? 0;
  }

  recoverStuck(): Promise<number> {
    return this.count(this.db.raw.sql`SELECT email_recover_stuck() AS n`);
  }

  sweepEnqueue(limit: number): Promise<number> {
    return this.count(
      this.db.raw.sql`SELECT email_sweep_enqueue(${limit}::int) AS n`,
    );
  }

  sweepSettle(): Promise<number> {
    return this.count(this.db.raw.sql`SELECT email_sweep_settle() AS n`);
  }

  async listDue(limit: number): Promise<string[]> {
    const { raw } = this.db;
    const rows = await this.db.query(
      raw.sql`SELECT d AS id FROM email_list_due(${limit}::int) d`
        .returnsRow({ id: UUID })
        .build(),
    );
    return rows.map((r) => r.id as string);
  }

  async nextDue(userId: string): Promise<string | null> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT email_next_due(${userId}::uuid) AS id`
        .returnsRow({ id: UUID })
        .build(),
    );
    return (row?.id as string | null | undefined) ?? null;
  }

  async syncRuntime(state: RuntimeState): Promise<void> {
    await this.db.transaction(async (tx) => {
      const { raw } = tx;
      if (state.on) {
        // Runtime first, then the users' switch-on stamp, in this transaction.
        await tx.query(
          raw.sql`UPDATE email_runtime
            SET "sendingOn" = true, "gatePromptHash" = ${state.gate.promptHash}::text,
              "gateSchemaVersion" = ${state.gate.schemaVersion}::int,
              "gateModel" = ${state.gate.model}::text,
              "firstOnAt" = COALESCE("firstOnAt", now()), "updatedAt" = now()
            WHERE id = 1
            RETURNING id`
            .returnsRow({ id: INT })
            .build(),
        );
        await tx.query(
          raw.sql`UPDATE gmail_connections
            SET "sendingSince" = now(), "updatedAt" = now()
            WHERE "sendingSince" IS NULL AND status = 'connected'
              AND ("expiresAt" IS NULL OR "expiresAt" > now())
            RETURNING "userId"`
            .returnsRow({ userId: UUID })
            .build(),
        );
        return;
      }
      // Off keeps the gate fields: post_email_block reads them only while sendingOn.
      await tx.query(
        raw.sql`UPDATE email_runtime SET "sendingOn" = false, "updatedAt" = now()
          WHERE id = 1 AND "sendingOn"
          RETURNING id`
          .returnsRow({ id: INT })
          .build(),
      );
    });
  }
}
