#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/3917c93cedd58cdf6155b3d20139a66b03df9ae02c0b5b551f3d6a9934cbe80b/contract';
import endContract from '../../snapshots/3917c93cedd58cdf6155b3d20139a66b03df9ae02c0b5b551f3d6a9934cbe80b/contract.json' with { type: 'json' };
import startContract from '../../snapshots/3917c93cedd58cdf6155b3d20139a66b03df9ae02c0b5b551f3d6a9934cbe80b/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// NOTE: this migration changes no contract (same start and end hash), so its invariant
// (hand-send-leaves-list) in ../refs/db.json decides whether it runs on a fresh database.
// Advancing the `db` ref writes `invariants: []`; re-add every earlier invariant and this one.
//
// A hand-sent post role leaves the Social posts Matches and Review lists while its hand email is
// pending or sending (spec 2026-12-09-hand-send-leaves-list-design). match_list_filtered
// (20261204T1716_paged_lists) is the one place the lists and counts share, so the clause lives
// here; a cancelled, skipped or failed hand row, an automatic row or another user's row hides nothing.

const matchListFiltered = String.raw`CREATE OR REPLACE FUNCTION public.match_list_filtered(p_scope text, p_list text, p_profile_id uuid, p_source text)
 RETURNS TABLE("jobId" uuid, k1 timestamp with time zone, k2 timestamp with time zone, "in24h" boolean, "rescueOrigin" text, channels text[], "profileIds" uuid[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
SELECT k."jobId", k.k1, k.k2,
       CASE WHEN p_list = 'junk' THEN k."firstSeenAt" ELSE k."postedAt" END >= now() - interval '24 hours',
       k."rescueOrigin", k.channels, k."profileIds"
  FROM public.match_list_keys(p_scope, p_list, p_profile_id) k
 WHERE (p_source IS NULL OR EXISTS (
         SELECT 1 FROM unnest(k.channels) c(channel)
          WHERE CASE WHEN c.channel IN ('LINKEDIN_JOB_BOARD', 'LINKEDIN_JOB_BOARD_CHEAP', 'LINKEDIN_JOB_BOARD_BEBITY')
                     THEN 'LINKEDIN_JOB_BOARD' ELSE c.channel END = p_source))
   -- A post role whose hand email is pending or sending is in the user's outbox, not on a list.
   AND NOT (p_scope = 'posts' AND p_list IN ('matches', 'review') AND EXISTS (
         SELECT 1 FROM public.email_sends e
          WHERE e."userId" = (SELECT auth.uid()) AND e."jobId" = k."jobId"
            AND e.source = 'hand' AND e.status IN ('pending', 'sending')))
$function$;
REVOKE EXECUTE ON FUNCTION public.match_list_filtered(text, text, uuid, text) FROM PUBLIC, anon, authenticated;`;

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;
  override get operations() {
    return [
      rawSql({
        id: 'functions.hand_send_leaves_list',
        invariantId: 'hand-send-leaves-list',
        label:
          'match_list_filtered: skip a post role whose hand email is pending or sending',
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
            description: 'replace match_list_filtered: skip a live hand email',
            sql: matchListFiltered,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
