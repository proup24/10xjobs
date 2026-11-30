#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/0a54d92152ce40d9a4b5f39d74cda376c8f28a119e29c73cf5853eec25abdf6d/contract';
import endContract from '../../snapshots/0a54d92152ce40d9a4b5f39d74cda376c8f28a119e29c73cf5853eec25abdf6d/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/bd836d74c735cbf79c896bbf58155d9b8f61c66f084951cf1a40ff4049639e46/contract';
import startContract from '../../snapshots/bd836d74c735cbf79c896bbf58155d9b8f61c66f084951cf1a40ff4049639e46/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
  fn,
  lit,
  primaryKey,
  rawSql,
  sql,
} from '@prisma/orm-postgres/migration';

// NOTE: the invariant email-sends-functions in ../refs/db.json decides whether the raw op runs
// on a fresh database. Advancing the `db` ref writes `invariants: []`; re-add every earlier
// invariant and this one.
//
// Slice 05 part 2 (spec 2026-11-29-send-email-design, "The rules"): the same-role helpers the
// engine's pacing rules read. Engine-only (no client grants).
//
// email_title_key folds a role title to a comparison key: lowercase, common abbreviations and
// spellings replaced as whole words (\m and \M are Postgres word boundaries, so "devops" and
// "engineering" stay as they are; the dot after sr/jr goes with the other punctuation), then
// everything but [a-z0-9] dropped.
const emailTitleKey = String.raw`CREATE OR REPLACE FUNCTION public.email_title_key(p_title text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT regexp_replace(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(
              regexp_replace(
                regexp_replace(
                  regexp_replace(lower(p_title), '\msr\M', 'senior', 'g'),
                  '\mjr\M', 'junior', 'g'),
                '\mfull[ -]stack\M', 'fullstack', 'g'),
              '\mfront[ -]end\M', 'frontend', 'g'),
            '\mback[ -]end\M', 'backend', 'g'),
          '\meng\M', 'engineer', 'g'),
        '\mdev\M', 'developer', 'g'),
      '\mswe\M', 'software engineer', 'g'),
    '[^a-z0-9]', '', 'g');
$function$;
REVOKE EXECUTE ON FUNCTION public.email_title_key(text) FROM PUBLIC, anon, authenticated;`;

// The role's facts for the same-role rule: the title from the role's entry (by roleKey) in its
// post's current post extraction (as post_role_contact_email reads it), the rest from
// job_facts.facts. mainStack is the main requirements' technology code, or lower(text) when it
// has none. No row when the job is not a post role with an entry in its post's extraction.
const emailRoleFacts = String.raw`CREATE OR REPLACE FUNCTION public.email_role_facts(p_job uuid)
 RETURNS TABLE(title text, "roleKind" text, seniority text, "mainStack" text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN QUERY
  SELECT NULLIF(r.value->>'title', ''),
         f.facts->'position'->'value'->>'roleKind',
         f.facts->'seniority'->>'value',
         COALESCE(
           (SELECT array_agg(COALESCE(q.req->'technology'->>'code', lower(q.req->'technology'->>'text'))
                             ORDER BY q.ord)
              FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(f.facts->'techStack'->'value'->'requirements') = 'array'
                     THEN f.facts->'techStack'->'value'->'requirements' ELSE '[]'::jsonb END)
                WITH ORDINALITY q(req, ord)
             WHERE q.req->>'kind' = 'main'
               AND COALESCE(q.req->'technology'->>'code', lower(q.req->'technology'->>'text')) IS NOT NULL),
           '{}'::text[])
    FROM public.normalized_jobs j
    JOIN public.normalized_jobs p ON p.id = j."parentJobId"
    JOIN public.job_extractions e ON e.id = p."currentExtractionId" AND e."docType" = 'post'
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(e.data->'roles') = 'array' THEN e.data->'roles' ELSE '[]'::jsonb END) r(value)
    LEFT JOIN public.job_facts f ON f."jobId" = j.id
   WHERE j.id = p_job AND j.kind = 'post_role'
     AND r.value->>'roleKey' = j."roleKey"
   LIMIT 1;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_role_facts(uuid) FROM PUBLIC, anon, authenticated;`;

