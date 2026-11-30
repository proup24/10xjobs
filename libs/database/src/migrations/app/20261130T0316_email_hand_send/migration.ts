#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/2ca1f02a659d009525703ba6c1edfec4e23caa93f7535e76f415ca2f8f095f82/contract';
import endContract from '../../snapshots/2ca1f02a659d009525703ba6c1edfec4e23caa93f7535e76f415ca2f8f095f82/contract.json' with { type: 'json' };
import startContract from '../../snapshots/2ca1f02a659d009525703ba6c1edfec4e23caa93f7535e76f415ca2f8f095f82/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariant
// (email-hand-send) in ../refs/db.json decides whether it runs on a fresh database. Advancing
// the `db` ref writes `invariants: []`; re-add every earlier invariant and this one.
//
// Slice 05 part 2 (spec 2026-11-29-send-email-design, "Hand send on a rescued post", "Part 2
// decisions"): a user who rescued a role, or a Junk post, may email an address of its post by
// hand, under their name, with a 30-second undo. The client RPCs (email_hand_options,
// email_hand_send, email_hand_cancel) run as the signed-in user (auth.uid()); the rules
// (email_hand_block) are engine-only, and email_claim runs them again on the hand row.
//
// A hand send skips qualified, a sure verdict, the age rule, first switch-on and one email per
// linked group; it obeys every other stop and limit, and counts toward every limit like an
// automatic email. When a rule blocks, nothing is queued (no hold for hand sends). A Junk rescue
// has no role job: its row (and the applied decision email_record_sent makes) sits on the post
// job, with the title the user typed.

// JavaScript's whitespace (what String.prototype.trim strips), as in post_email_block.
const ws = String.raw`\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff`;

// The address pattern of the post text (task brief); a match that does not normalize is dropped.
const addressPattern = String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`;

// A live rescue by p_user of p_job itself: a role (origin disqualified) or a Junk post. The
// posts page lists a live rescue on its own job (post_list_extras' "rescued", post_rescue_list),
// and leaves the roles a Junk rescue covers out, so a covered role is sent from its post.
const emailHandRescued = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_rescued(p_user uuid, p_job uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.post_rescues r
      JOIN public.normalized_jobs j ON j.id = r."jobId" AND j.kind IN ('post', 'post_role')
     WHERE r."userId" = p_user AND r."jobId" = p_job AND r."undoneAt" IS NULL);
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hand_rescued(uuid, uuid) FROM PUBLIC, anon, authenticated;`;

// The addresses in the text of p_job's post (the job itself for a post, its parent for a role),
// as written, one per normalized address (its first spelling), in first-seen order.
const emailPostAddresses = String.raw`CREATE OR REPLACE FUNCTION public.email_post_addresses(p_job uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT COALESCE(array_agg(x.address ORDER BY x.ord), '{}'::text[])
    FROM (
      SELECT DISTINCT ON (a.normalized) a.address, a.ord
        FROM public.normalized_jobs j
        JOIN public.normalized_jobs p ON p.id = COALESCE(j."parentJobId", j.id)
        CROSS JOIN LATERAL regexp_matches(COALESCE(p."descriptionText", ''), '${addressPattern}', 'g')
          WITH ORDINALITY m(found, ord)
        CROSS JOIN LATERAL (SELECT m.found[1] AS address, m.ord,
                                   public.normalize_email_address(m.found[1]) AS normalized) a
       WHERE j.id = p_job AND j.kind IN ('post', 'post_role') AND a.normalized IS NOT NULL
       ORDER BY a.normalized, a.ord) x;
$function$;
REVOKE EXECUTE ON FUNCTION public.email_post_addresses(uuid) FROM PUBLIC, anon, authenticated;`;

// The spelling in the post text of the address the user picked: the email goes to the address
// as written in the post. The same spelling (trimmed, any case) wins, else the first spelling
// that normalizes the same. Null when the post has none.
const emailPostAddressAsWritten = String.raw`CREATE OR REPLACE FUNCTION public.email_post_address_as_written(p_job uuid, p_address text)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT m.found[1]
    FROM public.normalized_jobs j
    JOIN public.normalized_jobs p ON p.id = COALESCE(j."parentJobId", j.id)
    CROSS JOIN LATERAL regexp_matches(COALESCE(p."descriptionText", ''), '${addressPattern}', 'g')
      WITH ORDINALITY m(found, ord)
   WHERE j.id = p_job AND j.kind IN ('post', 'post_role')
     AND public.normalize_email_address(m.found[1]) = public.normalize_email_address(p_address)
   ORDER BY lower(m.found[1]) = lower(regexp_replace(p_address, '^[${ws}]+|[${ws}]+$', '', 'g')) DESC,
            m.ord
   LIMIT 1;
$function$;
REVOKE EXECUTE ON FUNCTION public.email_post_address_as_written(uuid, text)
  FROM PUBLIC, anon, authenticated;`;

