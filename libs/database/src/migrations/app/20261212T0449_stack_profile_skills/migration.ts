#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/aaa11b24a3a8c137e6f06f355340d0fe3eef9bf8d51f8301b0117f5f9c4c7bfc/contract';
import startContract from '../../snapshots/aaa11b24a3a8c137e6f06f355340d0fe3eef9bf8d51f8301b0117f5f9c4c7bfc/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/e379961d3cf11e29c7d1b111c062de38ab0c7f5caac737fea8dc254ddf21ab48/contract';
import endContract from '../../snapshots/e379961d3cf11e29c7d1b111c062de38ab0c7f5caac737fea8dc254ddf21ab48/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  lit,
  rawSql,
} from '@prisma/orm-postgres/migration';

// Stack matching PR 1 (spec 2026-12-12-stack-matching-design, decisions 5-8): a profile skill
// is a flat "I have it" with a main-stack mark, and tech_tags says which tags are languages.
// Advancing the `db` ref writes `invariants: []`; re-add every earlier invariant and these.
// Order matters: the new columns come first, then the tag data, then the merge and seed (which
// read isLanguage), then the old columns and keys go and the new unique key is added.

// General-purpose programming languages, as far as these codes exist; never sql, html, css,
// bash, shell, yaml or powershell.
const LANGUAGES = [
  'java',
  'csharp',
  'php',
  'go',
  'python',
  'typescript',
  'javascript',
  'ruby',
  'kotlin',
  'scala',
  'swift',
  'rust',
  'c',
  'cpp',
  'elixir',
  'dart',
  'objective_c',
  'clojure',
  'haskell',
  'erlang',
  'perl',
  'r',
  'lua',
  'groovy',
  'fsharp',
  'ocaml',
  'zig',
  'julia',
];

// Framework -> the code it implies; a row is added only where both codes are approved tags.
const IMPLIES: [string, string][] = [
  ['fastapi', 'python'],
  ['django', 'python'],
  ['flask', 'python'],
  ['spring', 'java'],
  ['spring_boot', 'java'],
  ['laravel', 'php'],
  ['symfony', 'php'],
  ['rails', 'ruby'],
  ['dotnet', 'csharp'],
  ['aspnet', 'csharp'],
  ['nestjs', 'nodejs'],
  ['express', 'nodejs'],
  ['nodejs', 'javascript'],
  ['nextjs', 'react'],
  ['react_native', 'react'],
];

const quote = (s: string) => `'${s}'`;

// Idempotent: a second run changes nothing.
const tagData = String.raw`UPDATE public.tech_tags t
   SET "isLanguage" = true
 WHERE t.code IN (${LANGUAGES.map(quote).join(', ')})
   AND t.status = 'approved'
   AND NOT t."isLanguage";

UPDATE public.tech_tags t
   SET implies = t.implies || r.target
  FROM (VALUES ${IMPLIES.map(([s, t]) => `(${quote(s)}, ${quote(t)})`).join(', ')}) AS r(source, target)
 WHERE t.code = r.source
   AND t.status = 'approved'
   AND NOT (r.target = ANY (t.implies))
   AND EXISTS (SELECT 1 FROM public.tech_tags x WHERE x.code = r.target AND x.status = 'approved');`;

// The per-row matchVersion trigger is off while the rows change: it would bump a profile once per
// row and mark every published user's searches resumed (an activity signal the user never gave).
// Each profile with skills is bumped once instead; the profiles trigger ignores matchVersion.
const mergeSeed = String.raw`ALTER TABLE public.profile_skills DISABLE TRIGGER bump_profile_match_version;

-- Merge: one row per (profileId, technology), the oldest; it is main if any copy is.
UPDATE public.profile_skills ps
   SET "isMain" = true
 WHERE NOT ps."isMain"
   AND EXISTS (SELECT 1 FROM public.profile_skills o
                WHERE o."profileId" = ps."profileId" AND o.technology = ps.technology AND o."isMain");
DELETE FROM public.profile_skills ps
 WHERE EXISTS (SELECT 1 FROM public.profile_skills k
                WHERE k."profileId" = ps."profileId" AND k.technology = ps.technology
                  AND (k."createdAt", k.id) < (ps."createdAt", ps.id));

-- Seed: a language, or a skill whose tag has a language family (a family with a language in
-- it: a language or a framework of one), is main. vendor_platform has no language, so
-- Salesforce is not; Scala has no family but is a language, so it is.
UPDATE public.profile_skills ps
   SET "isMain" = true
  FROM public.tech_tags t
 WHERE t.code = ps.technology
   AND NOT ps."isMain"
   AND (t."isLanguage"
        OR t.family IN (SELECT l.family FROM public.tech_tags l
                         WHERE l."isLanguage" AND l.family IS NOT NULL));

-- A profile left with no main skill would reject every job with a main stack: all its skills
-- are main instead, for the owner to correct.
UPDATE public.profile_skills ps
   SET "isMain" = true
 WHERE NOT EXISTS (SELECT 1 FROM public.profile_skills m
                    WHERE m."profileId" = ps."profileId" AND m."isMain");

UPDATE public.profiles p
   SET "matchVersion" = p."matchVersion" + 1
 WHERE EXISTS (SELECT 1 FROM public.profile_skills s WHERE s."profileId" = p.id);

ALTER TABLE public.profile_skills ENABLE TRIGGER bump_profile_match_version;`;

