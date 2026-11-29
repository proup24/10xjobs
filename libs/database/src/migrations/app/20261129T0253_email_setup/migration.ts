#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/a0917348c1267aba2f41c5b39988f9d003b36a3dadd7f37284afb66803615824/contract';
import startContract from '../../snapshots/a0917348c1267aba2f41c5b39988f9d003b36a3dadd7f37284afb66803615824/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/d22b0f3db0d68c3822f498a9a1bd90ef90c6313d5d95fa172eb538c452b8bd32/contract';
import endContract from '../../snapshots/d22b0f3db0d68c3822f498a9a1bd90ef90c6313d5d95fa172eb538c452b8bd32/contract.json' with { type: 'json' };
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

// NOTE: invariants (email-setup-functions, email-setup-triggers) in ../refs/db.json decide
// whether the raw ops run on a fresh database. Advancing the `db` ref writes `invariants: []`;
// re-add every earlier invariant and these.
//
// Slice 05 part 1 (spec 2026-11-29-send-email-design): Gmail connection, sending settings,
// templates and blocked addresses. The two IMMUTABLE functions mirror @xjobs/email exactly
// (normalizeAddress, validateTemplate); apps/db-tests runs the lib's ADDRESS_CASES and
// TEMPLATE_CASES against them. They run before the tables: email_templates' check calls
// email_template_valid.

// JavaScript's whitespace (\s, and what String.prototype.trim strips), as a regex bracket body.
// Not the POSIX space class: it keeps U+FEFF and adds U+0085, so a BOM-prefixed address would
// be stored unnormalized and never match.
const ws = String.raw`\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff`;

// normalizeAddress: trim, lowercase, exactly one '@', no whitespace, the local part cut at the
// first '+' and non-empty, a dot somewhere in the domain. Null when invalid.
const normalizeEmailAddress = String.raw`CREATE OR REPLACE FUNCTION public.normalize_email_address(p_input text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_address text;
  v_local text;
  v_domain text;
BEGIN
  IF p_input IS NULL THEN
    RETURN NULL;
  END IF;
  v_address := lower(regexp_replace(p_input, '^[${ws}]+|[${ws}]+$', '', 'g'));
  IF char_length(v_address) - char_length(replace(v_address, '@', '')) <> 1 THEN
    RETURN NULL;
  END IF;
  IF v_address ~ '[${ws}]' THEN
    RETURN NULL;
  END IF;
  v_local := split_part(split_part(v_address, '@', 1), '+', 1);
  v_domain := split_part(v_address, '@', 2);
  IF v_local = '' OR strpos(v_domain, '.') = 0 THEN
    RETURN NULL;
  END IF;
  RETURN v_local || '@' || v_domain;
END
$function$;`;

// validateTemplate, per field: not empty or whitespace only, at most 200 (subject) or 5000
// (body) characters, the subject on one line, and no brace left once every exact {role},
// {name} and {linkedin} is removed (one left-to-right pass, like the lib's global regex).
const emailTemplateValid = String.raw`CREATE OR REPLACE FUNCTION public.email_template_valid(subject text, body text)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
BEGIN
  IF subject IS NULL OR body IS NULL THEN
    RETURN false;
  END IF;
  IF subject !~ '[^${ws}]' OR char_length(subject) > 200
     OR strpos(subject, chr(10)) > 0 OR strpos(subject, chr(13)) > 0
     OR regexp_replace(subject, '\{(role|name|linkedin)\}', '', 'g') ~ '[{}]' THEN
    RETURN false;
  END IF;
  IF body !~ '[^${ws}]' OR char_length(body) > 5000
     OR regexp_replace(body, '\{(role|name|linkedin)\}', '', 'g') ~ '[{}]' THEN
    RETURN false;
  END IF;
  RETURN true;
END
$function$;`;

// A blocked address is stored normalized; an address that does not normalize is refused.
const blockedAddressesNormalize = String.raw`CREATE OR REPLACE FUNCTION public.blocked_addresses_normalize()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  NEW.address := public.normalize_email_address(NEW.address);
  IF NEW.address IS NULL THEN
    RAISE EXCEPTION 'blocked_addresses: not an email address'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.blocked_addresses_normalize() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS blocked_addresses_normalize ON public.blocked_addresses;
CREATE TRIGGER blocked_addresses_normalize
  BEFORE INSERT ON public.blocked_addresses
  FOR EACH ROW EXECUTE FUNCTION public.blocked_addresses_normalize();`;

