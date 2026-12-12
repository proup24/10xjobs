/**
 * Seeds one user with a realistic volume of matches on the local stack, for timing the list
 * functions and for checking the app by hand. Everything the engine owns is tagged `volume:` so
 * cleanup finds it; the user's own rows go with the user.
 *
 *   pnpm --filter @xjobs/db-tests db:volume                    # volume.cli.ts: seed volume@xjobs.test
 *   pnpm --filter @xjobs/db-tests db:volume -- --held         # also 500 Held post roles (HELD_TIMING_VOLUME)
 *   pnpm --filter @xjobs/db-tests db:volume -- --email a@b.test
 *   pnpm --filter @xjobs/db-tests db:volume -- --cleanup       # remove every volume row and user
 *
 * Sign in as the user with `pnpm users link <email>`. Refuses a remote database URL unless DB_TESTS_ALLOW_REMOTE=1 (assertLocal), like every db-tests helper.
 */
import type pg from 'pg';
import { admin } from './admin.js';
import { detailedDocument, factsDocumentFor } from './fixtures.js';
import { withCatalog } from './pg.js';

export type Volume = {
  /** Board (LINKEDIN_JOB_BOARD) listings per engine outcome. */
  boardQualified: number;
  boardReview: number;
  boardRejected: number;
  /** Post roles per engine outcome; two roles per hiring post. */
  postQualified: number;
  postReview: number;
  postRejected: number;
  /**
   * Of the qualified post roles, the first `heldRoles` get a contact email in their post's
   * extraction (held-<n>@volume.test), a hiring/sure verdict and a postedAt in the window, so they
   * sit on Held; every odd one has a sent email of its own, so its even sibling reads covered.
   * At most `postQualified`.
   */
  heldRoles: number;
  /** Junk posts sighted by the profile's post query. */
  junkPosts: number;
  /** Live rescues of rejected post roles. */
  rescues: number;
  /** Decisions: applications on board Matches, dismissals on board Disqualified. */
  applied: number;
  dismissed: number;
  /** Jobs are last seen at random over this many days. */
  days: number;
};

/** The Task 4 timing volume (plan 2026-12-04-paged-lists). */
export const TIMING_VOLUME: Volume = {
  boardQualified: 600,
  boardReview: 700,
  boardRejected: 20_000,
  postQualified: 40,
  postReview: 20,
  postRejected: 5_000,
  junkPosts: 300,
  rescues: 20,
  applied: 50,
  dismissed: 300,
  days: 7,
  heldRoles: 0,
};

/** The Held list timing volume (plan 2026-12-09-held-list, Task 3): 500 Held roles. */
export const HELD_TIMING_VOLUME: Volume = {
  ...TIMING_VOLUME,
  postQualified: 540,
  heldRoles: 500,
};

export const VOLUME_EMAIL = 'volume@xjobs.test';
const TAG = 'volume:';

/** The user with `email`, created (confirmed, with a random password) when missing. */
export async function volumeUser(email: string): Promise<string> {
  const found = await withCatalog((c) =>
    c.query<{ id: string }>('SELECT id FROM auth.users WHERE email = $1', [
      email,
    ]),
  );
  if (found.rows[0]) return found.rows[0].id;
  const { data, error } = await admin().auth.admin.createUser({
    email,
    password: crypto.randomUUID(),
    email_confirm: true,
  });
  if (error) throw new Error(`Could not create ${email}: ${error.message}`);
  return data.user.id;
}

/**
 * One published profile (board and post search on) for `userId`, and `volume` of jobs matched on
 * it, in one transaction. Returns the profile id. Random values come from a fixed seed, so two
 * runs make the same shape.
 */
export async function seedVolume(
  userId: string,
  volume: Volume = TIMING_VOLUME,
): Promise<string> {
  const document = detailedDocument();
  const facts = factsDocumentFor(document);
  return withCatalog(async (c) => {
    await c.query('BEGIN');
    try {
      const profileId = await seedRows(c, userId, volume, document, facts);
      await c.query('COMMIT');
      // Bulk-inserted rows read slowly until vacuum sets their hint bits and visibility map
      // (the first timings after a seed were up to 15 times slower), so leave them as autovacuum
      // would.
      await c.query(`VACUUM ANALYZE public.normalized_jobs, public.job_extractions,
        public.job_facts, public.raw_items, public.raw_item_versions, public.normalized_versions,
        public.normalized_job_sources, public.raw_item_sightings, public.job_matches,
        public.job_decisions, public.post_rescues, public.profiles`);
      return profileId;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    }
  });
}

