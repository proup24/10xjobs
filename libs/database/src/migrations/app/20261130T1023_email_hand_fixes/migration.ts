#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/30ca6a2be4b3bccd12db07d82d0a53dc2935f7f0c3e754175c10ee8a765f12a1/contract';
import endContract from '../../snapshots/30ca6a2be4b3bccd12db07d82d0a53dc2935f7f0c3e754175c10ee8a765f12a1/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/fcd758958d6d0b5f31c52884fa63c013da9604600935a1ddd6bceaa1d3c7418e/contract';
import startContract from '../../snapshots/fcd758958d6d0b5f31c52884fa63c013da9604600935a1ddd6bceaa1d3c7418e/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// Slice 05 part 2, hand send fixes (final review of PR 4):
// - email_sends ("userId", "jobId") index: the posts page reads the open job's newest hand send.
// - email_claim (20261130T0316_email_hand_send) with one change in step 3: a hand row claimed
//   while the engine's kill switch is off is skipped with sending_off instead of held (spec: no
//   hold for a hand send). The 24 hour too_old check (2b) still comes first; the hand rules of
//   step 4 (not_rescued, bad_profile, email_hand_block) are unchanged. The decision, in order:
//   1. none, 2. busy, 2b. hand too_old, 3. hand -> skipped sending_off / auto -> held,
//   4. the row's rules, 5. burst hold, 6. sending.
// - email_hand_options (20261130T0600_email_hand_options_rescuable) also returns each profile's
//   resumeFilename, so the confirmation shows what is attached.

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

const emailHandOptions = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_options(p_job uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL OR NOT (public.email_hand_rescued(v_user, p_job)
                            OR public.post_rescuable(v_user, p_job)) THEN
    RAISE EXCEPTION 'not rescued';
  END IF;
  RETURN jsonb_build_object(
    'addresses', to_jsonb(public.email_post_addresses(p_job)),
    'title', (SELECT f.title FROM public.email_role_facts(p_job) f),
    'profiles', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', pr.id,
                                          'label', COALESCE(rk.label, pr.position),
                                          'hasResume', pr."resumeKey" IS NOT NULL,
                                          'resumeFilename', pr."resumeFilename")
                       ORDER BY array_position(s."profileOrder", pr.id) NULLS LAST,
                                pr."createdAt", pr.id)
        FROM public.profiles pr
        LEFT JOIN public.role_kinds rk ON rk.code = pr.position
        LEFT JOIN public.email_settings s ON s."userId" = pr."userId"
       WHERE pr."userId" = v_user AND pr.state = 'published'), '[]'::jsonb));
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hand_options(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.email_hand_options(uuid) TO authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_userId_jobId_idx_e8678b5c',
        columns: ['userId', 'jobId'],
      }),
      rawSql({
        id: 'functions.email_hand_fixes',
        invariantId: 'email-hand-fixes',
        label:
          'email_claim skips a hand row with sending_off; email_hand_options returns resumeFilename',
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
              'replace email_claim: a hand row with sending off is skipped',
            sql: emailClaim,
          },
          {
            description: 'replace email_hand_options: resumeFilename',
            sql: emailHandOptions,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