// Pausing stamps pausedAt and, unless the writer (the engine's burst pause) gave one, records
// the user as the reason; resuming clears the reason and stamps resumedAt.
const emailSettingsPauseBookkeeping = String.raw`CREATE OR REPLACE FUNCTION public.email_settings_pause_bookkeeping()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.paused AND (TG_OP = 'INSERT' OR NOT OLD.paused) THEN
    NEW."pausedAt" := now();
    IF NEW."pausedReason" IS NULL THEN
      NEW."pausedReason" := 'user';
    END IF;
  ELSIF NOT NEW.paused AND TG_OP = 'UPDATE' AND OLD.paused THEN
    NEW."pausedReason" := NULL;
    NEW."resumedAt" := now();
  END IF;
  RETURN NEW;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_settings_pause_bookkeeping() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS email_settings_pause_bookkeeping ON public.email_settings;
CREATE TRIGGER email_settings_pause_bookkeeping
  BEFORE INSERT OR UPDATE ON public.email_settings
  FOR EACH ROW EXECUTE FUNCTION public.email_settings_pause_bookkeeping();`;

// The template preview's role: the title of the caller's newest qualified post role match, read
// from its post's current post extraction by roleKey (as post_role_contact_email reads the
// email). Null when the caller has none.
const emailPreviewRole = String.raw`CREATE OR REPLACE FUNCTION public.email_preview_role()
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (SELECT NULLIF(r.value->>'title', '')
            FROM public.job_matches m
            JOIN public.normalized_jobs j ON j.id = m."jobId" AND j.kind = 'post_role'
            JOIN public.normalized_jobs p ON p.id = j."parentJobId"
            JOIN public.job_extractions e ON e.id = p."currentExtractionId" AND e."docType" = 'post'
            CROSS JOIN LATERAL jsonb_array_elements(
              CASE WHEN jsonb_typeof(e.data->'roles') = 'array' THEN e.data->'roles' ELSE '[]'::jsonb END) r(value)
           WHERE m."userId" = auth.uid() AND m.outcome = 'qualified'
             AND r.value->>'roleKey' = j."roleKey"
             AND NULLIF(r.value->>'title', '') IS NOT NULL
           ORDER BY m."decidedAt" DESC, m.id DESC
           LIMIT 1);
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_preview_role() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.email_preview_role() TO authenticated;`;