// Two roles are the same when their title keys match, or when their kinds and seniorities each
// agree (a null on either side agrees) and their main stacks overlap (an empty one overlaps).
const emailSameRole = String.raw`CREATE OR REPLACE FUNCTION public.email_same_role(
  a_title_key text, a_kind text, a_seniority text, a_stack text[],
  b_title_key text, b_kind text, b_seniority text, b_stack text[])
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT COALESCE(a_title_key = b_title_key, false)
    OR ((a_kind IS NULL OR b_kind IS NULL OR a_kind = b_kind)
        AND (a_seniority IS NULL OR b_seniority IS NULL OR a_seniority = b_seniority)
        AND (COALESCE(cardinality(a_stack), 0) = 0 OR COALESCE(cardinality(b_stack), 0) = 0
             OR a_stack && b_stack));
$function$;
REVOKE EXECUTE ON FUNCTION public.email_same_role(text, text, text, text[], text, text, text, text[])
  FROM PUBLIC, anon, authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'job_decisions',
        constraint: 'job_decisions_source_fb6fe6b2',
      }),
      this.createTable({
        schema: 'public',
        table: 'email_sends',
        columns: [
          col('attachmentFilename', 'text', {
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('attempts', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('body', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('claimedAt', 'timestamptz(3)', {
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('dueAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('gmailMessageId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('gmailThreadId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'uuid', {
            notNull: true,
            default: fn(sql`gen_random_uuid()`),
            codecRef: { codecId: 'pg/uuid@1' },
          }),
          col('jobId', 'uuid', {
            notNull: true,
            codecRef: { codecId: 'pg/uuid@1' },
          }),
          col('lastError', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('mainStack', 'text[]', {
            notNull: true,
            default: lit([]),
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('matchId', 'uuid', { codecRef: { codecId: 'pg/uuid@1' } }),
          col('matchReasons', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('maybeSent', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('postJobId', 'uuid', {
            notNull: true,
            codecRef: { codecId: 'pg/uuid@1' },
          }),
          col('profileId', 'uuid', {
            notNull: true,
            codecRef: { codecId: 'pg/uuid@1' },
          }),
          col('reason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('roleKind', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('roleTitle', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('seniority', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('sentAt', 'timestamptz(3)', {
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('source', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('status', 'text', {
            notNull: true,
            default: lit('pending'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('subject', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('titleKey', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('toAddress', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('toNormalized', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('userId', 'uuid', {
            notNull: true,
            codecRef: { codecId: 'pg/uuid@1' },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'email_sends_last_error_length_5e9b873d',
            sql`"lastError" IS NULL OR char_length("lastError") <= 200`,
          ),
          checkExpression(
            'email_sends_mainStack_elem_not_null_d36ad2ed',
            sql`array_position("mainStack", NULL) IS NULL`,
          ),
          checkExpression(
            'email_sends_source_83b63d5c',
            sql`source IN ('auto','hand')`,
          ),
          checkExpression(
            'email_sends_status_787b3224',
            sql`status IN ('pending','sending','sent','failed','cancelled','skipped')`,
          ),
        ],
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'job_decisions',
        constraint: 'job_decisions_source_687a1c8c',
        expression: sql`source IN ('app','webhook','email')`,
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_jobId_idx_623c8f77',
        columns: ['jobId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_live_post_3afd7f67',
        columns: ['userId', 'postJobId'],
        extras: {
          where: sql`status IN ('pending','sending','sent')`,
          unique: true,
        },
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_matchId_idx_4caf5ecc',
        columns: ['matchId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_postJobId_idx_2815f3b8',
        columns: ['postJobId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_profileId_userId_idx_2d3ae1fb',
        columns: ['profileId', 'userId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_status_dueAt_idx_0bd78a2c',
        columns: ['status', 'dueAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_userId_idx_a489d58a',
        columns: ['userId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_userId_sentAt_idx_3005d120',
        columns: ['userId', 'sentAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_userId_toNormalized_sentAt_idx_3c5356b3',
        columns: ['userId', 'toNormalized', 'sentAt'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_sends',
        foreignKey: {
          name: 'email_sends_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'users', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_sends',
        foreignKey: {
          name: 'email_sends_profileId_userId_fkey',
          columns: ['profileId', 'userId'],
          references: {
            schema: 'public',
            table: 'profiles',
            columns: ['id', 'userId'],
          },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_sends',
        foreignKey: {
          name: 'email_sends_jobId_fkey',
          columns: ['jobId'],
          references: {
            schema: 'public',
            table: 'normalized_jobs',
            columns: ['id'],
          },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_sends',
        foreignKey: {
          name: 'email_sends_postJobId_fkey',
          columns: ['postJobId'],
          references: {
            schema: 'public',
            table: 'normalized_jobs',
            columns: ['id'],
          },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_sends',
        foreignKey: {
          name: 'email_sends_matchId_fkey',
          columns: ['matchId'],
          references: {
            schema: 'public',
            table: 'job_matches',
            columns: ['id'],
          },
          onDelete: 'setNull',
        },
      }),
      this.enableRowLevelSecurity({ schema: 'public', table: 'email_sends' }),
      this.createRlsPolicy({
        schema: 'public',
        table: 'email_sends',
        policy: {
          naming: {
            kind: 'wire',
            prefix: 'email_sends_owner_read',
            hash: 'ab58a1a7',
          },
          tableName: 'email_sends',
          namespaceId: 'public',
          operation: 'select',
          roles: ['authenticated'],
          using: sql`"userId" = auth.uid()`,
          permissive: true,
        },
      }),
      rawSql({
        id: 'functions.email_sends',
        invariantId: 'email-sends-functions',
        label: 'email_title_key, email_role_facts, email_same_role',
        operationClass: 'additive',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'email_sends',
          },
        },
        precheck: [],
        execute: [
          { description: 'create email_title_key', sql: emailTitleKey },
          { description: 'create email_role_facts', sql: emailRoleFacts },
          { description: 'create email_same_role', sql: emailSameRole },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
