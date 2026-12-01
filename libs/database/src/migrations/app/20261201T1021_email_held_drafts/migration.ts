#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/3450c46349a89f8334767da67c5e6a579d34f035b78116da4a7064a42c81404b/contract';
import endContract from '../../snapshots/3450c46349a89f8334767da67c5e6a579d34f035b78116da4a7064a42c81404b/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/8b9944c4dd2a8686ddc968afd267b8e53dee91a6ee36130d454fe0c74bff21c1/contract';
import startContract from '../../snapshots/8b9944c4dd2a8686ddc968afd267b8e53dee91a6ee36130d454fe0c74bff21c1/contract.json' with { type: 'json' };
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

// NOTE: the invariant email-held-drafts in ../refs/db.json decides whether the raw op runs on a
// fresh database. Advancing the `db` ref writes `invariants: []`; re-add every earlier invariant
// and this one.
//
// Personal email (spec 2026-12-01-personal-email-design, "Held for answers"): the held status,
// the draft columns and saved questions of email_sends, and the functions that settle them.
// post_email_block, email_settle_webhook, email_sweep_settle and email_hand_send (20261130T0316)
// start from their latest
// definitions (20261201T0843, 20261130T0918, 20261130T0246); email_block_is_hold and
// email_counted_sends are unchanged (a held row settles its post and never counts).

// JavaScript's whitespace, as in 20261129T0253_email_setup.
const ws = String.raw`\t\n\v\f\r    -     　﻿`;