// Engine-only: RLS with no policies already hides it; no grants either, so a client gets a
// privilege error rather than an empty read.
const gmailConnectionsRevoke = String.raw`REVOKE ALL ON public.gmail_connections FROM anon, authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'functions.email_setup',
        invariantId: 'email-setup-functions',
        label:
          'normalize_email_address and email_template_valid, mirrors of @xjobs/email',
        operationClass: 'additive',
        target: {
          id: 'postgres',
          details: { schema: 'public', objectType: 'table', name: 'users' },
        },
        precheck: [],
        execute: [
          {
            description: 'create normalize_email_address',
            sql: normalizeEmailAddress,
          },
          {
            description: 'create email_template_valid',
            sql: emailTemplateValid,
          },
        ],
        postcheck: [],
      }),
      this.createTable({
        schema: 'public',
        table: 'blocked_addresses',
        columns: [
          col('address', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('id', 'uuid', {
            notNull: true,
            default: fn(sql`gen_random_uuid()`),
            codecRef: { codecId: 'pg/uuid@1' },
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
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'email_settings',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('dailyCap', 'int4', {
            notNull: true,
            default: lit(50),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('paused', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('pausedAt', 'timestamptz(3)', {
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('pausedReason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('profileOrder', 'uuid[]', {
            notNull: true,
            default: lit([]),
            codecRef: { codecId: 'pg/uuid@1', many: true },
          }),
          col('resumedAt', 'timestamptz(3)', {
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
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
          primaryKey(['userId']),
          checkExpression(
            'email_settings_daily_cap_range_2ced7623',
            sql`"dailyCap" BETWEEN 1 AND 100`,
          ),
          checkExpression(
            'email_settings_paused_reason_85617238',
            sql`"pausedReason" IN ('user','burst')`,
          ),
          checkExpression(
            'email_settings_profileOrder_elem_not_null_e0f73017',
            sql`array_position("profileOrder", NULL) IS NULL`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'email_templates',
        columns: [
          col('body', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('id', 'uuid', {
            notNull: true,
            default: fn(sql`gen_random_uuid()`),
            codecRef: { codecId: 'pg/uuid@1' },
          }),
          col('profileId', 'uuid', { codecRef: { codecId: 'pg/uuid@1' } }),
          col('subject', 'text', {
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
            'email_templates_valid_e4fe57e5',
            sql`public.email_template_valid(subject, body)`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'gmail_connections',
        columns: [
          col('address', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('connectedAt', 'timestamptz(3)', {
            notNull: true,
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
          col('expiresAt', 'timestamptz(3)', {
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('refreshTokenCiphertext', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('revokedAt', 'timestamptz(3)', {
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('scopes', 'text[]', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('sendingSince', 'timestamptz(3)', {
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('status', 'text', {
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
          primaryKey(['userId']),
          checkExpression(
            'gmail_connections_scopes_elem_not_null_de6fcc8e',
            sql`array_position("scopes", NULL) IS NULL`,
          ),
          checkExpression(
            'gmail_connections_status_1c056470',
            sql`status IN ('connected','revoked')`,
          ),
        ],
      }),
      this.addUnique({
        schema: 'public',
        table: 'blocked_addresses',
        constraint: 'blocked_addresses_userId_address_key',
        columns: ['userId', 'address'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'email_templates',
        constraint: 'email_templates_userId_profileId_key',
        columns: ['userId', 'profileId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'blocked_addresses',
        index: 'blocked_addresses_userId_idx_a489d58a',
        columns: ['userId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_templates',
        index: 'email_templates_profileId_userId_idx_2d3ae1fb',
        columns: ['profileId', 'userId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_templates',
        index: 'email_templates_userId_idx_a489d58a',
        columns: ['userId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_templates',
        index: 'email_templates_user_wide_e33d8c88',
        columns: ['userId'],
        extras: { where: sql`"profileId" IS NULL`, unique: true },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'blocked_addresses',
        foreignKey: {
          name: 'blocked_addresses_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'users', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_settings',
        foreignKey: {
          name: 'email_settings_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'users', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_templates',
        foreignKey: {
          name: 'email_templates_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'users', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_templates',
        foreignKey: {
          name: 'email_templates_profileId_userId_fkey',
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
        table: 'gmail_connections',
        foreignKey: {
          name: 'gmail_connections_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'users', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.enableRowLevelSecurity({
        schema: 'public',
        table: 'blocked_addresses',
      }),
      this.enableRowLevelSecurity({
        schema: 'public',
        table: 'email_settings',
      }),
      this.enableRowLevelSecurity({
        schema: 'public',
        table: 'email_templates',
      }),
      this.enableRowLevelSecurity({
        schema: 'public',
        table: 'gmail_connections',
      }),
      this.createRlsPolicy({
        schema: 'public',
        table: 'blocked_addresses',
        policy: {
          naming: {
            kind: 'wire',
            prefix: 'blocked_addresses_owner_delete',
            hash: '8d4763aa',
          },
          tableName: 'blocked_addresses',
          namespaceId: 'public',
          operation: 'delete',
          roles: ['authenticated'],
          using: sql`"userId" = auth.uid()`,
          permissive: true,
        },
      }),
      this.createRlsPolicy({
        schema: 'public',
        table: 'blocked_addresses',
        policy: {
          naming: {
            kind: 'wire',
            prefix: 'blocked_addresses_owner_insert',
            hash: 'e7171a20',
          },
          tableName: 'blocked_addresses',
          namespaceId: 'public',
          operation: 'insert',
          roles: ['authenticated'],
          withCheck: sql`"userId" = auth.uid()`,
          permissive: true,
        },
      }),
      this.createRlsPolicy({
        schema: 'public',
        table: 'blocked_addresses',
        policy: {
          naming: {
            kind: 'wire',
            prefix: 'blocked_addresses_owner_read',
            hash: 'ab58a1a7',
          },
          tableName: 'blocked_addresses',
          namespaceId: 'public',
          operation: 'select',
          roles: ['authenticated'],
          using: sql`"userId" = auth.uid()`,
          permissive: true,
        },
      }),
      this.createRlsPolicy({
        schema: 'public',
        table: 'email_settings',
        policy: {
          naming: {
            kind: 'wire',
            prefix: 'email_settings_owner_insert',
            hash: 'e7171a20',
          },
          tableName: 'email_settings',
          namespaceId: 'public',
          operation: 'insert',
          roles: ['authenticated'],
          withCheck: sql`"userId" = auth.uid()`,
          permissive: true,
        },
      }),
      this.createRlsPolicy({
        schema: 'public',
        table: 'email_settings',
        policy: {
          naming: {
            kind: 'wire',
            prefix: 'email_settings_owner_read',
            hash: 'ab58a1a7',
          },
          tableName: 'email_settings',
          namespaceId: 'public',
          operation: 'select',
          roles: ['authenticated'],
          using: sql`"userId" = auth.uid()`,
          permissive: true,
        },
      }),
      this.createRlsPolicy({
        schema: 'public',
        table: 'email_settings',
        policy: {
          naming: {
            kind: 'wire',
            prefix: 'email_settings_owner_update',
            hash: '027386ad',
          },
          tableName: 'email_settings',
          namespaceId: 'public',
          operation: 'update',
          roles: ['authenticated'],
          using: sql`"userId" = auth.uid()`,
          withCheck: sql`"userId" = auth.uid()`,
          permissive: true,
        },
      }),
      this.createRlsPolicy({
        schema: 'public',
        table: 'email_templates',
        policy: {
          naming: {
            kind: 'wire',
            prefix: 'email_templates_owner_delete',
            hash: '8d4763aa',
          },
          tableName: 'email_templates',
          namespaceId: 'public',
          operation: 'delete',
          roles: ['authenticated'],
          using: sql`"userId" = auth.uid()`,
          permissive: true,
        },
      }),
      this.createRlsPolicy({
        schema: 'public',
        table: 'email_templates',
        policy: {
          naming: {
            kind: 'wire',
            prefix: 'email_templates_owner_insert',
            hash: 'e7171a20',
          },
          tableName: 'email_templates',
          namespaceId: 'public',
          operation: 'insert',
          roles: ['authenticated'],
          withCheck: sql`"userId" = auth.uid()`,
          permissive: true,
        },
      }),
      this.createRlsPolicy({
        schema: 'public',
        table: 'email_templates',
        policy: {
          naming: {
            kind: 'wire',
            prefix: 'email_templates_owner_read',
            hash: 'ab58a1a7',
          },
          tableName: 'email_templates',
          namespaceId: 'public',
          operation: 'select',
          roles: ['authenticated'],
          using: sql`"userId" = auth.uid()`,
          permissive: true,
        },
      }),
      this.createRlsPolicy({
        schema: 'public',
        table: 'email_templates',
        policy: {
          naming: {
            kind: 'wire',
            prefix: 'email_templates_owner_update',
            hash: '027386ad',
          },
          tableName: 'email_templates',
          namespaceId: 'public',
          operation: 'update',
          roles: ['authenticated'],
          using: sql`"userId" = auth.uid()`,
          withCheck: sql`"userId" = auth.uid()`,
          permissive: true,
        },
      }),
      rawSql({
        id: 'functions.email_setup_triggers',
        invariantId: 'email-setup-triggers',
        label:
          'blocked_addresses and email_settings triggers, email_preview_role, gmail_connections grants',
        operationClass: 'additive',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'email_settings',
          },
        },
        precheck: [],
        execute: [
          {
            description: 'create the blocked_addresses_normalize trigger',
            sql: blockedAddressesNormalize,
          },
          {
            description: 'create the email_settings_pause_bookkeeping trigger',
            sql: emailSettingsPauseBookkeeping,
          },
          { description: 'create email_preview_role', sql: emailPreviewRole },
          {
            description: 'revoke every grant on gmail_connections',
            sql: gmailConnectionsRevoke,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
