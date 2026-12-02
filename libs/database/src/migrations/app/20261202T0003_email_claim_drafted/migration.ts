#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/d65589efcd81ac853e735b98e6fbe659988ae733ea0a45c0bfd3ed4e7bbb0168/contract';
import endContract from '../../snapshots/d65589efcd81ac853e735b98e6fbe659988ae733ea0a45c0bfd3ed4e7bbb0168/contract.json' with { type: 'json' };
import startContract from '../../snapshots/d65589efcd81ac853e735b98e6fbe659988ae733ea0a45c0bfd3ed4e7bbb0168/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariant
// (email-claim-drafted) in ../refs/db.json decides whether it runs on a fresh database.
// Advancing the `db` ref writes `invariants: []`; re-add every earlier invariant and this one.
//
// Personal email (spec 2026-12-01-personal-email-design, "When the writer runs"): the engine
// drafts an automatic row before it claims it.
// - email_claim (latest: 20261130T1023_email_hand_fixes) with one change, step 4b: an automatic
//   row whose rules pass but that has no draft yet (draftedAt NULL) returns ('held',
//   'not_drafted') and writes nothing (status, dueAt and the row's facts untouched), so the
//   engine drafts it and claims it again. not_drafted is never stored. It ships with the engine
//   that drafts: before it, every automatic row would wait. Hand rows are unchanged.
// - email_delay_draft: a draft the engine could not try (a Claude usage limit or a Claude
//   authentication failure) is due again in 5 minutes without counting a try, so a long limit
//   never holds the row draft_failed and never retries every minute.