const postEmailBlock = String.raw`CREATE OR REPLACE FUNCTION public.post_email_block(p_user uuid, p_job uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_first_seen timestamptz;
  v_posted timestamptz;
  v_post uuid;
  v_post_sources jsonb;
  v_prompt_hash text;
  v_schema_version int;
  v_model text;
  v_profile uuid;
  v_to text;
  v_sending_on boolean;
  v_gate_prompt_hash text;
  v_gate_schema_version int;
  v_gate_model text;
  v_first_on timestamptz;
  v_conn_status text;
  v_conn_expires timestamptz;
  v_sending_since timestamptz;
  v_paused boolean;
  v_paused_reason text;
  v_cap int;
  v_title text;
  v_kind text;
  v_seniority text;
  v_stack text[];
  v_template text;
  v_uses text[];
  v_today int;
  v_week int;
BEGIN
  -- Rule 1: an active, unarchived post role whose post's current extraction is hiring and sure.
  SELECT j."firstSeenAt", j."postedAt", p.id, p."postSources",
         e."promptHash", e."schemaVersion", e."extractionModel"
    INTO v_first_seen, v_posted, v_post, v_post_sources,
         v_prompt_hash, v_schema_version, v_model
    FROM public.normalized_jobs j
    JOIN public.normalized_jobs p ON p.id = j."parentJobId"
    JOIN public.job_extractions e ON e.id = p."currentExtractionId" AND e."docType" = 'post'
   WHERE j.id = p_job AND j.kind = 'post_role' AND j.status = 'active'
     AND j."processingStatus" IS DISTINCT FROM 'archived'
     AND e.verdict = 'hiring' AND e."verdictConfidence" = 'sure';
  IF NOT FOUND THEN
    RETURN 'not_sure';
  END IF;

  -- Rule 2: qualified for one of the user's published profiles; the first-ranked one is the
  -- profile the email would use (its resume and template, below).
  v_profile := public.email_profile_for(p_user, p_job);
  IF v_profile IS NULL THEN
    RETURN 'not_qualified';
  END IF;

  -- Rule 3: the role states a contact email (one that normalizes: the rules compare it).
  v_to := public.normalize_email_address(public.post_role_contact_email(p_job));
  IF v_to IS NULL THEN
    RETURN 'no_email';
  END IF;

  -- Rule 4: no live rescue of the role, or of its post (a Junk rescue covers its roles).
  IF EXISTS (SELECT 1 FROM public.post_rescues r
              WHERE r."userId" = p_user AND r."jobId" IN (p_job, v_post)
                AND r."undoneAt" IS NULL) THEN
    RETURN 'rescued';
  END IF;

  -- Rule 5: no decision on the role's linked group, and at most one email per group: no other
  -- job of the group (a role of another post whose apply links resolve to the same listing) has
  -- a sent or maybe-sent email. One in flight there holds this role instead (group_pending,
  -- below with the holds, so every never code still wins over it).
  IF public.group_decision_status(p_user, p_job) IS NOT NULL THEN
    RETURN 'group_decided';
  END IF;
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."jobId" <> p_job
                AND s."jobId" IN (SELECT public.job_link_group(p_job))
                AND (s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))) THEN
    RETURN 'group_decided';
  END IF;

  -- Rule 6: no blocked author among the post's author keys.
  IF EXISTS (SELECT 1 FROM public.blocked_authors b
              WHERE b."userId" = p_user
                AND b."authorKey" = ANY (public.post_author_keys(v_post_sources))) THEN
    RETURN 'blocked_author';
  END IF;

  -- Rule 7: not a blocked address (stored normalized).
  IF EXISTS (SELECT 1 FROM public.blocked_addresses a
              WHERE a."userId" = p_user AND a.address = v_to) THEN
    RETURN 'blocked_address';
  END IF;

  -- Rule 8: one email per post: no other role of the post is pending, sending, sent or maybe
  -- sent (post_emailed), or held for the user to apply by hand (post_held: nothing went out).
  -- This role's own row is not a block.
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."postJobId" = v_post AND s."jobId" <> p_job
                AND (s.status IN ('pending', 'sending', 'sent') OR s."maybeSent")) THEN
    RETURN 'post_emailed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."postJobId" = v_post AND s."jobId" <> p_job
                AND s.status = 'held') THEN
    RETURN 'post_held';
  END IF;

  -- This role's own email is settled: held, sent, failed, skipped or cancelled, it can no longer be
  -- emailed automatically. Its own pending or sending row is not a block (the claim re-checks).
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."jobId" = p_job
                AND s.status IN ('sent', 'failed', 'skipped', 'cancelled', 'held')) THEN
    RETURN 'email_settled';
  END IF;

  -- Rule 14: the role's match webhook never went out.
  IF EXISTS (SELECT 1 FROM public.webhook_deliveries d
              WHERE d."userId" = p_user AND d."jobId" = p_job AND d.kind = 'match'
                AND d.trigger IN ('decision', 'review')) THEN
    RETURN 'webhook_sent';
  END IF;

  -- Rule 9, first switch-on: the kill switch was on once, and the role was first seen at or
  -- after the user's sendingSince (null: not switched on; no connection: never connected).
  SELECT r."sendingOn", r."gatePromptHash", r."gateSchemaVersion", r."gateModel", r."firstOnAt"
    INTO v_sending_on, v_gate_prompt_hash, v_gate_schema_version, v_gate_model, v_first_on
    FROM public.email_runtime r WHERE r.id = 1;
  SELECT g.status, g."expiresAt", g."sendingSince"
    INTO v_conn_status, v_conn_expires, v_sending_since
    FROM public.gmail_connections g WHERE g."userId" = p_user;
  IF v_first_on IS NULL OR v_sending_since IS NULL OR v_first_seen < v_sending_since THEN
    RETURN 'not_switched_on';
  END IF;

  -- Rule 9, fresh: posted less than 3 days ago; no postedAt is too old.
  IF v_posted IS NULL OR v_posted <= now() - interval '3 days' THEN
    RETURN 'too_old';
  END IF;

  -- The kill switch pins the extraction key: while sending is on, the post's current extraction
  -- must be the one the eval passed on.
  IF COALESCE(v_sending_on, false)
     AND (v_prompt_hash, v_schema_version, v_model)
         IS DISTINCT FROM (v_gate_prompt_hash, v_gate_schema_version, v_gate_model) THEN
    RETURN 'old_extraction';
  END IF;

  -- Rule 10: no email to this address about the same role in the last 7 days.
  SELECT f.title, f."roleKind", f.seniority, f."mainStack"
    INTO v_title, v_kind, v_seniority, v_stack
    FROM public.email_role_facts(p_job) f;
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."toNormalized" = v_to
                AND (s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))
                AND COALESCE(s."sentAt", s."claimedAt") > now() - interval '7 days'
                AND public.email_same_role(s."titleKey", s."roleKind", s.seniority, s."mainStack",
                                           public.email_title_key(v_title), v_kind, v_seniority,
                                           v_stack)) THEN
    RETURN 'same_role';
  END IF;

  -- Holds from here on. Rule 5, in flight: another job of the linked group has a sending email,
  -- or a pending one ahead of this role's own live row by ("createdAt", id) (any pending one
  -- when this role has none). The first in that order goes; if it is sent, its applied
  -- decision turns the rest into group_decided, otherwise the next one goes. Two pending rows
  -- never hold each other.
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."jobId" <> p_job
                AND s."jobId" IN (SELECT public.job_link_group(p_job))
                AND (s.status = 'sending'
                     OR (s.status = 'pending'
                         AND NOT EXISTS (SELECT 1 FROM public.email_sends o
                                          WHERE o."userId" = p_user AND o."jobId" = p_job
                                            AND o.status IN ('pending', 'sending')
                                            AND (o."createdAt", o.id) < (s."createdAt", s.id))))) THEN
    RETURN 'group_pending';
  END IF;

  -- Rule 13, the stops: the kill switch, the user's pause, the burst guard's pause, Gmail, the
  -- chosen profile's resume.
  IF NOT COALESCE(v_sending_on, false) THEN
    RETURN 'sending_off';
  END IF;
  SELECT s.paused, s."pausedReason", s."dailyCap"
    INTO v_paused, v_paused_reason, v_cap
    FROM public.email_settings s WHERE s."userId" = p_user;
  IF COALESCE(v_paused, false) AND v_paused_reason IS DISTINCT FROM 'burst' THEN
    RETURN 'paused';
  END IF;
  IF COALESCE(v_paused, false) THEN
    RETURN 'burst';
  END IF;
  IF v_conn_status = 'revoked' OR v_conn_expires <= now() THEN
    RETURN 'no_gmail';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles pr
                  WHERE pr.id = v_profile AND pr."resumeKey" IS NOT NULL) THEN
    RETURN 'no_resume';
  END IF;

  -- The English template in use (the profile's override, else the user's, else DEFAULT_TEMPLATE):
  -- the template that language-aware sending (Task 7) falls back to. {name} and {linkedin} need a
  -- value only when they sit outside an optional [[ ]] part (requiredPlaceholders). Full
  -- validation is the engine's.
  SELECT t.subject || E'\n' || t.body INTO v_template
    FROM public.email_templates t
   WHERE t."userId" = p_user AND t.language = 'en'
     AND (t."profileId" = v_profile OR t."profileId" IS NULL)
   ORDER BY t."profileId" IS NULL
   LIMIT 1;
  v_uses := ARRAY(SELECT x FROM unnest(public.email_template_placeholders(
                     COALESCE(v_template, public.email_default_template_text()), true)) x
                   WHERE x IN ('name', 'linkedin'));
  IF 'name' = ANY (v_uses) AND NOT EXISTS (
       SELECT 1 FROM public.users u
        WHERE u.id = p_user
          AND regexp_replace(COALESCE(u.name, ''), '^[${ws}]+|[${ws}]+$', '', 'g') <> '') THEN
    RETURN 'missing_name';
  END IF;
  -- {linkedin}: the primary LinkedIn contact, else the oldest.
  IF 'linkedin' = ANY (v_uses) AND COALESCE((
       SELECT regexp_replace(c.value, '^[${ws}]+|[${ws}]+$', '', 'g')
         FROM public.contacts c
        WHERE c."userId" = p_user AND c.kind = 'linkedin'
        ORDER BY c."isPrimary" DESC, c."createdAt", c.id
        LIMIT 1), '') = '' THEN
    RETURN 'missing_linkedin';
  END IF;

  -- Rule 11: at most 1 email to this address in 24 hours and 5 in 7 days.
  SELECT count(*) FILTER (WHERE COALESCE(s."sentAt", s."claimedAt") > now() - interval '24 hours'),
         count(*)
    INTO v_today, v_week
    FROM public.email_sends s
   WHERE s."userId" = p_user AND s."toNormalized" = v_to
     AND (s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))
     AND COALESCE(s."sentAt", s."claimedAt") > now() - interval '7 days';
  IF v_today >= 1 THEN
    RETURN 'address_today';
  END IF;
  IF v_week >= 5 THEN
    RETURN 'address_week';
  END IF;

  -- Rule 12: at most the user's daily cap (default 50) in 24 hours, across their profiles.
  IF (SELECT count(*) FROM public.email_sends s
       WHERE s."userId" = p_user
         AND (s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))
         AND COALESCE(s."sentAt", s."claimedAt") > now() - interval '24 hours')
     >= COALESCE(v_cap, 50) THEN
    RETURN 'daily_cap';
  END IF;

  RETURN NULL;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.post_email_block(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

const emailSettleWebhook = String.raw`CREATE OR REPLACE FUNCTION public.email_settle_webhook(p_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  r public.email_sends%ROWTYPE;
  t record;
  v_trigger text;
  v_root uuid;
  v_next uuid;
  v_id uuid;
  v_first uuid;
BEGIN
  SELECT * INTO r FROM public.email_sends s WHERE s.id = p_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_trigger := CASE
    WHEN r.status = 'sent' THEN 'emailed'
    WHEN r.source = 'auto' AND r.status IN ('failed', 'held') THEN 'not_emailed'
    WHEN r.source = 'auto' AND r.status = 'skipped'
         AND COALESCE(r.reason, '') NOT IN ('rescued', 'group_decided', 'not_qualified', 'not_sure',
                                            'webhook_sent', 'email_settled') THEN 'not_emailed'
  END;
  IF v_trigger IS NULL THEN
    RETURN NULL;
  END IF;
  -- The root of the job's merge chain, at most 10 steps.
  v_root := r."jobId";
  FOR i IN 1..10 LOOP
    SELECT j."mergedIntoId" INTO v_next FROM public.normalized_jobs j WHERE j.id = v_root;
    EXIT WHEN v_next IS NULL;
    v_root := v_next;
  END LOOP;
  FOR t IN
    SELECT x.profile, x.match FROM (
      -- emailed: the row's profile, while it exists and is published.
      SELECT pr.id AS profile, r."matchId" AS match
        FROM public.profiles pr
        JOIN public.normalized_jobs j ON j.id = r."jobId"
       WHERE v_trigger = 'emailed' AND pr.id = r."profileId" AND pr.state = 'published'
         AND j."firstSeenAt" >= pr."publishedAt"
         AND j."firstSeenAt" >= public.post_webhooks_since()
      UNION ALL
      -- not_emailed: every published profile qualified for the role now (match_details'
      -- reviewChoice, as in email_profile_for) that the switch gate lets act, with its match.
      SELECT q.profile, q.match FROM (
      SELECT DISTINCT ON (m."profileId") m."profileId" AS profile, m.id AS match
        FROM public.job_matches m
        JOIN public.profiles pr ON pr.id = m."profileId" AND pr.state = 'published'
        JOIN public.normalized_jobs j ON j.id = m."jobId"
        LEFT JOIN LATERAL (
          SELECT rv.choice
            FROM (SELECT rv.choice, rv.rule, rv.field, rv."createdAt", rv."profileVersion"
                    FROM public.match_reviews rv
                   WHERE rv."matchId" = m.id AND rv."userId" = m."userId"
                   ORDER BY rv."createdAt" DESC, rv.id DESC
                   LIMIT 1) rv
           WHERE m.outcome = 'review' AND rv.rule = m."reviewRule" AND rv.field = m."reviewField"
             AND rv."createdAt" >= m."decidedAt"
             AND rv."profileVersion" = m."profileVersion") d ON true
       WHERE v_trigger = 'not_emailed'
         AND m."userId" = r."userId" AND m."jobId" = r."jobId"
         AND COALESCE(d.choice, m.outcome) = 'qualified'
         -- The switch gate, as in email_profile_for.
         AND public.profile_job_may_act(m."profileId", m."jobId")
         AND j."firstSeenAt" >= pr."publishedAt"
         AND m."createdAt" >= public.post_webhooks_since()
         AND j."firstSeenAt" >= public.post_webhooks_since()
       ORDER BY m."profileId", m."createdAt", m.id) q) x
     ORDER BY x.profile
  LOOP
    -- webhook_enqueue_match's lock, so the two never both create a delivery for one
    -- (profile, root).
    PERFORM pg_advisory_xact_lock(hashtextextended('webhook:' || t.profile || ':' || v_root, 0));
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.webhook_deliveries d
                           WHERE d."emailSendId" = p_id AND d."profileId" = t.profile);
    v_id := NULL;
    INSERT INTO public.webhook_deliveries
      ("userId", "webhookId", kind, "profileId", "jobId", "matchId", trigger, "emailSendId",
       status, attempts, "nextAttemptAt")
    SELECT r."userId", w.id, 'match', t.profile, r."jobId", t.match, v_trigger, r.id,
           'pending', 0, now()
      FROM public.webhooks w
      JOIN public.normalized_jobs j ON j.id = r."jobId"
     WHERE w."userId" = r."userId" AND w.enabled
       AND j."firstSeenAt" >= w."enabledSince"
       AND NOT EXISTS (
         WITH RECURSIVE chain (job, next, depth) AS (
           SELECT dj.id, dj."mergedIntoId", 0
             FROM public.webhook_deliveries d JOIN public.normalized_jobs dj ON dj.id = d."jobId"
            WHERE d.kind = 'match' AND d."profileId" = t.profile
           UNION ALL
           SELECT n.id, n."mergedIntoId", c.depth + 1
             FROM chain c JOIN public.normalized_jobs n ON n.id = c.next
            WHERE c.depth < 10)
         SELECT 1 FROM chain WHERE chain.next IS NULL AND chain.job = v_root)
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NOT NULL AND (v_first IS NULL OR t.profile = r."profileId") THEN
      v_first := v_id;
    END IF;
  END LOOP;
  RETURN v_first;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_settle_webhook(uuid) FROM PUBLIC, anon, authenticated;`;

const emailSweepSettle = String.raw`CREATE OR REPLACE FUNCTION public.email_sweep_settle()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  r record;
  v_code text;
  v_n int := 0;
