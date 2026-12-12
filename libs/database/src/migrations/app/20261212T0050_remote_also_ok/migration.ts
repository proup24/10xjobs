#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/28ffc6cfd53a808aaefb0088d873ae842a863c256f0f0cf91527d7d058f5fffe/contract';
import startContract from '../../snapshots/28ffc6cfd53a808aaefb0088d873ae842a863c256f0f0cf91527d7d058f5fffe/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/5ca542d0d882c3ebe771dd5d7289cae9605df10121d0753fbb5df3980062f0c9/contract';
import endContract from '../../snapshots/5ca542d0d882c3ebe771dd5d7289cae9605df10121d0753fbb5df3980062f0c9/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  col,
  lit,
  rawSql,
  sql,
} from '@prisma/orm-postgres/migration';

// Remote location tiers (spec 2026-12-11-remote-location-tiers-design): remote is no longer a
// `locations` arrangement. Its places move to profiles."remoteAlsoOk" (region or country only).
// Advancing the `db` ref writes `invariants: []`; re-add every earlier invariant and these.
// Order matters: the data move runs before the new check constraint is added.

const dataMove = String.raw`-- Work places: the residence country and each work-permit, citizenship or residency place
-- (never clearance). A remote place there is dropped: the user can work there anyway.
UPDATE public.profiles p
   SET "remoteAlsoOk" = COALESCE((
         SELECT jsonb_agg(m.place ORDER BY m.ord)
           FROM (
             SELECT r.place, r.ord, row_number() OVER (PARTITION BY r.place ORDER BY r.ord) AS rn
               FROM (
                 -- A city becomes its country (a city with no row is dropped).
                 SELECT CASE WHEN e.value ->> 'kind' = 'city'
                             THEN jsonb_build_object('kind', 'country', 'code', upper(c."countryCode"))
                             ELSE e.value END AS place,
                        e.ord
                   FROM jsonb_array_elements(p.locations -> 'remote') WITH ORDINALITY AS e(value, ord)
                   LEFT JOIN public.cities c
                          ON e.value ->> 'kind' = 'city' AND c.id::text = lower(e.value ->> 'id')
                  WHERE e.value ->> 'kind' <> 'city' OR c.id IS NOT NULL
               ) r
           ) m
          WHERE m.rn = 1
            AND NOT (m.place ->> 'kind' = 'country' AND upper(m.place ->> 'code') IN (
                  SELECT upper(u."residenceCountry") FROM public.users u
                   WHERE u.id = p."userId" AND u."residenceCountry" IS NOT NULL
                  UNION
                  SELECT upper(w.place) FROM public.work_authorizations w
                   WHERE w."userId" = p."userId"
                     AND w.kind IN ('work-permit', 'citizenship', 'residency')))
       ), '[]'::jsonb),
       locations = jsonb_set(p.locations, '{remote}', '[]'::jsonb),
       -- Every profile gets remote searches from the residence now, so every profile's searches
       -- rebuild once. The matchVersion trigger sets OLD + 1 itself when a row changes, so a moved
       -- row is bumped once too.
       "matchVersion" = p."matchVersion" + 1;`;

const assertRemoteAlsoOk = String.raw`CREATE OR REPLACE FUNCTION public.assert_remote_also_ok(field text, places jsonb)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF places IS NULL THEN
    RETURN;
  END IF;
  IF jsonb_typeof(places) <> 'array' THEN
    RAISE EXCEPTION USING ERRCODE = 'check_violation',
      MESSAGE = format('%s: must be an array', field);
  END IF;
  -- Only a region or a country: a city or worldwide gets its own message before the shared check.
  IF jsonb_path_exists(places, '$[*] ? (@.type() == "object" && (@.kind == "city" || @.kind == "worldwide"))') THEN
    RAISE EXCEPTION USING ERRCODE = 'check_violation',
      MESSAGE = format('%s: only a region or a country is allowed', field);
  END IF;
  -- The shape, duplicate, limit and code checks are assert_places' own.
  PERFORM public.assert_places(field, jsonb_build_object(
    'remote', places, 'hybrid', '[]'::jsonb, 'onsite', '[]'::jsonb));
END $function$;
REVOKE EXECUTE ON FUNCTION public.assert_remote_also_ok(text, jsonb) FROM PUBLIC, anon, authenticated;`;

