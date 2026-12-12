#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/5ca542d0d882c3ebe771dd5d7289cae9605df10121d0753fbb5df3980062f0c9/contract';
import endContract from '../../snapshots/5ca542d0d882c3ebe771dd5d7289cae9605df10121d0753fbb5df3980062f0c9/contract.json' with { type: 'json' };
import startContract from '../../snapshots/5ca542d0d882c3ebe771dd5d7289cae9605df10121d0753fbb5df3980062f0c9/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariants in
// ../refs/db.json decide whether it runs on a fresh database. Advancing the `db` ref writes
// `invariants: []`; re-add every earlier invariant and these.
//
// create_profile_from_setup and create_profile_from_draft store profiles."remoteAlsoOk" (an
// omitted key becomes []). Both are copied from 20261204T0319_posting_language_preference; the
// only change is the extra column and its COALESCE value.

const fromSetup = String.raw`CREATE OR REPLACE FUNCTION public.create_profile_from_setup(p_profile jsonb, p_skills jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  draft_id uuid;
  existing_id uuid;
  profile_id uuid := gen_random_uuid();
  p public.profiles;
BEGIN
  -- The lock makes a second call (double submit, another tab) wait, then find no draft.
  SELECT d.id INTO draft_id
    FROM public.profile_setup_drafts d
   WHERE d."userId" = auth.uid()
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'no setup draft to create a profile from';
  END IF;

  -- A profile already exists (a draft saved again after a concurrent creation, or a
  -- profile made outside setup): setup is over, so end the stray draft and return the
  -- oldest profile instead of creating a second one.
  SELECT pr.id INTO existing_id
    FROM public.profiles pr
   WHERE pr."userId" = auth.uid()
   ORDER BY pr."createdAt", pr.id
   LIMIT 1;
  IF FOUND THEN
    DELETE FROM public.profile_setup_drafts d WHERE d.id = draft_id;
    RETURN existing_id;
  END IF;

  p := jsonb_populate_record(null::public.profiles, p_profile);
  -- Only the columns authenticated may insert; state, publishedAt and timestamps take their defaults.
  INSERT INTO public.profiles (
    "id", "userId", "position", "yearsOfExperience", "timezoneCurrent", "timezoneMin", "timezoneMax",
    "engagements", "seniorities", "noticePeriodDays", "contractTypes", "locations", "languages",
    "salaryMin", "salaryCurrency", "salaryPeriod", "acceptsAnyCurrency", "acceptedCurrencies",
    "acceptsOtherPostingLanguages", "remoteAlsoOk"
  ) VALUES (
    profile_id, auth.uid(), p."position", p."yearsOfExperience", p."timezoneCurrent", p."timezoneMin", p."timezoneMax",
    p."engagements", p."seniorities", p."noticePeriodDays", p."contractTypes", p."locations", p."languages",
    p."salaryMin", p."salaryCurrency", p."salaryPeriod",
    -- An omitted key keeps the column default (true, '{}') instead of becoming null.
    COALESCE(p."acceptsAnyCurrency", true), COALESCE(p."acceptedCurrencies", '{}'::text[]),
    COALESCE(p."acceptsOtherPostingLanguages", false),
    COALESCE(p."remoteAlsoOk", '[]'::jsonb)
  );

  INSERT INTO public.profile_skills ("id", "userId", "profileId", "technology", "domain", "mastery", "importance")
  SELECT gen_random_uuid(), auth.uid(), profile_id, s.technology, s.domain, s.mastery, s.importance
    FROM jsonb_to_recordset(p_skills) AS s(technology text, domain text, mastery integer, importance integer);

  DELETE FROM public.profile_setup_drafts d WHERE d.id = draft_id;
  RETURN profile_id;
END $function$;
REVOKE EXECUTE ON FUNCTION public.create_profile_from_setup(jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_profile_from_setup(jsonb, jsonb) TO authenticated;`;