BEGIN
  -- Per row: try the post's email lock (a busy post waits for the next sweep), then the row.
  FOR r IN
    SELECT s.id, s."userId", s."jobId", s."postJobId", j."postedAt"
      FROM public.email_sends s
      JOIN public.normalized_jobs j ON j.id = s."jobId"
     WHERE s.status = 'pending' AND s.source = 'auto'
     ORDER BY s."dueAt", s.id
  LOOP
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(public.email_post_lock_key(r."userId", r."postJobId"));
    PERFORM 1 FROM public.email_sends s WHERE s.id = r.id AND s.status = 'pending' FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    v_code := public.post_email_block(r."userId", r."jobId");
    IF v_code IS NULL OR public.email_block_is_hold(v_code) THEN
      IF r."postedAt" IS NULL OR r."postedAt" <= now() - interval '3 days' THEN
        v_code := 'too_old';
      ELSE
        CONTINUE;
      END IF;
    END IF;
    UPDATE public.email_sends s SET status = 'skipped', reason = v_code, "updatedAt" = now()
     WHERE s.id = r.id;
    PERFORM public.email_settle_webhook(r.id);
    v_n := v_n + 1;
  END LOOP;
  -- A held row waits for the user's answers, or for the user's decision: a group decision
  -- ends it (cancelled, no webhook: its not_emailed delivery was made when it was held).
  UPDATE public.email_sends s SET status = 'cancelled', "updatedAt" = now()
   WHERE s.status = 'held' AND s.source = 'auto'
     AND public.group_decision_status(s."userId", s."jobId") IS NOT NULL;
  RETURN v_n;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_sweep_settle() FROM PUBLIC, anon, authenticated;`;

const emailHandSend = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_send(
  p_job uuid, p_address text, p_title text, p_profile uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_title text := regexp_replace(COALESCE(p_title, ''), '^[${ws}]+|[${ws}]+$', '', 'g');
  v_post uuid;
  v_code text;
  v_to text;
  v_kind text;
  v_seniority text;
  v_stack text[];
  v_match uuid;
  v_id uuid;
  v_due timestamptz;
BEGIN
  IF v_user IS NULL OR NOT public.email_hand_rescued(v_user, p_job) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_rescued');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles pr
                  WHERE pr.id = p_profile AND pr."userId" = v_user AND pr.state = 'published') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_profile');
  END IF;
  IF char_length(v_title) NOT BETWEEN 1 AND 200 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_title');
  END IF;
  SELECT COALESCE(j."parentJobId", j.id) INTO v_post FROM public.normalized_jobs j WHERE j.id = p_job;

  -- The next statement takes a fresh snapshot, so a waiter sees the row the holder committed.
  PERFORM pg_advisory_xact_lock(public.email_post_lock_key(v_user, v_post));
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = v_user AND s."postJobId" = v_post
                AND (s.status IN ('pending', 'sending', 'sent') OR s."maybeSent")) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'post_emailed');
  END IF;
  -- A held row of the post is live in email_sends_live_post but nothing went out.
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = v_user AND s."postJobId" = v_post AND s.status = 'held') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'post_held');
  END IF;
  v_code := public.email_hand_block(v_user, p_job, p_address, p_profile, v_title);
  IF v_code IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', v_code);
  END IF;
  IF public.email_burst_trips(v_user) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'burst');
  END IF;


  v_to := public.email_post_address_as_written(p_job, p_address);
  SELECT f."roleKind", f.seniority, f."mainStack"
    INTO v_kind, v_seniority, v_stack
    FROM public.email_role_facts(p_job) f;
  SELECT m.id INTO v_match FROM public.job_matches m
   WHERE m."userId" = v_user AND m."jobId" = p_job
   ORDER BY m."profileId" = p_profile DESC, m."createdAt", m.id
   LIMIT 1;
  INSERT INTO public.email_sends
    ("userId", "profileId", "jobId", "postJobId", "matchId", source, status, "toAddress",
     "toNormalized", "roleTitle", "titleKey", "roleKind", seniority, "mainStack", "dueAt")
  VALUES (v_user, p_profile, p_job, v_post, v_match, 'hand', 'pending', v_to,
          public.normalize_email_address(v_to), v_title, public.email_title_key(v_title), v_kind,
          v_seniority, COALESCE(v_stack, '{}'), now() + interval '30 seconds')
  ON CONFLICT DO NOTHING
  RETURNING id, "dueAt" INTO v_id, v_due;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'post_emailed');
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', v_id, 'dueAt', v_due);
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hand_send(uuid, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.email_hand_send(uuid, text, text, uuid) TO authenticated;`;

