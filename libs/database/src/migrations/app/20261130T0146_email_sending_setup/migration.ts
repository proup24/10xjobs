#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/bd836d74c735cbf79c896bbf58155d9b8f61c66f084951cf1a40ff4049639e46/contract';
import endContract from '../../snapshots/bd836d74c735cbf79c896bbf58155d9b8f61c66f084951cf1a40ff4049639e46/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/d22b0f3db0d68c3822f498a9a1bd90ef90c6313d5d95fa172eb538c452b8bd32/contract';
import startContract from '../../snapshots/d22b0f3db0d68c3822f498a9a1bd90ef90c6313d5d95fa172eb538c452b8bd32/contract.json' with { type: 'json' };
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

// NOTE: the invariant email-sending-setup in ../refs/db.json decides whether the raw op runs on
// a fresh database. Advancing the `db` ref writes `invariants: []`; re-add every earlier
// invariant and this one.
//
// Slice 05 part 2 (spec 2026-11-29-send-email-design): the one email_runtime row (sending off),
// email_sending_on(), and column grants that stop clients writing the pause bookkeeping columns
// (the BEFORE trigger email_settings_pause_bookkeeping runs as the table owner, so it still
// stamps them). UPDATE includes "userId" because PostgREST's upsert writes the conflict key in
// its DO UPDATE SET (the web app's upserts); RLS pins it to auth.uid() and it is the primary
// key, so it cannot change. Engine-only email_runtime: RLS on, no policies, no grants.
const emailSendingSetup = String.raw`INSERT INTO public.email_runtime (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
REVOKE ALL ON public.email_runtime FROM anon, authenticated;
CREATE OR REPLACE FUNCTION public.email_sending_on()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT COALESCE((SELECT "sendingOn" FROM public.email_runtime WHERE id = 1), false);
$function$;
REVOKE EXECUTE ON FUNCTION public.email_sending_on() FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE ON public.email_settings FROM authenticated;
GRANT INSERT ("userId", "dailyCap", paused, "profileOrder"), UPDATE ("userId", "dailyCap", paused, "profileOrder")
  ON public.email_settings TO authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createTable({
        schema: 'public',
        table: 'email_runtime',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('firstOnAt', 'timestamptz(3)', {
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('gateModel', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('gatePromptHash', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('gateSchemaVersion', 'int4', {
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('id', 'int2', {
            notNull: true,
            codecRef: { codecId: 'pg/int2@1' },
          }),
          col('sendingOn', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('updatedAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('email_runtime_single_row_7faf435e', sql`id = 1`),
        ],
      }),
      this.enableRowLevelSecurity({ schema: 'public', table: 'email_runtime' }),
      rawSql({
        id: 'functions.email_sending_setup',
        invariantId: 'email-sending-setup',
        label:
          'email_runtime row, email_sending_on, email_settings column grants',
        operationClass: 'additive',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'email_runtime',
          },
        },
        precheck: [],
        execute: [
          {
            description:
              'insert the email_runtime row, create email_sending_on, lock the email_settings columns',
            sql: emailSendingSetup,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
