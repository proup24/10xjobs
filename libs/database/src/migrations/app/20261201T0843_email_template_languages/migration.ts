#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/326b2d370ae92092484a28ebb92a50427d1d8064230838c487079fb356ab185b/contract';
import startContract from '../../snapshots/326b2d370ae92092484a28ebb92a50427d1d8064230838c487079fb356ab185b/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/8b9944c4dd2a8686ddc968afd267b8e53dee91a6ee36130d454fe0c74bff21c1/contract';
import endContract from '../../snapshots/8b9944c4dd2a8686ddc968afd267b8e53dee91a6ee36130d454fe0c74bff21c1/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  lit,
  rawSql,
  sql,
} from '@prisma/orm-postgres/migration';

// NOTE: the invariant email-template-languages in ../refs/db.json decides whether the raw op runs
// on a fresh database. Advancing the `db` ref writes `invariants: []`; re-add every earlier
// invariant and this one.
//
// Personal email (spec 2026-12-01-personal-email-design, "Template"): templates per language,
// the other-languages setting, and the SQL mirror of the new template grammar ({company},
// {fit}, optional [[ ]] parts). apps/db-tests runs the lib's TEMPLATE_CASES against
// email_template_valid and compares email_default_placeholders with usedPlaceholders.

// JavaScript's whitespace, as in 20261129T0253_email_setup.
const ws = String.raw`\t\n\v\f\r    -     　﻿`;

// checkField of validateTemplate (libs/email/src/template.ts), one field: not blank, at most
// p_max characters, one line when asked, [[ ]] balanced, not nested and each part on one line,
// each part holding a placeholder, {fit} only inside a part, and no brace left once every
// exact placeholder is removed. The scan takes [[ and ]] left to right, as matchAll does.
const emailTemplateFieldValid = String.raw`CREATE OR REPLACE FUNCTION public.email_template_field_valid(p_text text, p_max int, p_one_line boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_rest text := p_text;
  v_open boolean := false;
  v_m text[];
  v_part text[];
BEGIN
  IF p_text IS NULL THEN
    RETURN false;
  END IF;
  IF p_text !~ '[^${ws}]' OR char_length(p_text) > p_max THEN
    RETURN false;
  END IF;
  IF p_one_line AND (strpos(p_text, chr(10)) > 0 OR strpos(p_text, chr(13)) > 0) THEN
    RETURN false;
  END IF;
  LOOP
    v_m := regexp_match(v_rest, '^(.*?)(\[\[|\]\])');
    EXIT WHEN v_m IS NULL;
    IF v_m[2] = ']]' AND v_open AND v_m[1] ~ '[\r\n]' THEN
      RETURN false;
    END IF;
    IF (v_m[2] = '[[' AND v_open) OR (v_m[2] = ']]' AND NOT v_open) THEN
      RETURN false;
    END IF;
    v_open := v_m[2] = '[[';
    v_rest := substr(v_rest, char_length(v_m[1]) + 3);
  END LOOP;
  IF v_open THEN
    RETURN false;
  END IF;
  FOR v_part IN SELECT regexp_matches(p_text, '\[\[([^\[\]]*)\]\]', 'g') LOOP
    IF v_part[1] !~ '\{(role|name|linkedin|company|fit)\}' THEN
      RETURN false;
    END IF;
  END LOOP;
  -- Nothing but whole parts may hold [[ or ]], and no part sits against a third bracket.
  IF regexp_replace(p_text, '\[\[[^\[\]]*\]\]', '', 'g') ~ '\[\[|\]\]'
     OR p_text ~ '\[\[\[|\]\]\]' THEN
    RETURN false;
  END IF;
  IF regexp_replace(p_text, '\[\[[^\[\]]*\]\]', '', 'g') ~ '\{fit\}' THEN
    RETURN false;
  END IF;
  IF regexp_replace(p_text, '\{(role|name|linkedin|company|fit)\}', '', 'g') ~ '[{}]' THEN
    RETURN false;
  END IF;
  RETURN true;
END
$function$;`;

const emailTemplateValid = String.raw`CREATE OR REPLACE FUNCTION public.email_template_valid(subject text, body text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT COALESCE(public.email_template_field_valid(subject, 200, true)
                  AND public.email_template_field_valid(body, 5000, false), false);
$function$;`;

// The placeholders of a template text in first-use order: all of them, or (p_outside_only) only
// those outside [[ ]] parts, which are the ones a blank value holds the email for
// (requiredPlaceholders). Written once; post_email_block and email_default_placeholders use it.
const emailTemplatePlaceholders = String.raw`CREATE OR REPLACE FUNCTION public.email_template_placeholders(p_text text, p_outside_only boolean)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT COALESCE(array_agg(f.name ORDER BY f.first), ARRAY[]::text[])
    FROM (SELECT r.m[1] AS name, min(r.ord) AS first
            FROM regexp_matches(
                   CASE WHEN p_outside_only
                        THEN regexp_replace(p_text, '\[\[[^\[\]]*\]\]', '', 'g') ELSE p_text END,
                   '\{(role|name|linkedin|company|fit)\}', 'g') WITH ORDINALITY r(m, ord)
           GROUP BY r.m[1]) f;
$function$;
REVOKE EXECUTE ON FUNCTION public.email_template_placeholders(text, boolean) FROM PUBLIC, anon, authenticated;`;