// The hold reasons (spec "Held for answers, and held by a failed check").
// email_record_draft saves the draft and its questions; with p_hold it also holds the row in the
// same call and lock (same effects as email_record_held), so a crash cannot leave a drafted
// pending row with a required question for the claim to send.
const emailRecordDraft = String.raw`CREATE OR REPLACE FUNCTION public.email_record_draft(
  p_id uuid, p_language text, p_slots jsonb, p_questions jsonb, p_hold text DEFAULT NULL)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
  v_post uuid;
BEGIN
  IF p_hold IS NOT NULL AND p_hold NOT IN ('needs_answers', 'draft_failed', 'translation_failed',
                                           'check_failed', 'wrong_language') THEN
    RAISE EXCEPTION 'email_record_draft: unknown hold reason %', p_hold;
  END IF;
  SELECT s."userId", s."postJobId" INTO v_user, v_post FROM public.email_sends s WHERE s.id = p_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- The post's email lock before the row (email_post_lock_key's lock order).
  PERFORM pg_advisory_xact_lock(public.email_post_lock_key(v_user, v_post));
  UPDATE public.email_sends s
     SET "draftedAt" = now(), "draftLanguage" = p_language, "draftSlots" = p_slots,
         "updatedAt" = now()
   WHERE s.id = p_id AND s.status = 'pending' AND s.source = 'auto';
  IF NOT FOUND THEN
    RETURN;
  END IF;
  DELETE FROM public.email_questions q WHERE q."emailSendId" = p_id;
  INSERT INTO public.email_questions ("userId", "emailSendId", "postJobId", quote, required, why)
  SELECT v_user, p_id, v_post, e.quote, e.required, e.why
    FROM jsonb_to_recordset(COALESCE(p_questions, '[]'::jsonb))
           AS e(quote text, required text, why text);
  IF p_hold IS NOT NULL THEN
    UPDATE public.email_sends s
       SET status = 'held', reason = p_hold, "claimedAt" = NULL, "updatedAt" = now()
     WHERE s.id = p_id;
    PERFORM public.email_settle_webhook(p_id);
  END IF;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_record_draft(uuid, text, jsonb, jsonb, text)
  FROM PUBLIC, anon, authenticated;`;