const fromDraft = String.raw`CREATE OR REPLACE FUNCTION public.create_profile_from_draft(p_profile_id uuid, p_profile jsonb, p_skills jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  draft_id uuid;
  draft_answers jsonb;
  p public.profiles;
BEGIN
  -- The lock makes a second call (double submit, another tab) wait here, then find the
  -- draft gone and the profile there.
  SELECT d.id, d.answers INTO draft_id, draft_answers
    FROM public.profile_setup_drafts d
   WHERE d."userId" = auth.uid()
     FOR UPDATE;

  -- Already created (a repeated or concurrent call): return the same id. Only the caller's
  -- own profile counts, so another user's id is never returned. A draft for this same
  -- profile (saved again after creation) is ended; any other draft is left alone.
  PERFORM 1
     FROM public.profiles pr
    WHERE pr.id = p_profile_id
      AND pr."userId" = auth.uid();
  IF FOUND THEN
    IF draft_id IS NOT NULL AND draft_answers->>'newProfileId' = p_profile_id::text THEN
      DELETE FROM public.profile_setup_drafts d WHERE d.id = draft_id;
    END IF;
    RETURN p_profile_id;
  END IF;

  -- The draft must be a new-profile draft for exactly this id; the client can't forge either.
  IF draft_id IS NULL
     OR draft_answers->'version' IS DISTINCT FROM '2'::jsonb
     OR draft_answers->>'newProfileId' IS DISTINCT FROM p_profile_id::text THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'no new-profile draft to create a profile from';
  END IF;

  -- Checked under the draft lock, so two flows of the same user can't both pass it.
  IF (SELECT count(*) FROM public.profiles pr WHERE pr."userId" = auth.uid()) >= 5 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'You can have at most 5 profiles';
  END IF;

  p := jsonb_populate_record(null::public.profiles, p_profile);
  -- Only the columns authenticated may insert; state, publishedAt and timestamps take their defaults.
  INSERT INTO public.profiles (
    "id", "userId", "position", "yearsOfExperience", "timezoneCurrent", "timezoneMin", "timezoneMax",
    "engagements", "seniorities", "noticePeriodDays", "contractTypes", "locations", "languages",
    "salaryMin", "salaryCurrency", "salaryPeriod", "acceptsAnyCurrency", "acceptedCurrencies",
    "acceptsOtherPostingLanguages", "remoteAlsoOk"
  ) VALUES (
    p_profile_id, auth.uid(), p."position", p."yearsOfExperience", p."timezoneCurrent", p."timezoneMin", p."timezoneMax",
    p."engagements", p."seniorities", p."noticePeriodDays", p."contractTypes", p."locations", p."languages",
    p."salaryMin", p."salaryCurrency", p."salaryPeriod",
    -- An omitted key keeps the column default (true, '{}') instead of becoming null.
    COALESCE(p."acceptsAnyCurrency", true), COALESCE(p."acceptedCurrencies", '{}'::text[]),
    COALESCE(p."acceptsOtherPostingLanguages", false),
    COALESCE(p."remoteAlsoOk", '[]'::jsonb)
  );

  INSERT INTO public.profile_skills ("id", "userId", "profileId", "technology", "domain", "mastery", "importance")
  SELECT gen_random_uuid(), auth.uid(), p_profile_id, s.technology, s.domain, s.mastery, s.importance
    FROM jsonb_to_recordset(p_skills) AS s(technology text, domain text, mastery integer, importance integer);

  DELETE FROM public.profile_setup_drafts d WHERE d.id = draft_id;
  RETURN p_profile_id;
END $function$;
REVOKE EXECUTE ON FUNCTION public.create_profile_from_draft(uuid, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_profile_from_draft(uuid, jsonb, jsonb) TO authenticated;`;

const op = (invariantId: string, id: string, label: string, sqlText: string) =>
  rawSql({
    id,
    invariantId,
    label,
    operationClass: 'data',
    target: {
      id: 'postgres',
      details: { schema: 'public', objectType: 'table', name: 'profiles' },
    },
    precheck: [],
    execute: [{ description: label, sql: sqlText }],
    postcheck: [],
  });

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;
  override get operations() {
    return [
      op(
        'setup-remote-also-ok-setup',
        'functions.create_profile_from_setup_remote_also_ok',
        'create_profile_from_setup: store remoteAlsoOk',
        fromSetup,
      ),
      op(
        'setup-remote-also-ok-draft',
        'functions.create_profile_from_draft_remote_also_ok',
        'create_profile_from_draft: store remoteAlsoOk',
        fromDraft,
      ),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