// DEFAULT_TEMPLATE (libs/email/src/template.ts) as subject, newline, body. apps/db-tests compares
// it with the lib's default, so a change to the default template fails CI until this follows.
const emailDefaultTemplateText = String.raw`CREATE OR REPLACE FUNCTION public.email_default_template_text()
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT $t$Application to {role}[[ at {company}]]
Hi there,

Reaching out regarding the {role} position[[ at {company}]] you posted on LinkedIn.

[[{fit}]] [[Based on your needs, I believe I can bring real value to {company}.]]

I have attached my resume to this email, find me on LinkedIn and feel free to connect: {linkedin}

I'd love to chat with you and your team about the role!

Best,
{name}$t$;
$function$;
REVOKE EXECUTE ON FUNCTION public.email_default_template_text() FROM PUBLIC, anon, authenticated;`;

const emailDefaultPlaceholders = String.raw`CREATE OR REPLACE FUNCTION public.email_default_placeholders()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT public.email_template_placeholders(public.email_default_template_text(), false);
$function$;
REVOKE EXECUTE ON FUNCTION public.email_default_placeholders() FROM PUBLIC, anon, authenticated;`;

// Slice 05 part 2's post_email_block, one change: the "template in use" step reads only the
// English template, and only the placeholders outside optional parts count.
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
  -- sent. This role's own row is not a block.
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."postJobId" = v_post AND s."jobId" <> p_job
                AND (s.status IN ('pending', 'sending', 'sent') OR s."maybeSent")) THEN
    RETURN 'post_emailed';
  END IF;

  -- This role's own email is settled: sent, failed, skipped or cancelled, it can no longer be
  -- emailed automatically. Its own pending or sending row is not a block (the claim re-checks).
  IF EXISTS (SELECT 1 FROM public.email_sends s
              WHERE s."userId" = p_user AND s."jobId" = p_job
                AND s.status IN ('sent', 'failed', 'skipped', 'cancelled')) THEN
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

  -- The English template in use (the profile's override, else the user's, else DEFAULT_TEMPLATE);
  -- {name} and {linkedin} need a value only outside an optional [[ ]] part, as in post_email_block.
  SELECT t.subject || E'\n' || t.body INTO v_template
    FROM public.email_templates t
   WHERE t."userId" = p_user AND t.language = 'en'
     AND (t."profileId" = p_profile OR t."profileId" IS NULL)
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

// email_hand_options (20261130T1023_email_hand_fixes) also returns the role job's company, so the
// hand-send preview fills {company} as the engine does.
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
    'company', (SELECT j."companyName" FROM public.normalized_jobs j WHERE j.id = p_job),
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

// otherLanguages joins the columns owners may write (20261130T0146_email_sending_setup).
const emailOtherLanguagesGrant = String.raw`GRANT INSERT ("otherLanguages"), UPDATE ("otherLanguages") ON public.email_settings TO authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropConstraint({
        schema: 'public',
        table: 'email_templates',
        constraint: 'email_templates_userId_profileId_key',
      }),
      this.dropIndex({
        schema: 'public',
        table: 'email_templates',
        index: 'email_templates_user_wide_e33d8c88',
      }),
      this.addColumn({
        schema: 'public',
        table: 'email_settings',
        column: col('otherLanguages', 'text', {
          notNull: true,
          default: lit('translate'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'email_templates',
        column: col('language', 'text', {
          notNull: true,
          default: lit('en'),
          codecRef: { codecId: 'pg/text@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'email_templates',
        column: col('translated', 'bool', {
          notNull: true,
          default: lit(false),
          codecRef: { codecId: 'pg/bool@1' },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'email_settings',
        constraint: 'email_settings_other_languages_f278150a',
        expression: sql`"otherLanguages" IN ('translate','as_is')`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'email_templates',
        constraint: 'email_templates_language_e9feb7cd',
        expression: sql`language ~ '^[a-z]{2}$'`,
      }),
      this.addUnique({
        schema: 'public',
        table: 'email_templates',
        constraint: 'email_templates_userId_profileId_language_key',
        columns: ['userId', 'profileId', 'language'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'email_templates',
        index: 'email_templates_user_wide_7fd0dd5c',
        columns: ['userId', 'language'],
        extras: { where: sql`"profileId" IS NULL`, unique: true },
      }),
      rawSql({
        id: 'functions.email_template_languages',
        invariantId: 'email-template-languages',
        label:
          'email_template_valid mirrors the [[ ]] grammar; post_email_block reads the English template; otherLanguages grants',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'email_templates',
          },
        },
        precheck: [],
        execute: [
          {
            description: 'create email_template_field_valid',
            sql: emailTemplateFieldValid,
          },
          {
            description: 'replace email_template_valid',
            sql: emailTemplateValid,
          },
          {
            description: 'create email_template_placeholders',
            sql: emailTemplatePlaceholders,
          },
          {
            description: 'create email_default_template_text',
            sql: emailDefaultTemplateText,
          },
          {
            description: 'replace email_default_placeholders',
            sql: emailDefaultPlaceholders,
          },
          {
            description:
              'replace post_email_block: the English template, required placeholders',
            sql: postEmailBlock,
          },
          {
            description:
              'replace email_hand_block: the English template, required placeholders',
            sql: emailHandBlock,
          },
          {
            description: 'replace email_hand_options: the role job company',
            sql: emailHandOptions,
          },
          {
            description: 'let owners write otherLanguages',
            sql: emailOtherLanguagesGrant,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