const checkCodes = String.raw`CREATE OR REPLACE FUNCTION public.profiles_check_codes()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  ins boolean := TG_OP = 'INSERT';
BEGIN
  IF NEW.position IS NOT NULL AND (ins OR NEW.position IS DISTINCT FROM OLD.position) THEN
    PERFORM public.assert_codes('profiles.position', 'role_kinds', ARRAY[NEW.position::text]);
  END IF;
  IF ins OR NEW.seniorities IS DISTINCT FROM OLD.seniorities THEN
    PERFORM public.assert_codes('profiles.seniorities', 'seniorities', NEW.seniorities::text[]);
  END IF;
  IF ins OR NEW.engagements IS DISTINCT FROM OLD.engagements THEN
    PERFORM public.assert_codes('profiles.engagements', 'engagements', NEW.engagements::text[]);
  END IF;
  IF ins OR NEW."contractTypes" IS DISTINCT FROM OLD."contractTypes" THEN
    PERFORM public.assert_codes('profiles.contractTypes', 'contract_types', NEW."contractTypes");
  END IF;
  IF ins OR NEW.locations IS DISTINCT FROM OLD.locations THEN
    PERFORM public.assert_places('profiles.locations', NEW.locations);
  END IF;
  IF ins OR NEW."remoteAlsoOk" IS DISTINCT FROM OLD."remoteAlsoOk" THEN
    PERFORM public.assert_remote_also_ok('profiles.remoteAlsoOk', NEW."remoteAlsoOk");
  END IF;
  IF ins OR NEW.languages IS DISTINCT FROM OLD.languages THEN
    PERFORM public.assert_languages('profiles.languages', NEW.languages);
  END IF;
  IF NEW."salaryCurrency" IS NOT NULL AND (ins OR NEW."salaryCurrency" IS DISTINCT FROM OLD."salaryCurrency") THEN
    PERFORM public.assert_codes('profiles.salaryCurrency', 'iso_currencies', ARRAY[NEW."salaryCurrency"]);
  END IF;
  IF ins OR NEW."acceptedCurrencies" IS DISTINCT FROM OLD."acceptedCurrencies" THEN
    PERFORM public.assert_codes('profiles.acceptedCurrencies', 'iso_currencies', NEW."acceptedCurrencies");
  END IF;
  RETURN NEW;
END $function$;`;

const grants = String.raw`GRANT INSERT ("remoteAlsoOk") ON public.profiles TO authenticated;
GRANT UPDATE ("remoteAlsoOk") ON public.profiles TO authenticated;`;

// Eligibility changes (residence, authorizations, blocked authors) also rebuild the searches:
// the searches rebuild when searchesVersion < matchVersion, and which remote places count as
// "also OK" depends on where the user can already work.
const bumpEligibility = String.raw`CREATE OR REPLACE FUNCTION public.bump_eligibility_version()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF TG_TABLE_NAME = 'users' THEN
    -- BEFORE UPDATE, only when residenceCountry or acceptsSponsorship changed (see WHEN).
    NEW."eligibilityVersion" := OLD."eligibilityVersion" + 1;
    UPDATE public.profiles SET "matchVersion" = "matchVersion" + 1 WHERE "userId" = NEW.id;
    RETURN NEW;
  END IF;
  -- work_authorizations and blocked_authors (AFTER each row): OLD is null on insert, NEW on delete.
  UPDATE public.users SET "eligibilityVersion" = "eligibilityVersion" + 1
    WHERE id IN (OLD."userId", NEW."userId");
  -- Blocked authors rematch through eligibilityVersion alone: no search rebuild.
  IF TG_TABLE_NAME = 'work_authorizations' THEN
    UPDATE public.profiles SET "matchVersion" = "matchVersion" + 1
      WHERE "userId" IN (OLD."userId", NEW."userId");
  END IF;
  RETURN NULL;
END $function$;`;

const rawOp = (
  invariantId: string,
  id: string,
  label: string,
  description: string,
  sqlText: string,
) =>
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
    execute: [{ description, sql: sqlText }],
    postcheck: [],
  });

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dropCheckConstraint({
        schema: 'public',
        table: 'profiles',
        constraint: 'profiles_locations_nonempty_dfbcb81c',
      }),
      this.addColumn({
        schema: 'public',
        table: 'profiles',
        column: col('remoteAlsoOk', 'jsonb', {
          notNull: true,
          default: lit([]),
          codecRef: { codecId: 'pg/jsonb@1' },
        }),
      }),
      rawOp(
        'remote-also-ok-move',
        'data.remote_also_ok_move',
        'Move locations.remote into remoteAlsoOk (city to country, work places dropped)',
        'move remote places',
        dataMove,
      ),
      rawOp(
        'remote-also-ok-assert',
        'functions.assert_remote_also_ok',
        'assert_remote_also_ok(field, places)',
        'create assert_remote_also_ok',
        assertRemoteAlsoOk,
      ),
      rawOp(
        'remote-also-ok-check-codes',
        'trigger.profiles_check_codes_remote_also_ok',
        'profiles_check_codes: check remoteAlsoOk',
        'replace profiles_check_codes()',
        checkCodes,
      ),
      rawOp(
        'remote-also-ok-grants',
        'grants.remote_also_ok',
        'remoteAlsoOk column grants like locations',
        'grant insert and update on remoteAlsoOk',
        grants,
      ),
      rawOp(
        'remote-also-ok-bump-eligibility',
        'functions.bump_eligibility_version_profiles',
        'bump_eligibility_version(): also bump the user profiles matchVersion',
        'replace bump_eligibility_version()',
        bumpEligibility,
      ),
      this.addCheckConstraint({
        schema: 'public',
        table: 'profiles',
        constraint: 'profiles_locations_remote_empty_9754ea11',
        expression: sql`jsonb_array_length("locations" -> 'remote') = 0`,
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
