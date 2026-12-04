#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/b4f7a7477b8ca2cc6e33a58b9323ffc894b6490417b22737c1b2a56ba60fd338/contract';
import endContract from '../../snapshots/b4f7a7477b8ca2cc6e33a58b9323ffc894b6490417b22737c1b2a56ba60fd338/contract.json' with { type: 'json' };
import startContract from '../../snapshots/b4f7a7477b8ca2cc6e33a58b9323ffc894b6490417b22737c1b2a56ba60fd338/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariant
// (no-mail-server-functions) in ../refs/db.json decides whether it runs on a fresh database.
// Advancing the `db` ref writes `invariants: []`; re-add every earlier invariant and this one.
//
// No mail server (spec 2026-12-04-no-mail-server): an address whose domain has no MX record is
// not emailed.
// - email_record_held: copied verbatim from 20261201T2345_email_held_drafts, with 'no_mail_server'
//   added to the allowed reasons (an automatic row is held for it).
// - email_record_skipped: a sending hand row is skipped for 'no_mail_server' (its attempts stay;
//   a skipped hand row settles no webhook). Any other reason raises.

const emailRecordHeld = String.raw`CREATE OR REPLACE FUNCTION public.email_record_held(p_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
  v_post uuid;
BEGIN
  IF p_reason NOT IN ('needs_answers', 'draft_failed', 'translation_failed', 'check_failed',
                      'wrong_language', 'no_mail_server') THEN
    RAISE EXCEPTION 'email_record_held: unknown hold reason %', p_reason;
  END IF;
  SELECT s."userId", s."postJobId" INTO v_user, v_post FROM public.email_sends s WHERE s.id = p_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- The post's email lock before the row (email_post_lock_key's lock order).
  PERFORM pg_advisory_xact_lock(public.email_post_lock_key(v_user, v_post));
  UPDATE public.email_sends s
     SET status = 'held', reason = p_reason, "claimedAt" = NULL, "updatedAt" = now()
   WHERE s.id = p_id AND s.source = 'auto' AND s.status IN ('pending', 'sending');
  IF FOUND THEN
    PERFORM public.email_settle_webhook(p_id);
  END IF;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_record_held(uuid, text) FROM PUBLIC, anon, authenticated;`;

const emailRecordSkipped = String.raw`CREATE OR REPLACE FUNCTION public.email_record_skipped(p_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
  v_post uuid;
BEGIN
  IF p_reason <> 'no_mail_server' THEN
    RAISE EXCEPTION 'email_record_skipped: unknown skip reason %', p_reason;
  END IF;
  SELECT s."userId", s."postJobId" INTO v_user, v_post FROM public.email_sends s WHERE s.id = p_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- The post's email lock before the row (email_post_lock_key's lock order).
  PERFORM pg_advisory_xact_lock(public.email_post_lock_key(v_user, v_post));
  -- A hand row only: it settles no webhook (an automatic row is held instead).
  UPDATE public.email_sends s
     SET status = 'skipped', reason = p_reason, "claimedAt" = NULL, "updatedAt" = now()
   WHERE s.id = p_id AND s.source = 'hand' AND s.status = 'sending';
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_record_skipped(uuid, text) FROM PUBLIC, anon, authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'functions.no_mail_server',
        invariantId: 'no-mail-server-functions',
        label:
          'email_record_held, email_record_skipped: the no_mail_server hold and skip',
        operationClass: 'data',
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
          { description: 'replace email_record_held', sql: emailRecordHeld },
          {
            description: 'create email_record_skipped',
            sql: emailRecordSkipped,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