// A draft that failed: one more try, due in 5 minutes. Returns the tries so far, or 0 when the
// row is not a pending automatic one (nothing is counted or deferred).
const emailDeferDraft = String.raw`CREATE OR REPLACE FUNCTION public.email_defer_draft(p_id uuid, p_error text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_n int;
BEGIN
  UPDATE public.email_sends s
     SET "draftAttempts" = s."draftAttempts" + 1, "dueAt" = now() + interval '5 minutes',
         "lastError" = left(p_error, 200), "updatedAt" = now()
   WHERE s.id = p_id AND s.status = 'pending' AND s.source = 'auto'
  RETURNING s."draftAttempts" INTO v_n;
  RETURN COALESCE(v_n, 0);
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_defer_draft(uuid, text) FROM PUBLIC, anon, authenticated;`;

// The draft cannot go out: the row is held (a pending or sending automatic one), off the claim
// queue, and its not_emailed delivery is made as for a skipped row. The email_sends row's other
// columns stay.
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
                      'wrong_language') THEN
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

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'email_sends',
        constraint: 'email_sends_status_787b3224',
      }),
      this.dropIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_live_post_3afd7f67',
      }),
      this.createTable({
        schema: 'public',
        table: 'email_questions',
        columns: [
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: {
              codecId: 'pg/timestamptz-date@1',
              typeParams: { precision: 3 },
            },
          }),
          col('emailSendId', 'uuid', {
            notNull: true,
            codecRef: { codecId: 'pg/uuid@1' },
          }),
          col('id', 'uuid', {
            notNull: true,
            default: fn(sql`gen_random_uuid()`),
            codecRef: { codecId: 'pg/uuid@1' },
          }),
          col('postJobId', 'uuid', {
            notNull: true,
            codecRef: { codecId: 'pg/uuid@1' },
          }),
          col('quote', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('required', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('userId', 'uuid', {
            notNull: true,
            codecRef: { codecId: 'pg/uuid@1' },
          }),
          col('why', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression(
            'email_questions_required_a4ce957e',
            sql`required IN ('yes','no','unsure')`,
          ),
        ],
      }),
      this.addColumn({
        schema: 'public',
        table: 'email_sends',
        column: col('draftAttempts', 'int4', {
          notNull: true,
          default: lit(0),
          codecRef: { codecId: 'pg/int4@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'email_sends',
        column: col('draftLanguage', 'text', {
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'email_sends',
        column: col('draftSlots', 'jsonb', {
          codecRef: { codecId: 'pg/jsonb@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'email_sends',
        column: col('draftedAt', 'timestamptz(3)', {
          codecRef: {
            codecId: 'pg/timestamptz-date@1',
            typeParams: { precision: 3 },
          },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'email_sends',
        constraint: 'email_sends_status_7a0b80de',
        expression: sql`status IN ('pending','sending','sent','failed','cancelled','skipped','held')`,
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_questions',
        index: 'email_questions_emailSendId_idx_45158f2d',
        columns: ['emailSendId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_questions',
        index: 'email_questions_postJobId_idx_2815f3b8',
        columns: ['postJobId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_questions',
        index: 'email_questions_userId_idx_a489d58a',
        columns: ['userId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_questions',
        index: 'email_questions_userId_postJobId_idx_de834111',
        columns: ['userId', 'postJobId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_sends',
        index: 'email_sends_live_post_260598cb',
        columns: ['userId', 'postJobId'],
        extras: {
          where: sql`status IN ('pending','sending','sent','held')`,
          unique: true,
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_questions',
        foreignKey: {
          name: 'email_questions_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'users', columns: ['id'] },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_questions',
        foreignKey: {
          name: 'email_questions_emailSendId_fkey',
          columns: ['emailSendId'],
          references: {
            schema: 'public',
            table: 'email_sends',
            columns: ['id'],
          },
          onDelete: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'email_questions',
        foreignKey: {
          name: 'email_questions_postJobId_fkey',
          columns: ['postJobId'],
          references: {
            schema: 'public',
            table: 'normalized_jobs',
            columns: ['id'],
          },
          onDelete: 'cascade',
        },
      }),
      this.enableRowLevelSecurity({
        schema: 'public',
        table: 'email_questions',
      }),
      this.createRlsPolicy({
        schema: 'public',
        table: 'email_questions',
        policy: {
          naming: {
            kind: 'wire',
            prefix: 'email_questions_owner_read',
            hash: 'ab58a1a7',
          },
          tableName: 'email_questions',
          namespaceId: 'public',
          operation: 'select',
          roles: ['authenticated'],
          using: sql`"userId" = auth.uid()`,
          permissive: true,
        },
      }),
      rawSql({
        id: 'functions.email_held_drafts',
        invariantId: 'email-held-drafts',
        label:
          'held emails settle the post; email_record_draft, email_defer_draft and email_record_held',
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
            description: 'replace post_email_block: held',
            sql: postEmailBlock,
          },
          {
            description:
              'replace email_settle_webhook: a held row is not_emailed',
            sql: emailSettleWebhook,
          },
          {
            description:
              'replace email_sweep_settle: cancel held rows of a decided group',
            sql: emailSweepSettle,
          },
          {
            description:
              'replace email_hand_send: a held row is a live post row',
            sql: emailHandSend,
          },
          { description: 'create email_record_draft', sql: emailRecordDraft },
          { description: 'create email_defer_draft', sql: emailDeferDraft },
          { description: 'create email_record_held', sql: emailRecordHeld },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
