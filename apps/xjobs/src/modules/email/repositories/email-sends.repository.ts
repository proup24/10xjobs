import { Injectable } from '@nestjs/common';
import { DEFAULT_TEMPLATE, type Template, trimBlank } from '@xjobs/email';
import { DatabaseService } from 'src/database';
import type { DraftQuestion } from '../writer/check-draft';
import type { DraftSlots } from '../writer/slots';

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const INT = 'pg/int4@1';
const JSONB = 'pg/jsonb@1';
const TIMESTAMPTZ = 'pg/timestamptz-date@1';
const BOOL = 'pg/bool@1';

/** A held row's reason (the guard of email_record_held and email_record_draft). */
export type HoldReason =
  | 'needs_answers'
  | 'draft_failed'
  | 'translation_failed'
  | 'check_failed'
  | 'wrong_language'
  | 'no_mail_server';

/** email_settings.otherLanguages: a post in a language the user has no template in. */
export type OtherLanguages = 'translate' | 'as_is';

/** What translating a drafted row's template before its claim needs. */
export interface TranslationInput {
  id: string;
  userId: string;
  /** The draft's language. */
  language: string;
  /** The profile the claim will send with (email_profile_for), else the row's. */
  profileId: string | null;
  otherLanguages: OtherLanguages;
  /** The English template that profile would use (override, user's, DEFAULT_TEMPLATE). */
  template: Template;
  templateFromProfile: boolean;
}

/** Everything the writer and the draft checks need for one pending automatic row. */
export interface DraftInput {
  id: string;
  userId: string;
  jobId: string;
  postJobId: string;
  /** The profile the claim will send with (email_profile_for). */
  profileId: string;
  /** The address the email goes to, as stored. */
  toAddress: string;
  /** The role's title in the post's extraction, else the row's title. */
  extractedTitle: string;
  /** The role facts' techStack requirements ([] without facts). */
  techRequirements: {
    technology: { code: string | null; text: string };
    kind: 'main' | 'must' | 'nice';
    importance: number;
  }[];
  /** The role facts' postingLanguages; null without facts. */
  postingLanguages: { codes: string[]; confident: boolean } | null;
  /** The profile's skills; the fit line names main-stack ones first. */
  skills: { technology: string; isMain: boolean }[];
  /** Every approved tech_tags code to its label. */
  techLabels: Map<string, string>;
  /** The profile's position label (role_kinds), else its code. */
  position: string;
  yearsOfExperience: number;
  otherLanguages: OtherLanguages;
}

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
  /** Whether `template` is the profile's override (a translation of it is saved there). */
  templateFromProfile: boolean;
  /** The row's profile (the claim set it); null when gone. */
  profileId: string | null;
  /** The subject values of the row's profile; null when gone. */
  profile: {
    position: string;
    yearsOfExperience: number;
    noticePeriodDays: number;
  } | null;
  /** The automatic row's draft (email_record_draft); null for a hand row or none yet. */
  draft: { language: string; slots: DraftSlots } | null;
  otherLanguages: OtherLanguages;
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
  /** A pending automatic row with no draft yet: the engine drafts it before it claims it. */
  abstract needsDraft(id: string): Promise<boolean>;
  /**
   * The draft input of a pending automatic row with no draft whose post_email_block is null
   * (a blocked row is left to the claim); null otherwise.
   */
  abstract loadForDraft(id: string): Promise<DraftInput | null>;
  /** A due, pending, drafted automatic row's translation input; null otherwise. */
  abstract loadForTranslation(id: string): Promise<TranslationInput | null>;
  /** email_record_draft: the slots and questions; with `hold`, the row is held too. */
  abstract recordDraft(
    id: string,
    language: string,
    slots: DraftSlots,
    questions: DraftQuestion[],
    hold?: HoldReason | null,
  ): Promise<void>;
  /** email_defer_draft: one more try in 5 minutes; returns the tries so far (0: not pending). */
  abstract deferDraft(id: string, error: string): Promise<number>;
  /** email_delay_draft: due again in 5 minutes, no try counted. */
  abstract delayDraft(id: string, error: string): Promise<void>;
  /** email_record_held: a pending or sending automatic row is held for good. */
  abstract recordHeld(id: string, reason: HoldReason): Promise<void>;
  /** email_record_skipped: a sending hand row is skipped, nothing goes out. */
  abstract recordSkipped(id: string, reason: 'no_mail_server'): Promise<void>;
  /** The user's template in `language`: the profile's override, else the user-wide one. */
  abstract findTemplate(
    userId: string,
    profileId: string | null,
    language: string,
  ): Promise<{ template: Template; language: string } | null>;
  /** Saves a translated template (translated = true); an existing one is kept. */
  abstract saveTranslation(
    userId: string,
    profileId: string | null,
    language: string,
    template: Template,
  ): Promise<void>;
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

