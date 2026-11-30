#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/fcd758958d6d0b5f31c52884fa63c013da9604600935a1ddd6bceaa1d3c7418e/contract';
import endContract from '../../snapshots/fcd758958d6d0b5f31c52884fa63c013da9604600935a1ddd6bceaa1d3c7418e/contract.json' with { type: 'json' };
import startContract from '../../snapshots/fcd758958d6d0b5f31c52884fa63c013da9604600935a1ddd6bceaa1d3c7418e/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariant
// (email-engine-retry) in ../refs/db.json decides whether it runs on a fresh database.
// Advancing the `db` ref writes `invariants: []`; re-add every earlier invariant and this one.
//
// Slice 05 part 2 (spec 2026-11-29-send-email-design, "Retries"): an error inside the engine
// after the claim (a storage outage, a blank value the claim will hold next time) is not a Gmail
// failure. email_record_failure keeps the attempt the claim counted, so five engine errors would
// use up the Gmail backoff and a single later 503 would fail the row. This gives the attempt
// back, like email_hold_no_gmail: the row is pending again in a minute, with lastError kept.

const emailRecordEngineRetry = String.raw`CREATE OR REPLACE FUNCTION public.email_record_engine_retry(
  p_id uuid, p_error text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
  v_post uuid;
BEGIN
  SELECT s."userId", s."postJobId" INTO v_user, v_post FROM public.email_sends s WHERE s.id = p_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- The post's email lock before the row (email_post_lock_key's lock order).
  PERFORM pg_advisory_xact_lock(public.email_post_lock_key(v_user, v_post));
  UPDATE public.email_sends s
     SET status = 'pending', attempts = GREATEST(s.attempts - 1, 0),
         "dueAt" = now() + interval '1 minute', "lastError" = left(p_error, 200),
         "claimedAt" = NULL, "updatedAt" = now()
   WHERE s.id = p_id AND s.status = 'sending';
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_record_engine_retry(uuid, text)
  FROM PUBLIC, anon, authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'functions.email_record_engine_retry',
        invariantId: 'email-engine-retry',
        label:
          'email_record_engine_retry: an engine error after the claim gives the attempt back',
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
          {
            description: 'create email_record_engine_retry',
            sql: emailRecordEngineRetry,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
