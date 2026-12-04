#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/746caff3c4dbf9069f804ff9b11569a0edf46d9618099dda495ee6a0afbaffc1/contract';
import startContract from '../../snapshots/746caff3c4dbf9069f804ff9b11569a0edf46d9618099dda495ee6a0afbaffc1/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/b4f7a7477b8ca2cc6e33a58b9323ffc894b6490417b22737c1b2a56ba60fd338/contract';
import endContract from '../../snapshots/b4f7a7477b8ca2cc6e33a58b9323ffc894b6490417b22737c1b2a56ba60fd338/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  lit,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: advancing the `db` ref in ../refs/db.json writes `invariants: []`; re-add every earlier
// invariant and the two of this migration (profile-posting-languages-grants,
// create-profile-posting-languages).
//
// Per-profile preference "accept posts written in other languages" (spec
// 2026-12-04-posting-language-preference-design). The planned addColumn comes first; then
// authenticated may insert and update the column (profiles grants are per column); then both
// profile-creation functions are replaced with their latest definitions
// (create_profile_from_setup: 20261108T1324_create_profile_from_setup_idempotent;
// create_profile_from_draft: 20261109T2238_create_profile_from_draft), each reading
// p_profile ->> 'acceptsOtherPostingLanguages' (an omitted key means false), with the same
// SECURITY INVOKER, empty search_path and grants.

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.addColumn({
        schema: 'public',
        table: 'profiles',
        column: col('acceptsOtherPostingLanguages', 'bool', {
          notNull: true,
          default: lit(false),
          codecRef: { codecId: 'pg/bool@1' },
        }),
      }),
      rawSql({
        id: 'grants.profiles_accepts_other_posting_languages',
        invariantId: 'profile-posting-languages-grants',
        label:
          'Let authenticated insert and update profiles.acceptsOtherPostingLanguages',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: { schema: 'public', objectType: 'table', name: 'profiles' },
        },
        precheck: [],
        execute: [
          {
            description: 'grant insert and update on the new column',
            sql: `GRANT INSERT ("acceptsOtherPostingLanguages") ON public.profiles TO authenticated;
GRANT UPDATE ("acceptsOtherPostingLanguages") ON public.profiles TO authenticated;`,
          },
        ],
        postcheck: [],
      }),
      rawSql({
        id: 'functions.create_profile_posting_languages',
        invariantId: 'create-profile-posting-languages',
        label:
          'create_profile_from_setup and create_profile_from_draft: store acceptsOtherPostingLanguages',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: { schema: 'public', objectType: 'table', name: 'profiles' },
        },
        precheck: [],
        execute: [
          {
            description:
              'replace create_profile_from_setup(p_profile, p_skills)',
            sql: `CREATE OR REPLACE FUNCTION public.create_profile_from_setup(p_profile jsonb, p_skills jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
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
    "acceptsOtherPostingLanguages"
  ) VALUES (
    profile_id, auth.uid(), p."position", p."yearsOfExperience", p."timezoneCurrent", p."timezoneMin", p."timezoneMax",
    p."engagements", p."seniorities", p."noticePeriodDays", p."contractTypes", p."locations", p."languages",
    p."salaryMin", p."salaryCurrency", p."salaryPeriod",
    -- An omitted key keeps the column default (true, '{}') instead of becoming null.
    COALESCE(p."acceptsAnyCurrency", true), COALESCE(p."acceptedCurrencies", '{}'::text[]),
    COALESCE(p."acceptsOtherPostingLanguages", false)
  );

  INSERT INTO public.profile_skills ("id", "userId", "profileId", "technology", "domain", "mastery", "importance")
  SELECT gen_random_uuid(), auth.uid(), profile_id, s.technology, s.domain, s.mastery, s.importance
    FROM jsonb_to_recordset(p_skills) AS s(technology text, domain text, mastery integer, importance integer);

  DELETE FROM public.profile_setup_drafts d WHERE d.id = draft_id;
  RETURN profile_id;
END $$;
REVOKE EXECUTE ON FUNCTION public.create_profile_from_setup(jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_profile_from_setup(jsonb, jsonb) TO authenticated;`,
          },
          {
            description:
              'replace create_profile_from_draft(p_profile_id, p_profile, p_skills)',
            sql: `CREATE OR REPLACE FUNCTION public.create_profile_from_draft(p_profile_id uuid, p_profile jsonb, p_skills jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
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
    "acceptsOtherPostingLanguages"
  ) VALUES (
    p_profile_id, auth.uid(), p."position", p."yearsOfExperience", p."timezoneCurrent", p."timezoneMin", p."timezoneMax",
    p."engagements", p."seniorities", p."noticePeriodDays", p."contractTypes", p."locations", p."languages",
    p."salaryMin", p."salaryCurrency", p."salaryPeriod",
    -- An omitted key keeps the column default (true, '{}') instead of becoming null.
    COALESCE(p."acceptsAnyCurrency", true), COALESCE(p."acceptedCurrencies", '{}'::text[]),
    COALESCE(p."acceptsOtherPostingLanguages", false)
  );

  INSERT INTO public.profile_skills ("id", "userId", "profileId", "technology", "domain", "mastery", "importance")
  SELECT gen_random_uuid(), auth.uid(), p_profile_id, s.technology, s.domain, s.mastery, s.importance
    FROM jsonb_to_recordset(p_skills) AS s(technology text, domain text, mastery integer, importance integer);

  DELETE FROM public.profile_setup_drafts d WHERE d.id = draft_id;
  RETURN p_profile_id;
END $$;
REVOKE EXECUTE ON FUNCTION public.create_profile_from_draft(uuid, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_profile_from_draft(uuid, jsonb, jsonb) TO authenticated;`,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