async function seedRows(
  c: pg.Client,
  userId: string,
  v: Volume,
  document: Record<string, unknown>,
  facts: Record<string, unknown>,
): Promise<string> {
  await c.query('SELECT setseed(0.42)');
  const profile = await c.query<{ id: string }>(
    `INSERT INTO public.profiles (id, "userId", position, "contractTypes", locations, languages,
       "yearsOfExperience", "timezoneCurrent", "timezoneMin", "timezoneMax", engagements,
       seniorities, "noticePeriodDays", state, "publishedAt", "boardSearch", "postSearch", "remoteAlsoOk")
     VALUES (gen_random_uuid(), $1, 'backend_engineer', '{full_time}',
       '{"remote":[],"hybrid":[],"onsite":[]}',
       '[{"lang":"en","level":"fluent"}]', 6, 60, -240, 240, '{employee}', '{senior}', 30,
       'published', now(), true, true, '[{"kind":"country","code":"MA"}]')
     RETURNING id`,
    [userId],
  );
  const profileId = profile.rows[0].id;

  // One collection chain per channel serves every raw item.
  const chain = await c.query<{ channel: string; batch: string }>(
    `WITH ch(channel) AS (VALUES ('LINKEDIN_JOB_BOARD'), ('LINKEDIN_POSTS')),
     q AS (
       INSERT INTO public.query_search_builder (id, channel, location, experience, technologies,
         domain, type, keyword, version, params, hash)
       SELECT gen_random_uuid(), ch.channel, 'remote', 'senior', '{}', 'backend',
              'remote', 'engineer', 1, '{}', '${TAG}' || gen_random_uuid()
         FROM ch RETURNING id, channel),
     s AS (
       INSERT INTO public.search_segment_runs (id, channel, "segmentKey", "segmentHash",
         "queryIds", "windowStart", "windowEnd", "startedAt", "finishedAt", status, fetched,
         capped, "truncatedQueryIds", "perQuery")
       SELECT gen_random_uuid(), q.channel, '${TAG}' || q.channel, gen_random_uuid()::text,
              ARRAY[q.id], now() - interval '8 days', now(), now(), now(), 'succeeded', 0,
              false, '{}', '{}'
         FROM q RETURNING id, channel)
     INSERT INTO public.collection_batches (id, channel, "segmentRunId", "storageKey",
       "formatVersion", "observedAt", "itemCount", actor, status)
     SELECT gen_random_uuid(), s.channel, s.id, '${TAG}' || gen_random_uuid(), 1, now(), 0,
            'harvestapi', 'ingested'
       FROM s RETURNING channel::text, id AS batch`,
  );
  const batch = Object.fromEntries(chain.rows.map((r) => [r.channel, r.batch]));
  await c.query(
    `INSERT INTO public.profile_query_search_builders (id, "profileId", "queryId")
     SELECT gen_random_uuid(), $1, q.id FROM public.query_search_builder q
      WHERE q.hash LIKE '${TAG}%' AND q.channel = 'LINKEDIN_POSTS'
        AND NOT EXISTS (SELECT 1 FROM public.profile_query_search_builders x
                         WHERE x."queryId" = q.id)`,
    [profileId],
  );

  // The jobs to make: board listings, hiring posts with their roles, junk posts.
  const board = v.boardQualified + v.boardReview + v.boardRejected;
  const roles = v.postQualified + v.postReview + v.postRejected;
  await c.query(
    `CREATE TEMP TABLE vj ON COMMIT DROP AS
     WITH spec AS (
       SELECT n, 'job' AS kind,
              CASE WHEN n <= $1 THEN 'qualified' WHEN n <= $1 + $2 THEN 'review'
                   ELSE 'rejected' END AS outcome
         FROM generate_series(1, $3::int) n
       UNION ALL
       SELECT n, 'post_role',
              CASE WHEN n <= $4 THEN 'qualified' WHEN n <= $4 + $5 THEN 'review'
                   ELSE 'rejected' END
         FROM generate_series(1, $6::int) n
       UNION ALL
       SELECT n, 'post', NULL FROM generate_series(1, ceil($6::numeric / 2)::int) n
       UNION ALL
       SELECT n, 'junk', NULL FROM generate_series(1, $7::int) n)
     SELECT gen_random_uuid() AS id, gen_random_uuid() AS ext, spec.*,
            now() - random() * make_interval(days => $8) AS last_seen,
            random() AS r1, random() AS r2
       FROM spec`,
    [
      v.boardQualified,
      v.boardReview,
      board,
      v.postQualified,
      v.postReview,
      roles,
      v.junkPosts,
      v.days,
    ],
  );
  await c.query(
    `ALTER TABLE vj ADD COLUMN first_seen timestamptz, ADD COLUMN posted timestamptz,
       ADD COLUMN published text, ADD COLUMN parent uuid;
     -- First seen up to a day before last seen. A third have postedAt, half only a publishedAt
     -- date (they tie at 00:00 UTC), the rest neither.
     UPDATE vj SET first_seen = last_seen - r1 * interval '1 day';
     UPDATE vj SET posted = CASE WHEN r2 < 0.33 THEN first_seen - r1 * interval '6 hours' END,
                   published = CASE WHEN r2 >= 0.33 AND r2 < 0.83
                                    THEN to_char(first_seen AT TIME ZONE 'UTC', 'YYYY-MM-DD') END;
     -- Two roles per hiring post.
     WITH p AS (SELECT id, n FROM vj WHERE kind = 'post')
     UPDATE vj SET parent = p.id FROM p
      WHERE vj.kind = 'post_role' AND p.n = (vj.n + 1) / 2;`,
  );

  await c.query(
    `INSERT INTO public.normalized_jobs (id, "jobKey", kind, status, title, "companyName",
       location, "postingUrl", "applyUrl", "descriptionText", "publishedAt", "postedAt", closed,
       "fieldSources", "firstSeenAt", "lastSeenAt", "normalizerVersion", "processingStatus",
       "parentJobId", "roleKey", "postSources")
     SELECT vj.id, '${TAG}' || vj.id, CASE WHEN vj.kind = 'junk' THEN 'post' ELSE vj.kind END,
            'active', 'Senior Backend Engineer ' || vj.n, 'Acme ' || (vj.n % 400),
            'Remote, EMEA', 'https://example.test/' || vj.id, 'https://example.test/apply',
            'Build backend services.', vj.published, vj.posted, false, '{}', vj.first_seen,
            vj.last_seen, 8, 'processed', vj.parent,
            CASE WHEN vj.kind = 'post_role' THEN 'role-' || vj.n END,
            CASE WHEN vj.kind IN ('post', 'junk') THEN jsonb_build_object('sources', jsonb_build_array(
              jsonb_build_object(
                'id', '7390' || vj.n, 'url', 'https://www.linkedin.com/feed/update/' || vj.id,
                'author', jsonb_build_object('key', 'profile:author' || (vj.n % 200),
                  'name', 'Author ' || (vj.n % 200),
                  'profileUrl', 'https://www.linkedin.com/in/author' || (vj.n % 200),
                  'headline', null, 'type', 'person'),
                'text', 'We are hiring', 'truncated', false, 'attachedUrls', '[]'::jsonb,
                'postedAt', vj.first_seen, 'original', null,
                'links', '{"emails":[],"linkedinJobIds":[],"atsPostings":[],"other":[]}'::jsonb)))
            END
       FROM vj
      -- Parents before their roles.
      ORDER BY vj.kind = 'post_role'`,
  );
  await c.query(
    `INSERT INTO public.job_extractions (id, "jobId", "inputHash", "schemaVersion", "promptHash",
       "extractionModel", data, "needsReview", "docType", verdict, "verdictReason",
       "verdictConfidence", worldwide, "regionCodes", "countryCodes", "cityIds", "techTags",
       "mainStackTags", "costUsd", arrangement, seniority, "roleKind", "contractType",
       "isSoftwareEngineeringRole")
     SELECT vj.ext, vj.id, '${TAG}', 2, '${TAG}', '${TAG}',
            CASE WHEN vj.kind IN ('post', 'junk') THEN jsonb_build_object('verdict',
                   jsonb_build_object('value', CASE vj.kind WHEN 'post' THEN 'hiring' ELSE 'junk' END,
                     'reason', 'funnel', 'quote', 'We are hiring', 'confidence', 'sure'),
                   'roles', '[]'::jsonb, 'truncated', false, 'models', '{"generator":"m"}'::jsonb)
                 ELSE $1::jsonb END,
            false,
            CASE WHEN vj.kind IN ('post', 'junk') THEN 'post' ELSE 'listing' END,
            CASE vj.kind WHEN 'post' THEN 'hiring' WHEN 'junk' THEN 'junk' END,
            CASE WHEN vj.kind IN ('post', 'junk') THEN 'funnel' END,
            CASE WHEN vj.kind IN ('post', 'junk') THEN 'sure' END,
            false, '{EMEA}', '{}', '{}', '{typescript}', '{typescript}', 0,
            'remote', 'senior', 'backend_engineer', 'full_time', true
       FROM vj`,
    [JSON.stringify(document)],
  );
  await c.query(
    `UPDATE public.normalized_jobs j SET "currentExtractionId" = vj.ext FROM vj WHERE j.id = vj.id`,
  );
  await c.query(
    `INSERT INTO public.job_facts ("jobId", "extractionId", "factsVersion", "factsHash", facts,
       closed, "builtAt")
     SELECT vj.id, vj.ext, 1, '${TAG}', $1::jsonb, false, now()
       FROM vj WHERE vj.kind IN ('job', 'post_role')`,
    [JSON.stringify(facts)],
  );

  // One raw item per listing (LINKEDIN_JOB_BOARD) and per post (LINKEDIN_POSTS); post roles
  // have no sources of their own, as the processor writes them.
  await c.query(
    `CREATE TEMP TABLE vr ON COMMIT DROP AS
     SELECT vj.id AS job, gen_random_uuid() AS raw, gen_random_uuid() AS ver,
            gen_random_uuid() AS nv, vj.first_seen, vj.last_seen,
            CASE WHEN vj.kind = 'job' THEN 'LINKEDIN_JOB_BOARD' ELSE 'LINKEDIN_POSTS' END AS channel,
            CASE WHEN vj.kind = 'job' THEN 'job' ELSE 'post' END AS kind
       FROM vj WHERE vj.kind IN ('job', 'post', 'junk');
     INSERT INTO public.raw_items (id, channel, "sourceKey", kind, "firstSeenAt", "lastSeenAt")
     SELECT raw, channel, '${TAG}' || raw, kind, first_seen, last_seen FROM vr;`,
  );
  await c.query(
    `INSERT INTO public.raw_item_versions (id, "rawItemId", "contentHash", payload,
       "firstBatchId", "firstSeenAt", "lastSeenAt")
     SELECT ver, raw, '${TAG}' || ver, '{}', CASE channel WHEN 'LINKEDIN_POSTS' THEN $2::uuid ELSE $1::uuid END,
            first_seen, last_seen FROM vr`,
    [batch.LINKEDIN_JOB_BOARD, batch.LINKEDIN_POSTS],
  );
  await c.query(
    `INSERT INTO public.normalized_versions (id, "rawVersionId", "normalizerVersion", status,
       record, "jobKey")
     SELECT nv, ver, 8, 'valid', '{}', '${TAG}' || job FROM vr;
     INSERT INTO public.normalized_job_sources (id, "jobId", "rawItemId", "normalizedVersionId",
       "linkedAt")
     SELECT gen_random_uuid(), job, raw, nv, first_seen FROM vr;`,
  );
  // Posts are sighted by the profile's post query (post_junk_rows reads the sightings).
  await c.query(
    `INSERT INTO public.raw_item_sightings (id, "batchId", "rawItemId", "versionId", "queryId",
       attribution, "observedAt")
     SELECT gen_random_uuid(), $1, vr.raw, vr.ver, q.id, q.id::text, vr.last_seen
       FROM vr
       JOIN public.query_search_builder q
         ON q.hash LIKE '${TAG}%' AND q.channel = 'LINKEDIN_POSTS'
      WHERE vr.channel = 'LINKEDIN_POSTS'`,
    [batch.LINKEDIN_POSTS],
  );

  if (v.heldRoles > 0) await seedHeld(c, userId, profileId, v.heldRoles);

  await c.query(
    `INSERT INTO public.job_matches (id, "userId", "profileId", "jobId", "extractionId",
       "matcherVersion", "profileVersion", outcome, "reviewRule", "reviewField", unverified,
       checks, "decidedAt")
     SELECT gen_random_uuid(), $1, $2, vj.id, vj.ext, 1, 0, vj.outcome,
            CASE WHEN vj.outcome = 'review' THEN 'seniority' END,
            CASE WHEN vj.outcome = 'review' THEN 'seniority' END,
            false, '{}', vj.first_seen + vj.r2 * interval '1 hour'
       FROM vj WHERE vj.kind IN ('job', 'post_role')`,
    [userId, profileId],
  );
  await c.query(
    `INSERT INTO public.job_decisions ("userId", "jobId", status, reason, "decidedAt")
     SELECT $1, x.id, x.status, CASE WHEN x.status = 'dismissed' THEN 'stack' END,
            x.first_seen + interval '2 hours'
       FROM (
         (SELECT vj.id, vj.first_seen, 'applied' AS status FROM vj
           WHERE vj.kind = 'job' AND vj.outcome = 'qualified' ORDER BY vj.n LIMIT $2)
         UNION ALL
         (SELECT vj.id, vj.first_seen, 'dismissed' FROM vj
           WHERE vj.kind = 'job' AND vj.outcome = 'rejected' ORDER BY vj.n LIMIT $3)) x`,
    [userId, v.applied, v.dismissed],
  );
  await c.query(
    `INSERT INTO public.post_rescues ("userId", "jobId", origin, snapshot)
     SELECT $1, vj.id, 'disqualified', jsonb_build_object('profileIds', jsonb_build_array($2::text))
       FROM vj WHERE vj.kind = 'post_role' AND vj.outcome = 'rejected'
      ORDER BY vj.n DESC LIMIT $3`,
    [userId, profileId, v.rescues],
  );
  return profileId;
}

