#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/5cf16ca712b86fd52704ee5bf1677daa1de928480b064d604428f607cc1eca1f/contract';
import endContract from '../../snapshots/5cf16ca712b86fd52704ee5bf1677daa1de928480b064d604428f607cc1eca1f/contract.json' with { type: 'json' };
import type { Contract as Start } from '../../snapshots/b39a4a1ba3568f1b1dba8f77231d2e589b8e79730dae739400665f3fc21078f5/contract';
import startContract from '../../snapshots/b39a4a1ba3568f1b1dba8f77231d2e589b8e79730dae739400665f3fc21078f5/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  rawSql,
  sql,
} from '@prisma/orm-postgres/migration';

// NOTE: advancing the `db` ref in ../refs/db.json writes `invariants: []`; re-add every earlier
// invariant and the two of this migration (profile-salary-max-grants, create-profile-salary-max).
//
// Salary range (spec 2026-12-20-salary-range-design): profiles.salaryMax, with the all-or-none check
// now over the range. The planned operations come first; then authenticated may insert and update the
// column (profiles grants are per column); then both profile-creation functions are replaced with
// their latest definitions (20261212T0449_stack_profile_skills), reading salaryMax from p_profile
// (an omitted key means null), with the same SECURITY INVOKER, empty search_path and grants.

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
    "salaryMin", "salaryMax", "salaryCurrency", "salaryPeriod", "acceptsAnyCurrency", "acceptedCurrencies",
    "acceptsOtherPostingLanguages", "remoteAlsoOk"
  ) VALUES (
    profile_id, auth.uid(), p."position", p."yearsOfExperience", p."timezoneCurrent", p."timezoneMin", p."timezoneMax",
    p."engagements", p."seniorities", p."noticePeriodDays", p."contractTypes", p."locations", p."languages",
    p."salaryMin", p."salaryMax", p."salaryCurrency", p."salaryPeriod",
    -- An omitted key keeps the column default (true, '{}') instead of becoming null.
    COALESCE(p."acceptsAnyCurrency", true), COALESCE(p."acceptedCurrencies", '{}'::text[]),
    COALESCE(p."acceptsOtherPostingLanguages", false),
    COALESCE(p."remoteAlsoOk", '[]'::jsonb)
  );

  INSERT INTO public.profile_skills ("id", "userId", "profileId", "technology", "isMain")
  SELECT gen_random_uuid(), auth.uid(), profile_id, s.technology, COALESCE(s."isMain", false)
    FROM jsonb_to_recordset(p_skills) AS s(technology text, "isMain" boolean);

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
    "salaryMin", "salaryMax", "salaryCurrency", "salaryPeriod", "acceptsAnyCurrency", "acceptedCurrencies",
    "acceptsOtherPostingLanguages", "remoteAlsoOk"
  ) VALUES (
    p_profile_id, auth.uid(), p."position", p."yearsOfExperience", p."timezoneCurrent", p."timezoneMin", p."timezoneMax",
    p."engagements", p."seniorities", p."noticePeriodDays", p."contractTypes", p."locations", p."languages",
    p."salaryMin", p."salaryMax", p."salaryCurrency", p."salaryPeriod",
    -- An omitted key keeps the column default (true, '{}') instead of becoming null.
    COALESCE(p."acceptsAnyCurrency", true), COALESCE(p."acceptedCurrencies", '{}'::text[]),
    COALESCE(p."acceptsOtherPostingLanguages", false),
    COALESCE(p."remoteAlsoOk", '[]'::jsonb)
  );

  INSERT INTO public.profile_skills ("id", "userId", "profileId", "technology", "isMain")
  SELECT gen_random_uuid(), auth.uid(), p_profile_id, s.technology, COALESCE(s."isMain", false)
    FROM jsonb_to_recordset(p_skills) AS s(technology text, "isMain" boolean);

  DELETE FROM public.profile_setup_drafts d WHERE d.id = draft_id;
  RETURN p_profile_id;
END $function$;
REVOKE EXECUTE ON FUNCTION public.create_profile_from_draft(uuid, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_profile_from_draft(uuid, jsonb, jsonb) TO authenticated;`;

const target = {
  id: 'postgres',
  details: { schema: 'public', objectType: 'table', name: 'profiles' },
};

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'profiles',
        constraint: 'profiles_salary_all_or_none_e3d82cd7',
      }),
      this.addColumn({
        schema: 'public',
        table: 'profiles',
        column: col('salaryMax', 'int4', {
          codecRef: { codecId: 'pg/int4@1' },
        }),
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'profiles',
        constraint: 'profiles_salary_max_at_least_min_60a70728',
        expression: sql`"salaryMin" IS NULL OR "salaryMax" IS NULL OR "salaryMax" >= "salaryMin"`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'profiles',
        constraint: 'profiles_salary_max_positive_aa9858e6',
        expression: sql`"salaryMax" > 0`,
      }),
      this.addCheckConstraint({
        schema: 'public',
        table: 'profiles',
        constraint: 'profiles_salary_range_all_or_none_914179e7',
        expression: sql`("salaryCurrency" IS NULL) = ("salaryMin" IS NULL AND "salaryMax" IS NULL) AND ("salaryPeriod" IS NULL) = ("salaryCurrency" IS NULL)`,
      }),
      rawSql({
        id: 'grants.profiles_salary_max',
        invariantId: 'profile-salary-max-grants',
        label: 'Let authenticated insert and update profiles.salaryMax',
        operationClass: 'data',
        target,
        precheck: [],
        execute: [
          {
            description: 'grant insert and update on the new column',
            sql: `GRANT INSERT ("salaryMax") ON public.profiles TO authenticated;
GRANT UPDATE ("salaryMax") ON public.profiles TO authenticated;`,
          },
        ],
        postcheck: [],
      }),
      rawSql({
        id: 'functions.create_profile_salary_max',
        invariantId: 'create-profile-salary-max',
        label:
          'create_profile_from_setup and create_profile_from_draft: store salaryMax',
        operationClass: 'data',
        target,
        precheck: [],
        execute: [
          {
            description:
              'replace create_profile_from_setup(p_profile, p_skills)',
            sql: fromSetup,
          },
          {
            description:
              'replace create_profile_from_draft(p_profile_id, p_profile, p_skills)',
            sql: fromDraft,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