// A hand send's rules, checked in this order; the first that fails is returned, or null when it
// may go out now. The counts and same-role facts are post_email_block's (rules 10-12): sends
// that went out or may have ('sent', or 'failed' with "maybeSent"), automatic and hand alike,
// timed by COALESCE("sentAt", "claimedAt"), in rolling windows. same_role compares p_title's key
// with the role's facts (none for a Junk post). group_decided is a decision on this exact job
// only (a hand send skips the linked group). Whether the job is a live rescue and whether the
// post was emailed are email_hand_send's checks.
const emailHandBlock = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_block(
  p_user uuid, p_job uuid, p_address text, p_profile uuid, p_title text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_to text := public.normalize_email_address(p_address);
  v_post_sources jsonb;
  v_paused boolean;
  v_paused_reason text;
  v_cap int;
  v_connected boolean := false;
  v_conn_status text;
  v_conn_expires timestamptz;
  v_template text;
  v_uses text[];
  v_kind text;
  v_seniority text;
  v_stack text[];
  v_today int;
  v_week int;
BEGIN
  -- The address is one of the post's (compared normalized).
  IF v_to IS NULL OR NOT EXISTS (
       SELECT 1 FROM unnest(public.email_post_addresses(p_job)) a(address)
        WHERE public.normalize_email_address(a.address) = v_to) THEN
    RETURN 'not_in_post';
  END IF;

  -- The stops: the kill switch, the user's pause, the burst guard's pause, Gmail, the resume.
  IF NOT public.email_sending_on() THEN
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
  SELECT true, g.status, g."expiresAt" INTO v_connected, v_conn_status, v_conn_expires
    FROM public.gmail_connections g WHERE g."userId" = p_user;
  IF NOT COALESCE(v_connected, false) OR v_conn_status = 'revoked' OR v_conn_expires <= now() THEN
    RETURN 'no_gmail';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles pr
                  WHERE pr.id = p_profile AND pr."userId" = p_user
                    AND pr."resumeKey" IS NOT NULL) THEN
    RETURN 'no_resume';
  END IF;

  -- The template in use (the profile's override, else the user's, else DEFAULT_TEMPLATE) has a
  -- value for each of {name} and {linkedin} it uses, as in post_email_block.
  SELECT t.subject || E'\n' || t.body INTO v_template
    FROM public.email_templates t
   WHERE t."userId" = p_user AND (t."profileId" = p_profile OR t."profileId" IS NULL)
   ORDER BY t."profileId" IS NULL
   LIMIT 1;
  v_uses := CASE WHEN v_template IS NULL THEN public.email_default_placeholders()
                 ELSE ARRAY(SELECT x FROM unnest(ARRAY['name', 'linkedin']) x
                             WHERE position('{' || x || '}' IN v_template) > 0) END;
  IF 'name' = ANY (v_uses) AND NOT EXISTS (
       SELECT 1 FROM public.users u
        WHERE u.id = p_user
          AND regexp_replace(COALESCE(u.name, ''), '^[${ws}]+|[${ws}]+$', '', 'g') <> '') THEN
    RETURN 'missing_name';
  END IF;
  IF 'linkedin' = ANY (v_uses) AND COALESCE((
       SELECT regexp_replace(c.value, '^[${ws}]+|[${ws}]+$', '', 'g')
         FROM public.contacts c
        WHERE c."userId" = p_user AND c.kind = 'linkedin'
        ORDER BY c."isPrimary" DESC, c."createdAt", c.id
        LIMIT 1), '') = '' THEN
    RETURN 'missing_linkedin';
  END IF;

  -- No blocked author among the post's author keys; not a blocked address (stored normalized).
  SELECT p."postSources" INTO v_post_sources
    FROM public.normalized_jobs j
    JOIN public.normalized_jobs p ON p.id = COALESCE(j."parentJobId", j.id)
   WHERE j.id = p_job;
  IF EXISTS (SELECT 1 FROM public.blocked_authors b
              WHERE b."userId" = p_user
                AND b."authorKey" = ANY (public.post_author_keys(v_post_sources))) THEN
    RETURN 'blocked_author';
  END IF;
  IF EXISTS (SELECT 1 FROM public.blocked_addresses a
              WHERE a."userId" = p_user AND a.address = v_to) THEN
    RETURN 'blocked_address';
  END IF;

  -- No email to this address about the same role in the last 7 days.
  SELECT f."roleKind", f.seniority, f."mainStack"
    INTO v_kind, v_seniority, v_stack
    FROM public.email_role_facts(p_job) f;
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."toNormalized" = v_to
                AND (s.status = 'sent' OR (s.status = 'failed' AND s."maybeSent"))
                AND COALESCE(s."sentAt", s."claimedAt") > now() - interval '7 days'
                AND public.email_same_role(s."titleKey", s."roleKind", s.seniority, s."mainStack",
                                           public.email_title_key(p_title), v_kind, v_seniority,
                                           COALESCE(v_stack, '{}'::text[]))) THEN
    RETURN 'same_role';
  END IF;

  -- At most 1 email to this address in 24 hours and 5 in 7 days; the user's daily cap in 24 hours.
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
  IF public.email_counted_sends(p_user, now() - interval '24 hours', now()) >= COALESCE(v_cap, 50) THEN
    RETURN 'daily_cap';
  END IF;

  -- No decision on this job.
  IF EXISTS (SELECT 1 FROM public.job_decisions d
              WHERE d."userId" = p_user AND d."jobId" = p_job) THEN
    RETURN 'group_decided';
  END IF;

  RETURN NULL;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hand_block(uuid, uuid, text, uuid, text)
  FROM PUBLIC, anon, authenticated;`;

// What the rescue confirmation offers: the post's addresses, Extract's role title (a role only;
// a Junk post's title is typed), and the caller's published profiles in profileOrder (then the
// oldest), each labelled with its position and whether it has a resume. Raises unless p_job is
// the caller's live rescue.
const emailHandOptions = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_options(p_job uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL OR NOT public.email_hand_rescued(v_user, p_job) THEN
    RAISE EXCEPTION 'not rescued';
  END IF;
  RETURN jsonb_build_object(
    'addresses', to_jsonb(public.email_post_addresses(p_job)),
    'title', (SELECT f.title FROM public.email_role_facts(p_job) f),
    'profiles', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', pr.id,
                                          'label', COALESCE(rk.label, pr.position),
                                          'hasResume', pr."resumeKey" IS NOT NULL)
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

// Queues the caller's hand email about their live rescue p_job to p_address (one of its post's),
// with p_profile's resume and the title p_title (trimmed, 1-200 characters), due in 30 seconds
// (the undo window waits on the server). Returns { ok: true, id, dueAt }, or { ok: false,
// reason } and inserts nothing: not_rescued, bad_profile (not the caller's published profile),
// bad_title, post_emailed (the post has a pending, sending, sent or maybe-sent email), an
// email_hand_block code, or burst (the burst guard would trip; the claim pauses). Under the
// post's email lock (email_post_lock_key's lock order: it, then the row), so two sends about
// one post leave one row. The facts the same-role rule reads are the role's (none for a Junk
// post), the match the caller's on p_job (p_profile's first) if any.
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

// Undo: the caller's own pending hand row becomes cancelled; true when it changed. Under the
// post's email lock, like every other writer of the row, so it never races the claim.
const emailHandCancel = String.raw`CREATE OR REPLACE FUNCTION public.email_hand_cancel(p_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_post uuid;
BEGIN
  SELECT s."postJobId" INTO v_post FROM public.email_sends s
   WHERE s.id = p_id AND s."userId" = v_user AND s.source = 'hand';
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(public.email_post_lock_key(v_user, v_post));
  UPDATE public.email_sends s SET status = 'cancelled', "updatedAt" = now()
   WHERE s.id = p_id AND s."userId" = v_user AND s.source = 'hand' AND s.status = 'pending';
  RETURN FOUND;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.email_hand_cancel(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.email_hand_cancel(uuid) TO authenticated;`;

// email_claim (20261130T0246_email_queue) with the hand branch. The decision, in this order:
//   1. none     the row is not pending, or not due yet (unchanged)
//   2. busy     another row of the user is sending (unchanged)
//   2b. hand    created over 24 hours ago -> skipped too_old, even while the kill switch is off
//               (a hand send never goes out more than 24 hours after the user asked)
//   3. held     the engine's kill switch is off (unchanged)
//   4. hand     the rescue was undone -> skipped not_rescued; the chosen profile was deleted or
//               unpublished -> skipped bad_profile; else email_hand_block: a code -> skipped
//               with it (no hold for a hand send)
//      auto     unchanged
//   5. held     the burst guard trips (unchanged)
//   6. sending  (unchanged)
// A skipped hand row settles no webhook (email_settle_webhook creates none for it). The lock
// order (email_settings row -> email:<user>:<post> -> the row) is unchanged.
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

  -- 3. The engine's kill switch.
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

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'functions.email_hand_send',
        invariantId: 'email-hand-send',
        label:
          'hand send on a rescued post: email_hand_options, email_hand_send, email_hand_cancel, email_hand_block; email_claim runs the hand rules',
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
          { description: 'create email_hand_rescued', sql: emailHandRescued },
          {
            description: 'create email_post_addresses',
            sql: emailPostAddresses,
          },
          {
            description: 'create email_post_address_as_written',
            sql: emailPostAddressAsWritten,
          },
          { description: 'create email_hand_block', sql: emailHandBlock },
          { description: 'create email_hand_options', sql: emailHandOptions },
          { description: 'create email_hand_send', sql: emailHandSend },
          { description: 'create email_hand_cancel', sql: emailHandCancel },
          {
            description:
              'replace email_claim: the hand branch runs email_hand_block',
            sql: emailClaim,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
