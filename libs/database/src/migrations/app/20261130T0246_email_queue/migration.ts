#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/0a54d92152ce40d9a4b5f39d74cda376c8f28a119e29c73cf5853eec25abdf6d/contract';
import startContract from '../../snapshots/0a54d92152ce40d9a4b5f39d74cda376c8f28a119e29c73cf5853eec25abdf6d/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/2ca1f02a659d009525703ba6c1edfec4e23caa93f7535e76f415ca2f8f095f82/contract';
import endContract from '../../snapshots/2ca1f02a659d009525703ba6c1edfec4e23caa93f7535e76f415ca2f8f095f82/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  rawSql,
  sql,
} from '@prisma/orm-postgres/migration';

// NOTE: the invariant email-queue in ../refs/db.json decides whether the raw op runs on a fresh
// database. Advancing the `db` ref writes `invariants: []`; re-add every earlier invariant and
// this one.
//
// Slice 05 part 2 (spec 2026-11-29-send-email-design, "What happens when a rule blocks", "Every
// way sending stops", "Sending (part 2)", "Part 2 decisions"): the SQL the engine's sender and
// sweep call. A row is enqueued when a role becomes Email pending, claimed under the user's
// email_settings lock (the final re-check), and settled as sent, failed or skipped; settling
// creates the role's held match webhook delivery. Every function is engine-only (SECURITY
// DEFINER, no client grants); match_reviews_webhook keeps its grants.
//
// Counted sends (as post_email_block counts them, rules 10-12): status 'sent', or 'failed' with
// "maybeSent", automatic and hand alike, timed by COALESCE("sentAt", "claimedAt").

// Counted sends of p_user timed in (p_after, p_until]. The burst guard reads it; its predicate
// is post_email_block's daily-cap count.
const emailCountedSends = String.raw`CREATE OR REPLACE FUNCTION public.email_counted_sends(
  p_user uuid, p_after timestamptz, p_until timestamptz)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT count(*)::int
    FROM public.email_sends s
   WHERE s."userId" = p_user
     AND (s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))
     AND COALESCE(s."sentAt", s."claimedAt") > p_after
     AND COALESCE(s."sentAt", s."claimedAt") <= p_until;
$function$;
REVOKE EXECUTE ON FUNCTION public.email_counted_sends(uuid, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;`;

// The burst guard (spec "Every way sending stops"): n is the user's sends in the last 24 hours,
// counted only since resumedAt when that is within them; avg is the sends in
// [now - 8 days, now - 24 hours) over 7. One more send trips it when n + 1 > 3 x avg and > 10.
const emailBurstTrips = String.raw`CREATE OR REPLACE FUNCTION public.email_burst_trips(p_user uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_resumed timestamptz;
  v_n int;
  v_avg numeric;
BEGIN
  SELECT s."resumedAt" INTO v_resumed FROM public.email_settings s WHERE s."userId" = p_user;
  -- GREATEST ignores a null resumedAt.
  v_n := public.email_counted_sends(p_user, GREATEST(now() - interval '24 hours', v_resumed), now());
  v_avg := public.email_counted_sends(p_user, now() - interval '8 days', now() - interval '24 hours')::numeric / 7;
  RETURN v_n + 1 > 3 * v_avg AND v_n + 1 > 10;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_burst_trips(uuid) FROM PUBLIC, anon, authenticated;`;