// create_profile_from_setup and create_profile_from_draft: copied from
// 20261212T0100_setup_remote_also_ok; only the profile_skills insert changes.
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

  INSERT INTO public.profile_skills ("id", "userId", "profileId", "technology", "isMain")
  SELECT gen_random_uuid(), auth.uid(), p_profile_id, s.technology, COALESCE(s."isMain", false)
    FROM jsonb_to_recordset(p_skills) AS s(technology text, "isMain" boolean);

  DELETE FROM public.profile_setup_drafts d WHERE d.id = draft_id;
  RETURN p_profile_id;
END $function$;
REVOKE EXECUTE ON FUNCTION public.create_profile_from_draft(uuid, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_profile_from_draft(uuid, jsonb, jsonb) TO authenticated;`;

// Copied from 20261121T1831_profile_rpcs_no_key_lock; only the insert changes.
const replaceProfileSkills = `CREATE OR REPLACE FUNCTION public.replace_profile_skills(p_profile_id uuid, p_skills jsonb) RETURNS void
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  -- Lock the caller's draft or published profile so concurrent calls (double submit, two tabs)
  -- run one after the other: the second waits, then its delete sees the first one's rows.
  -- Not the caller's profile (missing, another user's): P0002, nothing written.
  PERFORM 1
     FROM public.profiles p
    WHERE p.id = p_profile_id AND p."userId" = (SELECT auth.uid()) AND p.state IN ('draft', 'published')
      FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'no profile of yours to replace the skills of';
  END IF;

  DELETE FROM public.profile_skills ps
   WHERE ps."profileId" = p_profile_id AND ps."userId" = (SELECT auth.uid());

  INSERT INTO public.profile_skills ("id", "userId", "profileId", "technology", "isMain")
  SELECT gen_random_uuid(), (SELECT auth.uid()), p_profile_id, s.technology, COALESCE(s."isMain", false)
    FROM jsonb_to_recordset(p_skills) AS s(technology text, "isMain" boolean);
END $$;
REVOKE EXECUTE ON FUNCTION public.replace_profile_skills(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replace_profile_skills(uuid, jsonb) TO authenticated;`;

const rawOp = (
  invariantId: string,
  id: string,
  label: string,
  table: string,
  sqlText: string,
) =>
  rawSql({
    id,
    invariantId,
    label,
    operationClass: 'data',
    target: {
      id: 'postgres',
      details: { schema: 'public', objectType: 'table', name: table },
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
      this.addColumn({
        schema: 'public',
        table: 'profile_skills',
        column: col('isMain', 'bool', {
          notNull: true,
          default: lit(false),
          codecRef: { codecId: 'pg/bool@1' },
        }),
      }),
      this.addColumn({
        schema: 'public',
        table: 'tech_tags',
        column: col('isLanguage', 'bool', {
          notNull: true,
          default: lit(false),
          codecRef: { codecId: 'pg/bool@1' },
        }),
      }),
      rawOp(
        'stack-skills-tag-data',
        'data.tech_tags_language_implies',
        'tech_tags: mark languages and add framework implies',
        'tech_tags',
        tagData,
      ),
      rawOp(
        'stack-skills-merge-seed',
        'data.profile_skills_merge_seed',
        'profile_skills: merge copies across domains and seed isMain',
        'profile_skills',
        mergeSeed,
      ),
      this.dropConstraint({
        schema: 'public',
        table: 'profile_skills',
        constraint: 'profile_skills_profileId_technology_domain_key',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'profile_skills',
        constraint: 'profile_skills_domain_check_5fdc18af',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'profile_skills',
        constraint: 'profile_skills_importance_range_c5238a16',
      }),
      this.dropCheckConstraint({
        schema: 'public',
        table: 'profile_skills',
        constraint: 'profile_skills_mastery_range_06062a09',
      }),
      this.dropColumn({
        schema: 'public',
        table: 'profile_skills',
        column: 'importance',
      }),
      this.dropColumn({
        schema: 'public',
        table: 'profile_skills',
        column: 'mastery',
      }),
      this.dropColumn({
        schema: 'public',
        table: 'profile_skills',
        column: 'domain',
      }),
      this.addUnique({
        schema: 'public',
        table: 'profile_skills',
        constraint: 'profile_skills_profileId_technology_key',
        columns: ['profileId', 'technology'],
      }),
      rawOp(
        'stack-skills-replace-skills',
        'functions.replace_profile_skills_is_main',
        'replace_profile_skills: skills are {technology, isMain}',
        'profile_skills',
        replaceProfileSkills,
      ),
      rawOp(
        'stack-skills-from-setup',
        'functions.create_profile_from_setup_is_main',
        'create_profile_from_setup: skills are {technology, isMain}',
        'profiles',
        fromSetup,
      ),
      rawOp(
        'stack-skills-from-draft',
        'functions.create_profile_from_draft_is_main',
        'create_profile_from_draft: skills are {technology, isMain}',
        'profiles',
        fromDraft,
      ),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