const emailClaim = String.raw`CREATE OR REPLACE FUNCTION public.email_claim(p_id uuid, p_sending_on boolean)
 RETURNS TABLE(result text, reason text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_post uuid;
  r public.email_sends%ROWTYPE;
  v_code text;
  v_posted timestamptz;
  v_profile uuid;
  v_to text;
  v_title text;
  v_kind text;
  v_seniority text;
  v_stack text[];
BEGIN
  SELECT s."userId", s."postJobId" INTO v_user, v_post FROM public.email_sends s WHERE s.id = p_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'none'::text, NULL::text;
    RETURN;
  END IF;
  -- One send at a time per user: every claim of the user's rows waits on this lock. Then the
  -- post's email lock before the row (email_post_lock_key's lock order).
  INSERT INTO public.email_settings ("userId") VALUES (v_user) ON CONFLICT ("userId") DO NOTHING;
  PERFORM 1 FROM public.email_settings s WHERE s."userId" = v_user FOR UPDATE;
  PERFORM pg_advisory_xact_lock(public.email_post_lock_key(v_user, v_post));
  SELECT * INTO r FROM public.email_sends s WHERE s.id = p_id FOR UPDATE;

  -- 1. Not pending or not due.
  IF r.status <> 'pending' OR r."dueAt" > now() THEN
    RETURN QUERY SELECT 'none'::text, NULL::text;
    RETURN;
  END IF;

  -- 2. Another row of the user is sending.
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = r."userId" AND s.status = 'sending' AND s.id <> r.id) THEN
    RETURN QUERY SELECT 'busy'::text, NULL::text;
    RETURN;
  END IF;

  -- 2b. A hand row the user asked for over 24 hours ago never goes out, kill switch or not.
  IF r.source = 'hand' AND now() > r."createdAt" + interval '24 hours' THEN
    UPDATE public.email_sends s SET status = 'skipped', reason = 'too_old', "updatedAt" = now()
     WHERE s.id = r.id;
    RETURN QUERY SELECT 'skipped'::text, 'too_old'::text;
    RETURN;
  END IF;

  -- 3. The engine's kill switch. A hand row is skipped, not held: no hold for a hand send (a
  -- held one could go out hours later with no toast). The user emails again once it is back on.
  IF NOT COALESCE(p_sending_on, false) AND r.source = 'hand' THEN
    UPDATE public.email_sends s SET status = 'skipped', reason = 'sending_off', "updatedAt" = now()
     WHERE s.id = r.id;
    RETURN QUERY SELECT 'skipped'::text, 'sending_off'::text;
    RETURN;
  END IF;
  IF NOT COALESCE(p_sending_on, false) THEN
    UPDATE public.email_sends s SET "dueAt" = now() + interval '1 minute', "updatedAt" = now()
     WHERE s.id = r.id;
    RETURN QUERY SELECT 'held'::text, 'sending_off'::text;
    RETURN;
  END IF;

  -- 4. The row's rules.
  IF r.source = 'hand' THEN
    -- The rescue the send overrides must still be live: undone, nothing goes out.
    IF NOT public.email_hand_rescued(r."userId", r."jobId") THEN
      UPDATE public.email_sends s SET status = 'skipped', reason = 'not_rescued', "updatedAt" = now()
       WHERE s.id = r.id;
      RETURN QUERY SELECT 'skipped'::text, 'not_rescued'::text;
      RETURN;
    END IF;
    -- The profile the user chose must still be theirs and published (a deleted one leaves the
    -- row with no profile): no resume to attach otherwise.
    IF r."profileId" IS NULL OR NOT EXISTS (
         SELECT 1 FROM public.profiles pr
          WHERE pr.id = r."profileId" AND pr."userId" = r."userId" AND pr.state = 'published') THEN
      UPDATE public.email_sends s SET status = 'skipped', reason = 'bad_profile', "updatedAt" = now()
       WHERE s.id = r.id;
      RETURN QUERY SELECT 'skipped'::text, 'bad_profile'::text;
      RETURN;
    END IF;
    -- A hand send's rules (email_hand_block); a code skips the row. No hold for a hand send, and
    -- email_settle_webhook settles nothing for a skipped hand row, so no webhook either.
    v_code := public.email_hand_block(r."userId", r."jobId", r."toAddress", r."profileId",
                                      r."roleTitle");
    IF v_code IS NOT NULL THEN
      UPDATE public.email_sends s SET status = 'skipped', reason = v_code, "updatedAt" = now()
       WHERE s.id = r.id;
      RETURN QUERY SELECT 'skipped'::text, v_code;
      RETURN;
    END IF;
  ELSE
    v_code := public.post_email_block(r."userId", r."jobId");
    IF v_code IS NOT NULL THEN
      IF public.email_block_is_hold(v_code) THEN
        SELECT j."postedAt" INTO v_posted FROM public.normalized_jobs j WHERE j.id = r."jobId";
        IF v_posted IS NULL OR v_posted <= now() - interval '3 days' THEN
          v_code := 'too_old';
        END IF;
      END IF;
      IF public.email_block_is_hold(v_code) THEN
        UPDATE public.email_sends s SET "dueAt" = now() + interval '1 minute', "updatedAt" = now()
         WHERE s.id = r.id;
        RETURN QUERY SELECT 'held'::text, v_code;
        RETURN;
      END IF;
      UPDATE public.email_sends s SET status = 'skipped', reason = v_code, "updatedAt" = now()
       WHERE s.id = r.id;
      PERFORM public.email_settle_webhook(r.id);
      RETURN QUERY SELECT 'skipped'::text, v_code;
      RETURN;
    END IF;
    -- 4b. Not drafted yet: the engine drafts a row before it claims it, so the writer's Claude
    -- call never runs inside the claim's Gmail bound. Refused as is (no write): the row stays
    -- pending and due, and the engine retries it. not_drafted is a return code only.
    IF r."draftedAt" IS NULL THEN
      RETURN QUERY SELECT 'held'::text, 'not_drafted'::text;
      RETURN;
    END IF;
    -- The rules passed on the current profile, address and facts; the row sends with them.
    v_profile := public.email_profile_for(r."userId", r."jobId");
    v_to := public.post_role_contact_email(r."jobId");
    SELECT f.title, f."roleKind", f.seniority, f."mainStack"
      INTO v_title, v_kind, v_seniority, v_stack
      FROM public.email_role_facts(r."jobId") f;
    UPDATE public.email_sends s
       SET "profileId" = v_profile,
           "matchId" = COALESCE((SELECT m.id FROM public.job_matches m
                                  WHERE m."userId" = r."userId" AND m."jobId" = r."jobId"
                                    AND m."profileId" = v_profile
                                  ORDER BY m."createdAt" LIMIT 1), s."matchId"),
           "toAddress" = v_to, "toNormalized" = public.normalize_email_address(v_to),
           "roleTitle" = v_title, "titleKey" = public.email_title_key(v_title),
           "roleKind" = v_kind, seniority = v_seniority, "mainStack" = COALESCE(v_stack, '{}')
     WHERE s.id = r.id;
  END IF;

  -- 5. The burst guard.
  IF public.email_burst_trips(r."userId") THEN
    UPDATE public.email_settings s SET paused = true, "pausedReason" = 'burst', "updatedAt" = now()
     WHERE s."userId" = r."userId";
    UPDATE public.email_sends s SET "dueAt" = now() + interval '1 minute', "updatedAt" = now()
     WHERE s.id = r.id;
    RETURN QUERY SELECT 'held'::text, 'burst'::text;
    RETURN;
  END IF;

  -- 6. Send.
  UPDATE public.email_sends s
     SET status = 'sending', attempts = s.attempts + 1, "claimedAt" = now(), "updatedAt" = now()
   WHERE s.id = r.id;
  RETURN QUERY SELECT 'sending'::text, NULL::text;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_claim(uuid, boolean) FROM PUBLIC, anon, authenticated;`;

const emailDelayDraft = String.raw`CREATE OR REPLACE FUNCTION public.email_delay_draft(p_id uuid, p_error text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  UPDATE public.email_sends s
     SET "dueAt" = now() + interval '5 minutes', "lastError" = left(p_error, 200),
         "updatedAt" = now()
   WHERE s.id = p_id AND s.status = 'pending' AND s.source = 'auto';
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_delay_draft(uuid, text) FROM PUBLIC, anon, authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'functions.email_claim_drafted',
        invariantId: 'email-claim-drafted',
        label:
          'email_claim refuses an undrafted automatic row; email_delay_draft',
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
            description:
              'replace email_claim: an automatic row with no draft is refused as not_drafted',
            sql: emailClaim,
          },
          {
            description: 'create email_delay_draft',
            sql: emailDelayDraft,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