// The advisory lock key of a user's emails about one post. Lock order (every path that writes
// an email_sends row and may then create a webhook delivery takes them in this order, so none
// waits on another in a cycle):
//   email_settings row (the claim only) -> email:<user>:<post> -> the email_sends row ->
//   webhook:<profile>:<root> (webhook_enqueue_match, email_settle_webhook).
// The matcher's transaction goes email lock -> insert -> webhook lock for each match, over many
// matches; a settling path that updated a row before taking the email lock could wait on the
// batch's webhook lock while the batch's next insert for the same post waits on that row. The
// single-row paths wait for the email lock; the sweeps try it and leave a busy row to the next
// sweep, so they never hold one post's lock while waiting for another's.
const emailPostLockKey = String.raw`CREATE OR REPLACE FUNCTION public.email_post_lock_key(p_user uuid, p_post uuid)
 RETURNS bigint
 LANGUAGE sql
 IMMUTABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT hashtextextended('email:' || p_user || ':' || p_post, 0);
$function$;
REVOKE EXECUTE ON FUNCTION public.email_post_lock_key(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

// A pending automatic row for the match's role when the role is Email pending (post_email_block
// null or a hold): due now, or in a minute when held. The profile is the one the email would use
// (email_profile_for) and the match that profile's; the address is the post's as written; the
// same-role facts are the role's. Serialised per (user, post) until commit, so two roles of one
// post enqueued at once leave one row (the second sees post_emailed). Returns the new row's id,
// or null.
const emailEnqueueMatch = String.raw`CREATE OR REPLACE FUNCTION public.email_enqueue_match(p_match_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
  v_job uuid;
  v_post uuid;
  v_code text;
  v_profile uuid;
  v_match uuid;
  v_to text;
  v_title text;
  v_kind text;
  v_seniority text;
  v_stack text[];
  v_id uuid;
BEGIN
  SELECT m."userId", m."jobId", j."parentJobId" INTO v_user, v_job, v_post
    FROM public.job_matches m
    JOIN public.normalized_jobs j ON j.id = m."jobId"
   WHERE m.id = p_match_id AND j.kind = 'post_role';
  IF NOT FOUND OR v_post IS NULL THEN
    RETURN NULL;
  END IF;
  -- The next statement takes a fresh snapshot, so a waiter sees the row the holder committed.
  PERFORM pg_advisory_xact_lock(public.email_post_lock_key(v_user, v_post));
  v_code := public.post_email_block(v_user, v_job);
  IF v_code IS NOT NULL AND NOT public.email_block_is_hold(v_code) THEN
    RETURN NULL;
  END IF;
  v_profile := public.email_profile_for(v_user, v_job);
  SELECT m.id INTO v_match FROM public.job_matches m
   WHERE m."userId" = v_user AND m."jobId" = v_job AND m."profileId" = v_profile
   ORDER BY m."createdAt" LIMIT 1;
  v_to := public.post_role_contact_email(v_job);
  SELECT f.title, f."roleKind", f.seniority, f."mainStack"
    INTO v_title, v_kind, v_seniority, v_stack
    FROM public.email_role_facts(v_job) f;
  INSERT INTO public.email_sends
    ("userId", "profileId", "jobId", "postJobId", "matchId", source, status, "toAddress",
     "toNormalized", "roleTitle", "titleKey", "roleKind", seniority, "mainStack", "dueAt")
  VALUES (v_user, v_profile, v_job, v_post, COALESCE(v_match, p_match_id), 'auto', 'pending', v_to,
          public.normalize_email_address(v_to), v_title, public.email_title_key(v_title), v_kind,
          v_seniority, COALESCE(v_stack, '{}'),
          -- Truncated to the column's milliseconds, so a row due now is never stored ahead of now.
          CASE WHEN v_code IS NULL THEN date_trunc('milliseconds', now())
               ELSE now() + interval '1 minute' END)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_enqueue_match(uuid) FROM PUBLIC, anon, authenticated;`;

// The deliveries an email settled into, created once each (one already there for this email
// and profile means nothing to do). 'emailed' (post.applied) for a sent row (hand sends too), on
// the row's profile. 'not_emailed' (match.qualified) for a failed automatic row, or an automatic
// row skipped for a reason that leaves the role one to apply to by hand: never for a rescue or a
// decision (the user acted on it), a role no longer qualified or no longer a sure hiring one
// (not_qualified, not_sure: the receiver would act on a wrong job), or one whose match webhook
// already went out or whose own email is settled (webhook_sent, email_settled). One per profile
// whose match webhook was held: every published profile qualified for the role now (the row's
// own included only when it still is), each with its own match. A hand row that fails or is
// cancelled gets none, nor does a row whose profile was deleted (for 'emailed').
// Gates per profile, webhook_enqueue_match's for a post role: the profile is published, the job
// was first seen since it was published and since post_webhooks_since() (and, for not_emailed,
// the match was created since then), the user's webhook is on and the job was first seen since
// it was turned on, and the profile has no match delivery on a job with the same merge root. The
// caller holds the post's email lock; the webhook locks go in profile order. Returns the row's
// own profile's new delivery id (else another new one), or null.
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
    WHEN r.source = 'auto' AND r.status = 'failed' THEN 'not_emailed'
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
      -- reviewChoice, as in email_profile_for), with its match.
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

// The final re-check before a send, in the transaction that marks the row sending. It locks the
// user's email_settings row (created with defaults when missing), so a user's claims run one at
// a time and the rolling counts stay exact. The decision, in this order:
//   1. none     the row is not pending, or not due yet (unchanged)
//   2. busy     another row of the user is sending (unchanged)
//   3. held     the engine's kill switch is off (p_sending_on false)
//   4. the row's rules:
//      hand     held (the hand send's rules, email_hand_block, come with it)
//      auto     post_email_block: a never code -> skipped with it, and its webhook;
//               a hold code on a post 3 days old -> skipped too_old, and its webhook;
//               any other hold code -> held
//   5. held     the burst guard trips: the user's settings are paused with reason 'burst'
//   6. sending  attempts + 1, claimedAt now
// held pushes dueAt to now + 1 minute. A sending automatic row first takes the profile, address
// and same-role facts the rules just checked (a re-extraction or a profile reorder may have
// changed them since enqueue).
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

  -- 3. The engine's kill switch.
  IF NOT COALESCE(p_sending_on, false) THEN
    UPDATE public.email_sends s SET "dueAt" = now() + interval '1 minute', "updatedAt" = now()
     WHERE s.id = r.id;
    RETURN QUERY SELECT 'held'::text, 'sending_off'::text;
    RETURN;
  END IF;

  -- 4. The row's rules.
  IF r.source = 'hand' THEN
    UPDATE public.email_sends s SET "dueAt" = now() + interval '1 minute', "updatedAt" = now()
     WHERE s.id = r.id;
    RETURN QUERY SELECT 'held'::text, NULL::text;
    RETURN;
  END IF;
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

// A send Gmail accepted, in one transaction: the content and ids as sent, an applied decision
// on the role (an earlier decision stays), and the 'emailed' delivery. A row recovered as maybe
// sent in the meantime is recorded as sent too (it did go out). Any other row is left. The
// delivery is bookkeeping in its own block: an error there is a warning, never a rollback of the
// sent record and the decision (the email did go out).
const emailRecordSent = String.raw`CREATE OR REPLACE FUNCTION public.email_record_sent(
  p_id uuid, p_subject text, p_body text, p_filename text, p_message_id text, p_thread_id text,
  p_reasons jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
  v_job uuid;
  v_post uuid;
BEGIN
  SELECT s."userId", s."postJobId" INTO v_user, v_post FROM public.email_sends s WHERE s.id = p_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- The post's email lock before the row (email_post_lock_key's lock order).
  PERFORM pg_advisory_xact_lock(public.email_post_lock_key(v_user, v_post));
  UPDATE public.email_sends s
     SET status = 'sent', subject = p_subject, body = p_body, "attachmentFilename" = p_filename,
         "gmailMessageId" = p_message_id, "gmailThreadId" = p_thread_id, "matchReasons" = p_reasons,
         "sentAt" = now(), "maybeSent" = false, "lastError" = NULL, "updatedAt" = now()
   WHERE s.id = p_id AND (s.status = 'sending' OR (s.status = 'failed' AND s."maybeSent"))
  RETURNING s."userId", s."jobId" INTO v_user, v_job;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  INSERT INTO public.job_decisions ("userId", "jobId", status, source)
  VALUES (v_user, v_job, 'applied', 'email')
  ON CONFLICT ("userId", "jobId") DO NOTHING;
  BEGIN
    PERFORM public.email_settle_webhook(p_id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'email_record_sent: no emailed delivery for email %: % (%)',
      p_id, SQLERRM, SQLSTATE;
  END;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_record_sent(uuid, text, text, text, text, text, jsonb)
  FROM PUBLIC, anon, authenticated;`;

// A send that failed. With p_retry_at the row goes back to pending, due then; without, it is
// failed and settles its webhook. lastError is cut to the column's 200 characters.
const emailRecordFailure = String.raw`CREATE OR REPLACE FUNCTION public.email_record_failure(
  p_id uuid, p_error text, p_retry_at timestamptz DEFAULT NULL)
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
  IF p_retry_at IS NOT NULL THEN
    UPDATE public.email_sends s
       SET status = 'pending', "dueAt" = p_retry_at, "lastError" = left(p_error, 200),
           "updatedAt" = now()
     WHERE s.id = p_id AND s.status = 'sending';
    RETURN;
  END IF;
  UPDATE public.email_sends s
     SET status = 'failed', "lastError" = left(p_error, 200), "updatedAt" = now()
   WHERE s.id = p_id AND s.status = 'sending';
  IF FOUND THEN
    PERFORM public.email_settle_webhook(p_id);
  END IF;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_record_failure(uuid, text, timestamptz)
  FROM PUBLIC, anon, authenticated;`;

// Google refused the key (invalid_grant): the row goes back to pending in a minute and the
// attempt does not count (the No Gmail hold keeps it until the user reconnects).
const emailHoldNoGmail = String.raw`CREATE OR REPLACE FUNCTION public.email_hold_no_gmail(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  UPDATE public.email_sends s
     SET status = 'pending', attempts = GREATEST(s.attempts - 1, 0),
         "dueAt" = now() + interval '1 minute', "updatedAt" = now()
   WHERE s.id = p_id AND s.status = 'sending';
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hold_no_gmail(uuid) FROM PUBLIC, anon, authenticated;`;

// Rows sending for over 5 minutes may have gone out (Gmail has no idempotency key): failed and
// maybe sent, never retried, and their webhook settled. Returns how many.
const emailRecoverStuck = String.raw`CREATE OR REPLACE FUNCTION public.email_recover_stuck()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  c record;
  v_n int := 0;
BEGIN
  -- Per row: try the post's email lock (a busy post waits for the next sweep), then the row.
  FOR c IN
    SELECT s.id, s."userId", s."postJobId" FROM public.email_sends s
     WHERE s.status = 'sending' AND s."claimedAt" < now() - interval '5 minutes'
     ORDER BY s."claimedAt", s.id
  LOOP
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(public.email_post_lock_key(c."userId", c."postJobId"));
    UPDATE public.email_sends s
       SET status = 'failed', "maybeSent" = true, "lastError" = 'may have been sent, check Gmail',
           "updatedAt" = now()
     WHERE s.id = c.id AND s.status = 'sending' AND s."claimedAt" < now() - interval '5 minutes';
    CONTINUE WHEN NOT FOUND;
    PERFORM public.email_settle_webhook(c.id);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_recover_stuck() FROM PUBLIC, anon, authenticated;`;

// Catch-up for switched-on users: qualified (or review) post-role matches on a post under 3 days
// old with no email_sends row for the post, that are Email pending now, oldest match first, at
// most p_limit; each through email_enqueue_match. Returns how many rows it created.
const emailSweepEnqueue = String.raw`CREATE OR REPLACE FUNCTION public.email_sweep_enqueue(p_limit integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_match uuid;
  v_user uuid;
  v_post uuid;
  v_n int := 0;
BEGIN
  FOR v_match, v_user, v_post IN
    SELECT c.id, c."userId", c."parentJobId" FROM (
      SELECT DISTINCT ON (m."userId", m."jobId") m.id, m."createdAt", m."userId", j."parentJobId"
        FROM public.job_matches m
        JOIN public.normalized_jobs j ON j.id = m."jobId" AND j.kind = 'post_role'
        JOIN public.gmail_connections g ON g."userId" = m."userId"
       WHERE g."sendingSince" IS NOT NULL AND j."firstSeenAt" >= g."sendingSince"
         AND j."postedAt" > now() - interval '3 days'
         AND m.outcome IN ('qualified', 'review')
         AND NOT EXISTS (SELECT 1 FROM public.email_sends s
                          WHERE s."userId" = m."userId" AND s."postJobId" = j."parentJobId")
         AND public.post_email_pending(m."userId", j.id)
       ORDER BY m."userId", m."jobId", m."createdAt", m.id) c
     ORDER BY c."createdAt", c.id
     LIMIT p_limit
  LOOP
    -- A post another transaction holds waits for the next sweep (email_post_lock_key).
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(public.email_post_lock_key(v_user, v_post));
    IF public.email_enqueue_match(v_match) IS NOT NULL THEN
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_sweep_enqueue(integer) FROM PUBLIC, anon, authenticated;`;

// Pending automatic rows that can no longer be sent: post_email_block is now a never code
// (skipped with it), or the post is 3 days old (skipped too_old; a held row reaching the age
// rule leaves Email pending). Each settles its webhook. Returns how many.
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
  RETURN v_n;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_sweep_settle() FROM PUBLIC, anon, authenticated;`;

// Due pending rows, at most one per user (the oldest dueAt, then the oldest match, then id), the
// oldest first, at most p_limit.
const emailListDue = String.raw`CREATE OR REPLACE FUNCTION public.email_list_due(p_limit integer)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT x.id FROM (
    SELECT DISTINCT ON (s."userId") s.id, s."dueAt"
      FROM public.email_sends s
      LEFT JOIN public.job_matches m ON m.id = s."matchId"
     WHERE s.status = 'pending' AND s."dueAt" <= now()
     ORDER BY s."userId", s."dueAt", m."createdAt" NULLS LAST, s.id) x
   ORDER BY x."dueAt", x.id
   LIMIT p_limit;
$function$;
REVOKE EXECUTE ON FUNCTION public.email_list_due(integer) FROM PUBLIC, anon, authenticated;`;

// The user's next due pending row, in email_list_due's order, or null.
const emailNextDue = String.raw`CREATE OR REPLACE FUNCTION public.email_next_due(p_user uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT s.id
    FROM public.email_sends s
    LEFT JOIN public.job_matches m ON m.id = s."matchId"
   WHERE s."userId" = p_user AND s.status = 'pending' AND s."dueAt" <= now()
   ORDER BY s."dueAt", m."createdAt" NULLS LAST, s.id
   LIMIT 1;
$function$;
REVOKE EXECUTE ON FUNCTION public.email_next_due(uuid) FROM PUBLIC, anon, authenticated;`;

// An approved review: the email row first (so a role that becomes Email pending holds its
// webhook), then the webhook, each in its own block so a failure never blocks the review.
const matchReviewsWebhook = String.raw`CREATE OR REPLACE FUNCTION public.match_reviews_webhook()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  BEGIN
    PERFORM public.email_enqueue_match(NEW."matchId");
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'match_reviews_webhook: no email row for match %: % (%)',
      NEW."matchId", SQLERRM, SQLSTATE;
  END;
  BEGIN
    PERFORM public.webhook_enqueue_match(NEW."matchId", 'review');
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'match_reviews_webhook: no webhook delivery for match %: % (%)',
      NEW."matchId", SQLERRM, SQLSTATE;
  END;
  RETURN NULL;
END $function$;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'webhook_deliveries',
        constraint: 'webhook_deliveries_trigger_ae640364',
      }),
      this.addColumn({
        schema: 'public',
        table: 'webhook_deliveries',
        column: col('emailSendId', 'uuid', {
          codecRef: { codecId: 'pg/uuid@1' },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'webhook_deliveries',
        constraint: 'webhook_deliveries_trigger_26fa39bb',
        expression: sql`trigger IN ('decision', 'review', 'emailed', 'not_emailed')`,
      }),
      this.createIndex({
        schema: 'public',
        table: 'webhook_deliveries',
        index: 'webhook_deliveries_emailSendId_idx_45158f2d',
        columns: ['emailSendId'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'webhook_deliveries',
        foreignKey: {
          name: 'webhook_deliveries_emailSendId_fkey',
          columns: ['emailSendId'],
          references: {
            schema: 'public',
            table: 'email_sends',
            columns: ['id'],
          },
          onDelete: 'setNull',
        },
      }),
      rawSql({
        id: 'functions.email_queue',
        invariantId: 'email-queue',
        label:
          'email enqueue, claim, outcomes, sweeps and settle webhooks; match_reviews_webhook enqueues the email first',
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
          { description: 'create email_counted_sends', sql: emailCountedSends },
          { description: 'create email_burst_trips', sql: emailBurstTrips },
          { description: 'create email_post_lock_key', sql: emailPostLockKey },
          { description: 'create email_enqueue_match', sql: emailEnqueueMatch },
          {
            description: 'create email_settle_webhook',
            sql: emailSettleWebhook,
          },
          { description: 'create email_claim', sql: emailClaim },
          { description: 'create email_record_sent', sql: emailRecordSent },
          {
            description: 'create email_record_failure',
            sql: emailRecordFailure,
          },
          { description: 'create email_hold_no_gmail', sql: emailHoldNoGmail },
          { description: 'create email_recover_stuck', sql: emailRecoverStuck },
          { description: 'create email_sweep_enqueue', sql: emailSweepEnqueue },
          { description: 'create email_sweep_settle', sql: emailSweepSettle },
          { description: 'create email_list_due', sql: emailListDue },
          { description: 'create email_next_due', sql: emailNextDue },
          {
            description:
              'replace match_reviews_webhook: enqueue the email first',
            sql: matchReviewsWebhook,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