const otherLanguagesOf = (v: unknown): OtherLanguages =>
  v === 'as_is' ? 'as_is' : 'translate';

@Injectable()
export class PrismaEmailSendsRepository extends EmailSendsRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  private get db() {
    return this.database.db;
  }

  async needsDraft(id: string): Promise<boolean> {
    const { raw } = this.db;
    const [row] = await this.db.query(
      raw.sql`SELECT EXISTS (SELECT 1 FROM email_sends s
          WHERE s.id = ${id}::uuid AND s.status = 'pending' AND s.source = 'auto'
            AND s."draftedAt" IS NULL AND s."dueAt" <= now()) AS yes`
        .returnsRow({ yes: BOOL })
        .build(),
    );
    return row?.yes === true;
  }

  async loadForDraft(id: string): Promise<DraftInput | null> {
    const { raw } = this.db;
    const [r] = await this.db.query(
      raw.sql`SELECT s.id, s."userId", s."jobId", s."postJobId", pr.id AS "profileId",
          s."toAddress",
          COALESCE((SELECT f.title FROM email_role_facts(s."jobId") f), s."roleTitle", '')
            AS "extractedTitle",
          jf.facts->'techStack'->'value'->'requirements' AS "techRequirements",
          jf.facts->'postingLanguages' AS "postingLanguages",
          (SELECT COALESCE(jsonb_agg(jsonb_build_object('technology', k.technology,
                                                        'isMain', k."isMain")), '[]'::jsonb)
             FROM profile_skills k WHERE k."profileId" = pr.id) AS skills,
          COALESCE(rk.label, pr.position) AS position, pr."yearsOfExperience",
          COALESCE(es."otherLanguages", 'translate') AS "otherLanguages"
        FROM email_sends s
        CROSS JOIN LATERAL (SELECT email_profile_for(s."userId", s."jobId") AS id) p
        JOIN profiles pr ON pr.id = p.id AND pr."userId" = s."userId"
        LEFT JOIN role_kinds rk ON rk.code = pr.position
        LEFT JOIN job_facts jf ON jf."jobId" = s."jobId"
        LEFT JOIN email_settings es ON es."userId" = s."userId"
        WHERE s.id = ${id}::uuid AND s.status = 'pending' AND s.source = 'auto'
          AND s."draftedAt" IS NULL AND s."dueAt" <= now()
          AND post_email_block(s."userId", s."jobId") IS NULL`
        .returnsRow({
          id: UUID,
          userId: UUID,
          jobId: UUID,
          postJobId: UUID,
          profileId: UUID,
          toAddress: TEXT,
          extractedTitle: TEXT,
          techRequirements: JSONB,
          postingLanguages: JSONB,
          skills: JSONB,
          position: TEXT,
          yearsOfExperience: INT,
          otherLanguages: TEXT,
        })
        .build(),
    );
    if (!r) return null;
    const tags = await this.db.orm.public.TechTag.where({
      status: 'approved',
    }).all();
    const techLabels = new Map<string, string>();
    for (const t of tags) {
      techLabels.set(t.code, t.label);
    }
    const languages = r.postingLanguages as {
      codes?: unknown;
      confident?: unknown;
    } | null;
    return {
      id: r.id as string,
      userId: r.userId as string,
      jobId: r.jobId as string,
      postJobId: r.postJobId as string,
      profileId: r.profileId as string,
      toAddress: r.toAddress as string,
      extractedTitle: r.extractedTitle as string,
      techRequirements: Array.isArray(r.techRequirements)
        ? (r.techRequirements as DraftInput['techRequirements'])
        : [],
      postingLanguages:
        languages && Array.isArray(languages.codes)
          ? {
              codes: languages.codes as string[],
              confident: languages.confident === true,
            }
          : null,
      skills: r.skills as DraftInput['skills'],
      techLabels,
      position: r.position as string,
      yearsOfExperience: r.yearsOfExperience as number,
      otherLanguages: otherLanguagesOf(r.otherLanguages),
    };
  }

  async loadForTranslation(id: string): Promise<TranslationInput | null> {
    const { raw } = this.db;
    const [r] = await this.db.query(
      raw.sql`SELECT s.id, s."userId", s."draftLanguage" AS language, p.id AS "profileId",
          COALESCE(es."otherLanguages", 'translate') AS "otherLanguages",
          t.subject, t.body, t."profileId" IS NOT NULL AS "templateFromProfile"
        FROM email_sends s
        CROSS JOIN LATERAL (
          SELECT COALESCE(email_profile_for(s."userId", s."jobId"), s."profileId") AS id) p
        LEFT JOIN email_settings es ON es."userId" = s."userId"
        LEFT JOIN LATERAL (
          SELECT t.subject, t.body, t."profileId" FROM email_templates t
           WHERE t."userId" = s."userId" AND t.language = 'en'
             AND (t."profileId" = p.id OR t."profileId" IS NULL)
           ORDER BY t."profileId" IS NULL
           LIMIT 1) t ON true
        WHERE s.id = ${id}::uuid AND s.status = 'pending' AND s.source = 'auto'
          AND s."draftedAt" IS NOT NULL AND s."dueAt" <= now()`
        .returnsRow({
          id: UUID,
          userId: UUID,
          language: TEXT,
          profileId: UUID,
          otherLanguages: TEXT,
          subject: TEXT,
          body: TEXT,
          templateFromProfile: BOOL,
        })
        .build(),
    );
    if (!r) return null;
    const subject = r.subject as string | null;
    const body = r.body as string | null;
    const own = subject !== null && body !== null;
    return {
      id: r.id as string,
      userId: r.userId as string,
      language: (r.language as string | null) ?? 'en',
      profileId: (r.profileId as string | null) ?? null,
      otherLanguages: otherLanguagesOf(r.otherLanguages),
      template: own ? { subject, body } : { ...DEFAULT_TEMPLATE },
      templateFromProfile: own && r.templateFromProfile === true,
    };
  }

  async recordDraft(
    id: string,
    language: string,
    slots: DraftSlots,
    questions: DraftQuestion[],
    hold: HoldReason | null = null,
  ): Promise<void> {
    const { raw } = this.db;
    const slotsJson = JSON.stringify(slots);
    const questionsJson = JSON.stringify(questions);
    // No hold: the function's NULL default (the raw SQL takes no JS null).
    const statement = hold
      ? raw.sql`SELECT 1 AS ok FROM email_record_draft(${id}::uuid, ${language}::text,
          ${slotsJson}::jsonb, ${questionsJson}::jsonb, ${hold}::text)`
      : raw.sql`SELECT 1 AS ok FROM email_record_draft(${id}::uuid, ${language}::text,
          ${slotsJson}::jsonb, ${questionsJson}::jsonb)`;
    await this.db.query(statement.returnsRow({ ok: INT }).build());
  }

  deferDraft(id: string, error: string): Promise<number> {
    return this.count(
      this.db.raw
        .sql`SELECT email_defer_draft(${id}::uuid, ${error}::text) AS n`,
    );
  }

  async delayDraft(id: string, error: string): Promise<void> {
    const { raw } = this.db;
    await this.db.query(
      raw.sql`SELECT 1 AS ok FROM email_delay_draft(${id}::uuid, ${error}::text)`
        .returnsRow({ ok: INT })
        .build(),
    );
  }

  async recordHeld(id: string, reason: HoldReason): Promise<void> {
    const { raw } = this.db;
    await this.db.query(
      raw.sql`SELECT 1 AS ok FROM email_record_held(${id}::uuid, ${reason}::text)`
        .returnsRow({ ok: INT })
        .build(),
    );
  }

  async recordSkipped(id: string, reason: 'no_mail_server'): Promise<void> {
    const { raw } = this.db;
    await this.db.query(
      raw.sql`SELECT 1 AS ok FROM email_record_skipped(${id}::uuid, ${reason}::text)`
        .returnsRow({ ok: INT })
        .build(),
    );
  }

  async findTemplate(
    userId: string,
    profileId: string | null,
    language: string,
  ): Promise<{ template: Template; language: string } | null> {
    const { raw } = this.db;
    // No profile: only the user-wide template (the raw SQL takes no JS null).
    const statement = profileId
      ? raw.sql`SELECT t.subject, t.body FROM email_templates t
          WHERE t."userId" = ${userId}::uuid AND t.language = ${language}::text
            AND (t."profileId" = ${profileId}::uuid OR t."profileId" IS NULL)
          ORDER BY t."profileId" IS NULL
          LIMIT 1`
      : raw.sql`SELECT t.subject, t.body FROM email_templates t
          WHERE t."userId" = ${userId}::uuid AND t.language = ${language}::text
            AND t."profileId" IS NULL
          LIMIT 1`;
    const [row] = await this.db.query(
      statement.returnsRow({ subject: TEXT, body: TEXT }).build(),
    );
    if (!row) return null;
    return {
      template: { subject: row.subject as string, body: row.body as string },
      language,
    };
  }

  async saveTranslation(
    userId: string,
    profileId: string | null,
    language: string,
    template: Template,
  ): Promise<void> {
    const { raw } = this.db;
    // Either unique index (per profile, or user-wide) keeps a template saved meanwhile.
    const statement = profileId
      ? raw.sql`INSERT INTO email_templates
            ("userId", "profileId", language, translated, subject, body, "createdAt", "updatedAt")
          VALUES (${userId}::uuid, ${profileId}::uuid, ${language}::text, true,
            ${template.subject}::text, ${template.body}::text, now(), now())
          ON CONFLICT DO NOTHING
          RETURNING id`
      : raw.sql`INSERT INTO email_templates
            ("userId", "profileId", language, translated, subject, body, "createdAt", "updatedAt")
          VALUES (${userId}::uuid, NULL, ${language}::text, true,
            ${template.subject}::text, ${template.body}::text, now(), now())
          ON CONFLICT DO NOTHING
          RETURNING id`;
    await this.db.query(statement.returnsRow({ id: UUID }).build());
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
          t.subject, t.body, t."profileId" IS NOT NULL AS "templateFromProfile", u.name,
          (SELECT c.value FROM contacts c
            WHERE c."userId" = s."userId" AND c.kind = 'linkedin'
            ORDER BY c."isPrimary" DESC, c."createdAt", c.id LIMIT 1) AS linkedin,
          pr."resumeKey", pr."resumeFilename", m.checks AS "matchReasons",
          pr.id AS "profileId", COALESCE(rk.label, pr.position) AS position,
          pr."yearsOfExperience", pr."noticePeriodDays",
          s."draftLanguage", s."draftSlots",
          COALESCE(es."otherLanguages", 'translate') AS "otherLanguages"
        FROM email_sends s
        JOIN normalized_jobs j ON j.id = s."jobId"
        LEFT JOIN gmail_connections g ON g."userId" = s."userId"
        LEFT JOIN users u ON u.id = s."userId"
        LEFT JOIN profiles pr ON pr.id = s."profileId" AND pr."userId" = s."userId"
        LEFT JOIN role_kinds rk ON rk.code = pr.position
        LEFT JOIN email_settings es ON es."userId" = s."userId"
        LEFT JOIN job_matches m ON m.id = s."matchId"
        LEFT JOIN LATERAL (
          SELECT t.subject, t.body, t."profileId" FROM email_templates t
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
          templateFromProfile: BOOL,
          profileId: UUID,
          position: TEXT,
          yearsOfExperience: INT,
          noticePeriodDays: INT,
          draftLanguage: TEXT,
          draftSlots: JSONB,
          otherLanguages: TEXT,
        })
        .build(),
    );
    if (!r) return null;
    const subject = r.subject as string | null;
    const body = r.body as string | null;
    const resumeKey = r.resumeKey as string | null;
    const resumeFilename = r.resumeFilename as string | null;
    const profileId = (r.profileId as string | null) ?? null;
    const draftLanguage = (r.draftLanguage as string | null) ?? null;
    const draftSlots = (r.draftSlots as DraftSlots | null) ?? null;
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
      templateFromProfile: subject !== null && r.templateFromProfile === true,
      profileId,
      profile: profileId
        ? {
            position: r.position as string,
            yearsOfExperience: r.yearsOfExperience as number,
            noticePeriodDays: r.noticePeriodDays as number,
          }
        : null,
      draft:
        r.source === 'auto' && draftLanguage !== null && draftSlots !== null
          ? { language: draftLanguage, slots: draftSlots }
          : null,
      otherLanguages: otherLanguagesOf(r.otherLanguages),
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