/**
 * Held roles: the first `held` post roles get a contact email in their post's extraction and a
 * postedAt in the window; each odd one has a sent email, so its even sibling (same post) is
 * covered. Runs after the jobs and extractions exist (temp table vj).
 */
async function seedHeld(
  c: pg.Client,
  userId: string,
  profileId: string,
  held: number,
): Promise<void> {
  // The switch gate: a role is only actionable when its channel was on before it was first seen.
  await c.query(
    `UPDATE public.profiles SET "postSearchOnAt" = now() - interval '30 days' WHERE id = $1`,
    [profileId],
  );
  await c.query(
    `UPDATE public.job_extractions e
        SET data = jsonb_set(e.data, '{roles}', r.roles)
       FROM (SELECT p.ext,
                    jsonb_agg(jsonb_build_object(
                      'roleKey', 'role-' || x.n, 'title', 'Senior Backend Engineer ' || x.n,
                      'employer', jsonb_build_object('name', 'Acme', 'quote', 'Acme'),
                      'authorRelation', 'employer',
                      'howToApply', jsonb_build_object('kinds', jsonb_build_array('email'),
                        'email', 'held-' || x.n || '@volume.test',
                        'emailQuote', 'Send your CV to held-' || x.n || '@volume.test',
                        'links', '[]'::jsonb,
                        'quote', 'Send your CV to held-' || x.n || '@volume.test'),
                      'facts', '{}'::jsonb) ORDER BY x.n) AS roles
               FROM vj x JOIN vj p ON p.id = x.parent
              WHERE x.kind = 'post_role' AND x.outcome = 'qualified' AND x.n <= $1
              GROUP BY p.ext) r
      WHERE e.id = r.ext`,
    [held],
  );
  await c.query(
    `UPDATE public.normalized_jobs j SET "postedAt" = vj.first_seen
       FROM vj WHERE j.id = vj.id AND vj.kind = 'post_role' AND vj.outcome = 'qualified'
        AND vj.n <= $1`,
    [held],
  );
  await c.query(
    `INSERT INTO public.email_sends ("userId", "profileId", "jobId", "postJobId", source, status,
       "toAddress", "toNormalized", "roleTitle", "titleKey", "roleKind", seniority, "mainStack",
       "maybeSent", confirmed, "claimedAt", "sentAt", "dueAt", "createdAt", "updatedAt")
     SELECT $1, $2, vj.id, vj.parent, 'auto', 'sent', 'held-' || vj.n || '@volume.test',
            'held-' || vj.n || '@volume.test', 'Senior Backend Engineer ' || vj.n,
            public.email_title_key('Senior Backend Engineer ' || vj.n), 'backend_engineer',
            'senior', '{typescript}', false, '{}', now() - interval '1 hour',
            now() - interval '1 hour', now() - interval '1 hour', now() - interval '1 hour', now()
       FROM vj WHERE vj.kind = 'post_role' AND vj.outcome = 'qualified' AND vj.n <= $3
        AND vj.n % 2 = 1`,
    [userId, profileId, held],
  );
}

/** Removes every volume row: the volume users (their profiles, matches, decisions) and the jobs. */
export async function cleanupVolume(): Promise<void> {
  await withCatalog(async (c) => {
    await c.query('BEGIN');
    try {
      await c.query(
        `DELETE FROM auth.users u
          WHERE EXISTS (SELECT 1 FROM public.job_matches m
                          JOIN public.normalized_jobs j ON j.id = m."jobId"
                         WHERE m."userId" = u.id AND j."jobKey" LIKE '${TAG}%')
             OR u.email = '${VOLUME_EMAIL}'`,
      );
      await c.query(
        `CREATE TEMP TABLE gone ON COMMIT DROP AS
           SELECT id FROM public.normalized_jobs WHERE "jobKey" LIKE '${TAG}%';
         DELETE FROM public.job_matches WHERE "jobId" IN (SELECT id FROM gone);
         DELETE FROM public.job_facts WHERE "jobId" IN (SELECT id FROM gone);
         UPDATE public.normalized_jobs SET "currentExtractionId" = NULL
          WHERE id IN (SELECT id FROM gone);
         DELETE FROM public.job_extractions WHERE "jobId" IN (SELECT id FROM gone);
         DELETE FROM public.normalized_job_sources WHERE "jobId" IN (SELECT id FROM gone);
         DELETE FROM public.normalized_jobs WHERE id IN (SELECT id FROM gone) AND kind = 'post_role';
         DELETE FROM public.normalized_jobs WHERE id IN (SELECT id FROM gone);
         DELETE FROM public.normalized_versions WHERE "jobKey" LIKE '${TAG}%';
         DELETE FROM public.raw_item_sightings
          WHERE "rawItemId" IN (SELECT id FROM public.raw_items WHERE "sourceKey" LIKE '${TAG}%');
         DELETE FROM public.raw_item_versions
          WHERE "rawItemId" IN (SELECT id FROM public.raw_items WHERE "sourceKey" LIKE '${TAG}%');
         DELETE FROM public.raw_items WHERE "sourceKey" LIKE '${TAG}%';
         DELETE FROM public.collection_batches WHERE "storageKey" LIKE '${TAG}%';
         DELETE FROM public.search_segment_runs WHERE "segmentKey" LIKE '${TAG}%';
         DELETE FROM public.profile_query_search_builders
          WHERE "queryId" IN (SELECT id FROM public.query_search_builder WHERE hash LIKE '${TAG}%');
         DELETE FROM public.query_search_builder WHERE hash LIKE '${TAG}%';`,
      );
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    }
  });
}
