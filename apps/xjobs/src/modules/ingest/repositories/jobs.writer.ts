import {
  Channel,
  isLinkedinJobBoard,
  isTrialChannel,
  TRIAL_CHANNELS,
} from 'src/common/enums';
import type { NormalizedJobRow, RawItemVersionRow } from 'src/database';
import type { DatabaseTransaction } from '@xjobs/database';
import { deleteJobMatches } from 'src/database/job-matches';
import { archivePostRoleJobs } from 'src/database/role-jobs';
import {
  boardSources,
  isStrongJobKey,
  jobKey,
  type MergeSource,
  mergeSources,
  nextProcessing,
  normalize,
  NORMALIZER_VERSION,
  type NormalizedCompany,
  type NormalizedRecord,
  type ProcessingState,
} from '../normalize';
import { foldBlockKey } from '../normalize/role-fold';
import { changedColumns, JOB_JSON_COLUMNS } from './changed-columns';
import { upsertCompany } from './companies.writer';
import { lockFoldClosure, settleFold, stillFolds } from './fold.writer';

/** What linking one raw item to its job did. */
export type LinkOutcome =
  | { invalid: string }
  | {
      jobId: string;
      created: boolean;
      reopened: boolean;
      /** The job is `pending` for Process after this link (new, reopened, or still waiting). */
      pending: boolean;
    };

export interface LinkJobInput {
  rawItemId: string;
  observedAt: Date;
  /** True when rebuilding: links and fields change, processing status never does. */
  rebuild: boolean;
}

type Json = RawItemVersionRow['payload'];

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const JSONB = 'pg/jsonb@1';
type JobPatch = Partial<Omit<NormalizedJobRow, 'id'>>;

const min = (a: Date, b: Date) => (a < b ? a : b);
const max = (a: Date, b: Date) => (a > b ? a : b);

export function processingOf(job: NormalizedJobRow): ProcessingState {
  return {
    status: job.processingStatus as ProcessingState['status'],
    reason: job.processingReason as ProcessingState['reason'],
    requestedAt: job.processingRequestedAt,
  };
}

export function processingColumns(state: ProcessingState): JobPatch {
  return {
    processingStatus: state.status,
    processingReason: state.reason,
    processingRequestedAt: state.requestedAt,
    ...(state.status === 'pending'
      ? { processingAttempts: 0, processingError: null }
      : {}),
  };
}

function sameProcessing(a: ProcessingState, b: ProcessingState): boolean {
  return (
    a.status === b.status &&
    a.reason === b.reason &&
    a.requestedAt?.getTime() === b.requestedAt?.getTime()
  );
}

/** The job's field columns, from its merged record. */
function fieldColumns(record: NormalizedRecord): JobPatch {
  const round = (n: number | null | undefined) =>
    n === null || n === undefined ? null : Math.round(n);
  return {
    kind: record.kind,
    title: record.title,
    companyName: record.companyName,
    companyUrl: record.companyUrl,
    location: record.location,
    contractType: record.contractType,
    experienceLevel: record.experienceLevel,
    sector: record.sector,
    salaryText: record.salary?.text ?? null,
    salaryMin: round(record.salary?.min),
    salaryMax: round(record.salary?.max),
    salaryCurrency: record.salary?.currency ?? null,
    salaryPeriod: record.salary?.period ?? null,
    salaryProvidedByEmployer: record.salary?.providedByEmployer ?? null,
    publishedAt: record.publishedAt,
    postedAt: record.postedAt ? new Date(record.postedAt) : null,
    descriptionHtml: record.descriptionHtml,
    descriptionText: record.descriptionText,
    applyUrl: record.applyUrl,
    postingUrl: record.postingUrl,
    posterName: record.poster?.name ?? null,
    posterProfileUrl: record.poster?.profileUrl ?? null,
    posterType: record.poster?.type ?? null,
    workplaceType: record.workplaceType,
    remoteAllowed: record.remoteAllowed,
    employmentType: record.employmentType,
    countryCode: record.countryCode,
    regionCode: record.regionCode,
    city: record.city,
    state: record.state,
    geoId: record.geoId,
    applicantTrackingSystem: record.applicantTrackingSystem,
    applicantCount: record.applicantCount,
    expiresAt: record.expiresAt ? new Date(record.expiresAt) : null,
    listingState: record.listingState,
    closed: record.closed,
  };
}

function found<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null)
    throw new Error(`normalized job: missing ${what}`);
  return value;
}

/** The normalized row of a raw version at the current normalizer version. */
export async function normalizedVersion(
  tx: DatabaseTransaction,
  input: { latestVersionId: string; channel: Channel; sourceKey: string },
) {
  const { orm } = tx;
  const found = await orm.public.NormalizedVersion.where({
    rawVersionId: input.latestVersionId,
    normalizerVersion: NORMALIZER_VERSION,
  }).first();
  if (found) return found;
  const raw = await orm.public.RawItemVersion.where({
    id: input.latestVersionId,
  }).first();
  // The version's first sighting is the scrape that produced its stored text.
  const result = normalize(input.channel, raw?.payload, {
    scrapedAt: raw?.firstSeenAt ?? new Date(0),
  });
  return orm.public.NormalizedVersion.create({
    rawVersionId: input.latestVersionId,
    normalizerVersion: NORMALIZER_VERSION,
    ...('invalid' in result
      ? {
          status: 'invalid',
          reason: result.invalid,
          record: null,
          jobKey: null,
          foldBlockKey: null,
        }
      : {
          status: 'valid',
          reason: null,
          record: result.record as unknown as Json,
          jobKey: jobKey(input.channel, input.sourceKey, result.record),
          foldBlockKey: foldBlockKey(result.record),
        }),
  });
}

/** What `remerge` would write for a job, besides its company link. */
export interface MergedJob {
  columns: JobPatch;
  /** The company to upsert, at the time of the source its facts came from. */
  company: { details: NormalizedCompany; seenAt: Date } | null;
}

/**
 * Merges a job's current sources into its fields and seen times. Seen times
 * are those of its raw items, so they stay correct after moves and rebuilds.
 * Writes nothing; null when the job has no links.
 */
export async function mergeJob(
  tx: DatabaseTransaction,
  jobId: string,
): Promise<MergedJob | null> {
  const { orm } = tx;
  const links = await orm.public.NormalizedJobSource.where({ jobId }).all();
  if (links.length === 0) return null;
  const versions = await orm.public.NormalizedVersion.where((row) =>
    row.id.in(links.map((l) => l.normalizedVersionId)),
  ).all();
  const rawVersions = await orm.public.RawItemVersion.where((row) =>
    row.id.in(versions.map((v) => v.rawVersionId)),
  ).all();
  const items = await orm.public.RawItem.where((row) =>
    row.id.in(links.map((l) => l.rawItemId)),
  ).all();

  const merge: MergeSource[] = links.map((link) => {
    const version = found(
      versions.find((v) => v.id === link.normalizedVersionId),
      'normalized version',
    );
    const raw = found(
      rawVersions.find((r) => r.id === version.rawVersionId),
      'raw version',
    );
    const item = found(
      items.find((i) => i.id === link.rawItemId),
      'raw item',
    );
    return {
      rawItemId: link.rawItemId,
      channel: item.channel as Channel,
      record: version.record as unknown as NormalizedRecord,
      lastSeenAt: raw.lastSeenAt,
      createdAt: raw.createdAt,
      firstSeenAt: item.firstSeenAt,
    };
  });
  const merged = mergeSources(merge);
  // Trial sightings of a harvestapi job do not move its seen times.
  const counted = boardSources(
    items.map((i) => ({ ...i, channel: i.channel as Channel })),
  );
  // The company's facts are as recent as the source they came from.
  const companySource = merge.find(
    (s) => s.rawItemId === merged.fieldSources.company,
  );
  const company =
    merged.record.company && companySource
      ? { details: merged.record.company, seenAt: companySource.lastSeenAt }
      : null;
  return {
    columns: {
      ...fieldColumns(merged.record),
      fieldSources: merged.fieldSources as unknown as Json,
      postSources: merged.postSources as unknown as Json | null,
      places: merged.places as unknown as Json | null,
      firstSeenAt: counted.map((i) => i.firstSeenAt).reduce(min),
      lastSeenAt: counted.map((i) => i.lastSeenAt).reduce(max),
      normalizerVersion: NORMALIZER_VERSION,
    },
    company,
  };
}

/**
 * Rewrites a job's fields and seen times from its current sources, sending
 * only the columns that differ from the row as read here (so a sighting that
 * moves nothing stores no large value again). Runs in the caller's
 * transaction and takes no lock of its own.
 */
export async function remerge(
  tx: DatabaseTransaction,
  jobId: string,
): Promise<void> {
  const { orm } = tx;
  const stored = await orm.public.NormalizedJob.where({ id: jobId }).first();
  if (!stored) return;
  const merged = await mergeJob(tx, jobId);
  if (!merged) return;
  const companyId = merged.company
    ? await upsertCompany(tx, merged.company.details, merged.company.seenAt)
    : null;
  const changed = changedColumns(
    stored,
    { ...merged.columns, companyId },
    JOB_JSON_COLUMNS,
  );
  if (Object.keys(changed).length === 0) return;
  await orm.public.NormalizedJob.where({ id: jobId }).updateAll(changed);
}

/** Whether a LINKEDIN_JOB_BOARD (harvestapi) item is among the job's sources. */
async function hasHarvestSource(
  tx: DatabaseTransaction,
  jobId: string,
): Promise<boolean> {
  const links = await tx.orm.public.NormalizedJobSource.where({ jobId }).all();
  if (links.length === 0) return false;
  const items = await tx.orm.public.RawItem.where((row) =>
    row.id.in(links.map((l) => l.rawItemId)),
  ).all();
  return items.some((i) => i.channel === Channel.LINKEDIN_JOB_BOARD);
}

/** Whether a trial-channel item is among the job's sources. */
async function hasTrialSource(
  tx: DatabaseTransaction,
  jobId: string,
): Promise<boolean> {
  const links = await tx.orm.public.NormalizedJobSource.where({ jobId }).all();
  if (links.length === 0) return false;
  const items = await tx.orm.public.RawItem.where((row) =>
    row.id.in(links.map((l) => l.rawItemId)),
  ).all();
  return items.some((i) => isTrialChannel(i.channel));
}

/**
 * Serializes every link of one LinkedIn job id, across harvestapi and the
 * trial channels, until the transaction ends: the twin lookup and the re-link
 * of trial items then always see each other's rows. Reentrant in a session.
 */
export async function lockLinkedinId(
  tx: DatabaseTransaction,
  sourceKey: string,
): Promise<void> {
  await tx.query(
    tx.raw
      .sql`SELECT pg_advisory_xact_lock(hashtext(${'linkedin-job-id|' + sourceKey}))::text AS locked`
      .returnsRow({ locked: TEXT })
      .build(),
  );
}

/**
 * For a trial-channel item, the key of the job its harvestapi twin (the
 * LINKEDIN_JOB_BOARD raw item with the same source key) is linked to, else
 * null. Reads stored rows only, so a rebuild that links harvestapi's items
 * first gives the same answer.
 */
export async function twinJobKey(
  tx: DatabaseTransaction,
  item: { channel: string; sourceKey: string },
): Promise<string | null> {
  if (!isTrialChannel(item.channel)) return null;
  const [row] = await tx.query(
    tx.raw.sql`SELECT j."jobKey"
      FROM raw_items i
      JOIN normalized_job_sources s ON s."rawItemId" = i.id
      JOIN normalized_jobs j ON j.id = s."jobId"
      WHERE i.channel = ${Channel.LINKEDIN_JOB_BOARD}
        AND i."sourceKey" = ${item.sourceKey}
      LIMIT 1`
      .returnsRow({ jobKey: TEXT })
      .build(),
  );
  return (row?.jobKey as string | undefined) ?? null;
}

/** Source rows of trial-channel items with this LinkedIn id on a job other than `jobId`. */
async function strayTwins(
  tx: DatabaseTransaction,
  sourceKey: string,
  jobId: string,
): Promise<{ id: string; jobId: string; normalizedVersionId: string }[]> {
  const rows = await tx.query(
    tx.raw.sql`SELECT s.id, s."jobId", s."normalizedVersionId"
      FROM raw_items i
      JOIN normalized_job_sources s ON s."rawItemId" = i.id
      WHERE i.channel = ANY(${`{${TRIAL_CHANNELS.join(',')}}`}::text[])
        AND i."sourceKey" = ${sourceKey}
        AND s."jobId" <> ${jobId}::uuid
      ORDER BY i.id`
      .returnsRow({ id: UUID, jobId: UUID, normalizedVersionId: UUID })
      .build(),
  );
  return rows.map((r) => ({
    id: r.id as string,
    jobId: r.jobId as string,
    normalizedVersionId: r.normalizedVersionId as string,
  }));
}

/**
 * The item's old job under its new key, when every source of that job now
 * keys there: a re-key renames the job, so it keeps its id, extraction,
 * processing state and every user's marks. Each other source's key comes from
 * its linked record by the item's own rule (jobKey, then effectiveKey). A
 * trial-channel source follows its harvestapi twin (the linking item or another
 * LINKEDIN_JOB_BOARD source with its LinkedIn id), so it never blocks a rename.
 * A job with a source keyed elsewhere stays as it is. When a concurrent link created
 * the new key first, the rename's unique violation re-runs the link, which then
 * merges into that job.
 */
async function renamed(
  tx: DatabaseTransaction,
  jobId: string,
  linking: { id: string; sourceKey: string },
  key: string,
): Promise<NormalizedJobRow | null> {
  const { orm } = tx;
  const old = await orm.public.NormalizedJob.where({ id: jobId })
    .forNoKeyUpdate()
    .first();
  if (!old) return null;
  const others = await tx.query(
    tx.raw.sql`SELECT i.id, i.channel, i."sourceKey", i."latestVersionId",
        v.record
      FROM normalized_job_sources s
      JOIN normalized_versions v ON v.id = s."normalizedVersionId"
      JOIN raw_items i ON i.id = s."rawItemId"
      WHERE s."jobId" = ${jobId}::uuid AND s."rawItemId" <> ${linking.id}::uuid`
      .returnsRow({
        id: UUID,
        channel: TEXT,
        sourceKey: TEXT,
        latestVersionId: UUID,
        record: JSONB,
      })
      .build(),
  );
  // A trial source keys where its twin does; the twin's own key is checked.
  const twins = new Set([
    linking.sourceKey,
    ...others
      .filter((o) => o.channel === Channel.LINKEDIN_JOB_BOARD)
      .map((o) => o.sourceKey as string),
  ]);
  for (const other of others) {
    if (
      isTrialChannel(other.channel as string) &&
      twins.has(other.sourceKey as string)
    )
      continue;
    if (!other.record) return null;
    const item = {
      id: other.id as string,
      channel: other.channel as Channel,
      sourceKey: other.sourceKey as string,
      latestVersionId: other.latestVersionId as string | null,
    };
    const own = jobKey(
      item.channel,
      item.sourceKey,
      other.record as unknown as NormalizedRecord,
    );
    if ((await effectiveKey(tx, item, own)) !== key) return null;
  }
  await orm.public.NormalizedJob.where({ id: jobId }).updateAll({
    jobKey: key,
  });
  return { ...old, jobKey: key };
}

/** Sets the job_decisions_place_sources trigger's carry mode for the rest of the transaction. */
async function setCarry(tx: DatabaseTransaction, on: boolean): Promise<void> {
  await tx.query(
    tx.raw
      .sql`SELECT set_config('xjobs.carry_place_sources', ${on ? 'on' : ''}::text, true) AS ok`
      .returnsRow({ ok: 'pg/text@1' })
      .build(),
  );
}

/**
 * Runs `fn` in the job_decisions_place_sources trigger's carry mode: a decision
 * written keeps the "placeSources" it is written with (the places its user
 * saw) instead of taking its new job's. Carry mode is off again after, even
 * when `fn` throws.
 */
async function withCarry(
  tx: DatabaseTransaction,
  fn: () => Promise<void>,
): Promise<void> {
  await setCarry(tx, true);
  let failed = false;
  try {
    await fn();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    // After a failed statement the transaction is aborted (the setting ends with it), so
    // the reset may fail too; it must not hide the first error.
    if (failed) await setCarry(tx, false).catch(() => undefined);
    else await setCarry(tx, false);
  }
}

/**
 * Moves every user's decision on a job that merged away to the job it merged
 * into (viewed marks move too, see moveViews). A user with a decision on both
 * keeps one: applied beats dismissed beats expired, otherwise the newer
 * decision wins, and on a tie the target's stays.
 *
 * A decision keeps the places its user saw ("placeSources"), never the target's
 * current ones. A user with a decision on both saw both lists, so the kept one
 * holds both. A decision from before the lists (null) saw `seenRawItemId`, the
 * left job's last source; on the target, the sources linked before it.
 */
async function moveDecisions(
  tx: DatabaseTransaction,
  fromJobId: string,
  toJobId: string,
  seenRawItemId: string,
): Promise<void> {
  await withCarry(tx, async () => {
    // Only "placeSources" changes here, so the trigger (status, reason) does not fire.
    await tx.execute(
      tx.raw.sql`UPDATE public.job_decisions t
      SET "placeSources" = ARRAY(
        SELECT DISTINCT x FROM unnest(
          COALESCE(t."placeSources", ARRAY(
            SELECT s."rawItemId" FROM public.normalized_job_sources s
            WHERE s."jobId" = t."jobId" AND s."linkedAt" <= t."decidedAt"))
          || COALESCE(f."placeSources", ARRAY[${seenRawItemId}::uuid])) x
        ORDER BY x)
      FROM public.job_decisions f
      WHERE f."jobId" = ${fromJobId}::uuid AND t."jobId" = ${toJobId}::uuid
        AND t."userId" = f."userId"`
        .affectedCount()
        .build(),
    );
    await tx.execute(
      tx.raw.sql`WITH moved AS (
        DELETE FROM public.job_decisions WHERE "jobId" = ${fromJobId}::uuid
        RETURNING "userId", status, reason, note, "decidedAt", "matchSnapshot", source,
          COALESCE("placeSources", ARRAY[${seenRawItemId}::uuid]) AS "placeSources"
      )
      INSERT INTO public.job_decisions
        ("userId", "jobId", status, reason, note, "decidedAt", "matchSnapshot", source,
         "placeSources")
      SELECT "userId", ${toJobId}::uuid, status, reason, note, "decidedAt", "matchSnapshot", source,
        "placeSources"
      FROM moved
      ON CONFLICT ("userId", "jobId") DO UPDATE SET
        status = EXCLUDED.status,
        reason = EXCLUDED.reason,
        note = EXCLUDED.note,
        "decidedAt" = EXCLUDED."decidedAt",
        "matchSnapshot" = EXCLUDED."matchSnapshot",
        source = EXCLUDED.source,
        "updatedAt" = now()
      WHERE (CASE EXCLUDED.status WHEN 'applied' THEN 3 WHEN 'dismissed' THEN 2 ELSE 1 END)
          > (CASE job_decisions.status WHEN 'applied' THEN 3 WHEN 'dismissed' THEN 2 ELSE 1 END)
        OR ((CASE EXCLUDED.status WHEN 'applied' THEN 3 WHEN 'dismissed' THEN 2 ELSE 1 END)
          = (CASE job_decisions.status WHEN 'applied' THEN 3 WHEN 'dismissed' THEN 2 ELSE 1 END)
          AND EXCLUDED."decidedAt" > job_decisions."decidedAt")`
        .affectedCount()
        .build(),
    );
  });
}

/**
 * Moves every user's viewed mark on a job that merged away to the job it
 * merged into. A user who viewed both keeps one row, at the earlier time: they
 * first saw the job then.
 */
async function moveViews(
  tx: DatabaseTransaction,
  fromJobId: string,
  toJobId: string,
): Promise<void> {
  await tx.execute(
    tx.raw.sql`WITH moved AS (
        DELETE FROM public.job_views WHERE "jobId" = ${fromJobId}::uuid
        RETURNING "userId", "viewedAt"
      )
      INSERT INTO public.job_views ("userId", "jobId", "viewedAt")
      SELECT "userId", ${toJobId}::uuid, "viewedAt" FROM moved
      ON CONFLICT ("userId", "jobId") DO UPDATE SET
        "viewedAt" = LEAST(job_views."viewedAt", EXCLUDED."viewedAt")`
      .affectedCount()
      .build(),
  );
}

/**
 * A merged job that revives gets a copy of the decisions it held when it
 * merged away (copyViewsBack does the same for viewed marks). They moved with
 * each merge, so they sit on the end of its mergedIntoId chain (followed at
 * most 10 steps, as in webhook_enqueue_match, stopping at a job that isn't
 * merged). Where the user already decided on the revived job, that decision
 * stays.
 */
export async function copyDecisionsBack(
  tx: DatabaseTransaction,
  jobId: string,
): Promise<void> {
  // The copies keep the places their user saw (moveDecisions).
  await withCarry(tx, async () => {
    await tx.execute(
      tx.raw.sql`WITH RECURSIVE chain AS (
        SELECT j.id, j.status, j."mergedIntoId", 0 AS depth
        FROM normalized_jobs j WHERE j.id = ${jobId}::uuid
        UNION ALL
        SELECT n.id, n.status, n."mergedIntoId", chain.depth + 1
        FROM chain JOIN normalized_jobs n ON n.id = chain."mergedIntoId"
        WHERE chain.status = 'merged' AND chain.depth < 10
      ), root AS (
        SELECT id FROM chain WHERE depth > 0 ORDER BY depth DESC LIMIT 1
      )
      INSERT INTO job_decisions
        ("userId", "jobId", status, reason, note, "decidedAt", "matchSnapshot", source,
         "placeSources")
      SELECT d."userId", ${jobId}::uuid, d.status, d.reason, d.note, d."decidedAt", d."matchSnapshot", d.source,
        d."placeSources"
      FROM job_decisions d JOIN root ON d."jobId" = root.id
      ON CONFLICT DO NOTHING`
        .affectedCount()
        .build(),
    );
  });
}

/**
 * A merged job that revives gets a copy of the viewed marks it held when it
 * merged away, taken from the end of its mergedIntoId chain as in
 * copyDecisionsBack. Where the user already viewed the revived job, that mark
 * stays.
 */
export async function copyViewsBack(
  tx: DatabaseTransaction,
  jobId: string,
): Promise<void> {
  await tx.execute(
    tx.raw.sql`WITH RECURSIVE chain AS (
        SELECT j.id, j.status, j."mergedIntoId", 0 AS depth
        FROM normalized_jobs j WHERE j.id = ${jobId}::uuid
        UNION ALL
        SELECT n.id, n.status, n."mergedIntoId", chain.depth + 1
        FROM chain JOIN normalized_jobs n ON n.id = chain."mergedIntoId"
        WHERE chain.status = 'merged' AND chain.depth < 10
      ), root AS (
        SELECT id FROM chain WHERE depth > 0 ORDER BY depth DESC LIMIT 1
      )
      INSERT INTO job_views ("userId", "jobId", "viewedAt")
      SELECT v."userId", ${jobId}::uuid, v."viewedAt"
      FROM job_views v JOIN root ON v."jobId" = root.id
      ON CONFLICT DO NOTHING`
      .affectedCount()
      .build(),
  );
}

/**
 * The key the item links under. A scrape can drop a field the item had (a
 * LinkedIn rescrape with no apply URL), so a raw item never falls back from a
 * key naming the posting to its own id: when the latest version only yields a
 * fallback key, the most recent version with a posting key wins. Derived from
 * stored versions only, so a rebuild gives the same answer.
 */
export async function effectiveKey(
  tx: DatabaseTransaction,
  item: {
    id: string;
    channel: string;
    sourceKey: string;
    latestVersionId: string | null;
  },
  latestKey: string,
): Promise<string> {
  // A post's key is never a posting key, so an earlier version never wins.
  if (isStrongJobKey(latestKey) || item.channel === Channel.LINKEDIN_POSTS)
    return latestKey;
  const versions = await tx.orm.public.RawItemVersion.where({
    rawItemId: item.id,
  })
    .orderBy((row) => row.lastSeenAt.desc())
    .orderBy((row) => row.createdAt.desc())
    .all();
  for (const raw of versions) {
    if (raw.id === item.latestVersionId) continue;
    const earlier = await normalizedVersion(tx, {
      latestVersionId: raw.id,
      channel: item.channel as Channel,
      sourceKey: item.sourceKey,
    });
    if (earlier.jobKey && isStrongJobKey(earlier.jobKey)) return earlier.jobKey;
  }
  return latestKey;
}

/**
 * Moves one source row from its job to `toJobId`, then settles the job it
 * left: re-merged when other sources remain, else merged into `toJobId` with
 * every user's decisions and views (its matches are deleted, and a post job's
 * role jobs are archived), and `mergeReason` recorded (null for a key merge,
 * 'fold' for the role fold).
 * Returns the left job's processing state when it was `pending`, for the
 * caller to carry over; the target is not re-merged here.
 */
export async function leaveJob(
  tx: DatabaseTransaction,
  input: {
    link: { id: string; jobId: string };
    toJobId: string;
    normalizedVersionId: string;
    linkedAt: Date;
    mergeReason?: 'fold';
  },
): Promise<ProcessingState | null> {
  const { orm } = tx;
  const old = found(
    await orm.public.NormalizedJob.where({ id: input.link.jobId })
      .forNoKeyUpdate()
      .first(),
    'previous job',
  );
  await orm.public.NormalizedJobSource.where({ id: input.link.id }).updateAll({
    jobId: input.toJobId,
    normalizedVersionId: input.normalizedVersionId,
    linkedAt: input.linkedAt,
  });
  const left = await orm.public.NormalizedJobSource.where({
    jobId: old.id,
  }).all();
  if (left.length > 0) {
    await remerge(tx, old.id);
    return null;
  }
  await orm.public.NormalizedJob.where({ id: old.id }).updateAll({
    status: 'merged',
    mergedIntoId: input.toJobId,
    mergeReason: input.mergeReason ?? null,
    ...(old.processingStatus === 'pending'
      ? processingColumns({ status: null, reason: null, requestedAt: null })
      : {}),
  });
  // A merged post job's roles are read again from the job it merged into.
  if (old.kind === 'post') await archivePostRoleJobs(tx, [old.id]);
  const moved = found(
    await orm.public.NormalizedJobSource.where({ id: input.link.id }).first(),
    'moved source',
  );
  await moveDecisions(tx, old.id, input.toJobId, moved.rawItemId);
  await moveViews(tx, old.id, input.toJobId);
  await deleteJobMatches(tx, [old.id]);
  const oldState = processingOf(old);
  return oldState.status === 'pending' ? oldState : null;
}

/**
 * A post whose latest version is now a drop leaves its job: the job re-merges
 * from the sources left, or, with none left, is `archived` for Process with
 * every role job read from it. It keeps `status = 'active'` and its key, so an
 * un-dropped post links back to it.
 */
async function dropPostSource(
  tx: DatabaseTransaction,
  link: { id: string; jobId: string },
): Promise<void> {
  const { orm } = tx;
  await orm.public.NormalizedJob.where({ id: link.jobId })
    .forNoKeyUpdate()
    .first();
  await orm.public.NormalizedJobSource.where({ id: link.id }).deleteAll();
  const left = await orm.public.NormalizedJobSource.where({
    jobId: link.jobId,
  }).all();
  if (left.length > 0) {
    await remerge(tx, link.jobId);
    return;
  }
  // An archived post job keeps no post details, so no reader sees stale ones.
  await orm.public.NormalizedJob.where({ id: link.jobId }).updateAll({
    ...processingColumns({
      status: 'archived',
      reason: null,
      requestedAt: null,
    }),
    postSources: null,
  });
  // Its role jobs go with it, as when Process archives them; status stays 'active'.
  await archivePostRoleJobs(tx, [link.jobId]);
}

/**
 * A post item's next processing state. Like a listing's (`nextProcessing`),
 * except that a share bringing added text to a post job Process already has
 * sends it back as `joined` (the new text may hold the contact or say the
 * role is filled), and a post job with no processing status (made before
 * slice 03) stays so until `db:reprocess -- --null-status`.
 */
function nextPostProcessing(input: {
  record: NormalizedRecord;
  created: boolean;
  /** The item was not linked to this job before this observation. */
  joins: boolean;
  previousLastSeenAt: Date | null;
  observedAt: Date;
  current: ProcessingState;
  rebuild: boolean;
}): ProcessingState {
  if (input.rebuild) return input.current;
  if (!input.created && input.current.status === null) return input.current;
  const post = input.record.post;
  if (
    !input.created &&
    input.joins &&
    post?.original &&
    post.text !== null &&
    input.current.status !== 'archived'
  )
    return {
      status: 'pending',
      reason: 'joined',
      requestedAt: input.observedAt,
    };
  return nextProcessing({ ...input, sightingOnly: false });
}

/**
 * Links a raw item to the job its latest version's job key names, inside the
 * raw item's transaction, and re-merges every job the link touched. A new key
 * with no job renames the item's old job when all its sources key there.
 * Sends the job to Process (`pending`) only when this observation creates it
 * or finds it after `reopenAfterMs` unseen. Idempotent: replaying changes
 * nothing. A post job is sent the same way (Process extracts posts), and
 * again as `joined` when a share brings added text to it (see
 * `nextPostProcessing`); a post that turns invalid leaves its job, archived
 * with its role jobs when it was the last source. A job-board item that turns
 * invalid keeps its link.
 */
export async function linkJob(
  tx: DatabaseTransaction,
  input: LinkJobInput,
): Promise<LinkOutcome> {
  const { orm } = tx;
  // One LinkedIn id links one item at a time, harvestapi's or a trial's, so
  // the twin lookup below and the re-link of trial items never race. Channel
  // and source key never change, so they are read before any lock.
  const head = await orm.public.RawItem.where({ id: input.rawItemId }).first();
  if (head && isLinkedinJobBoard(head.channel))
    await lockLinkedinId(tx, head.sourceKey);
  // The raw item lock serializes every link of this item (ingest and rebuild),
  // and its latest version is read under it, so a link never follows a stale one.
  const item = await orm.public.RawItem.where({ id: input.rawItemId })
    .forNoKeyUpdate()
    .first();
  if (!item?.latestVersionId)
    return { invalid: 'normalize: raw item has no version' };
  const version = await normalizedVersion(tx, {
    latestVersionId: item.latestVersionId,
    channel: item.channel as Channel,
    sourceKey: item.sourceKey,
  });
  const isPost = item.kind === 'post';
  if (version.status !== 'valid' || !version.jobKey || !version.record) {
    if (isPost) {
      const kept = await orm.public.NormalizedJobSource.where({
        rawItemId: input.rawItemId,
      }).first();
      if (kept) await dropPostSource(tx, kept);
    }
    return { invalid: version.reason ?? 'normalize: invalid' };
  }
  const record = version.record as unknown as NormalizedRecord;
  // A trial item joins the job its harvestapi twin is on.
  const key =
    (await twinJobKey(tx, item)) ??
    (await effectiveKey(tx, item, version.jobKey));
  const isBoard = item.channel === Channel.LINKEDIN_JOB_BOARD;

  const link = await orm.public.NormalizedJobSource.where({
    rawItemId: input.rawItemId,
  }).first();
  // Lock order: the LinkedIn id, the raw item, the role-fold blocks (sorted),
  // then job rows. The blocks are locked before any job row, from a plain read
  // of what the link will touch; settleFold locks a block found only later.
  const foldable = item.kind === 'job' && record.kind === 'job';
  const folds = foldable
    ? await lockFoldClosure(tx, {
        blocks: [version.foldBlockKey],
        jobs: await foldSeedJobs(tx, key, link?.jobId ?? null),
      })
    : null;
  let job =
    (await orm.public.NormalizedJob.where({ jobKey: key })
      .forNoKeyUpdate()
      .first()) ?? (link ? await renamed(tx, link.jobId, item, key) : null);
  // A copy folded into another job links straight to the job it folded into
  // while it still folds there; a copy that no longer does revives its own job
  // below, so its sighting never touches the root's processing state.
  if (job?.status === 'merged' && job.mergeReason === 'fold') {
    const root = await foldRoot(tx, job.id, true);
    if (
      root &&
      (await stillFolds(tx, {
        rawItemId: input.rawItemId,
        record,
        key,
        rootId: root.id,
      }))
    )
      job = root;
  }
  const created = !job;
  if (!job)
    job = await orm.public.NormalizedJob.create({
      jobKey: key,
      kind: record.kind,
      status: 'active',
      mergedIntoId: null,
      postingUrl: record.postingUrl,
      closed: record.closed,
      fieldSources: {} as Json,
      firstSeenAt: input.observedAt,
      lastSeenAt: input.observedAt,
      normalizerVersion: NORMALIZER_VERSION,
    });
  else if (job.status === 'merged') {
    // A job whose sources all left gets one back: it is a job again, with a
    // copy of the decisions and views that moved away with it. A folded copy
    // that no longer folds is sent to Process as new, as settleFold sends a
    // job it revives.
    if (job.mergedIntoId) {
      await copyDecisionsBack(tx, job.id);
      await copyViewsBack(tx, job.id);
    }
    const unfolded =
      job.mergeReason === 'fold'
        ? processingColumns({
            status: 'pending',
            reason: 'new',
            requestedAt: input.observedAt,
          })
        : {};
    await orm.public.NormalizedJob.where({ id: job.id }).updateAll({
      status: 'active',
      mergedIntoId: null,
      mergeReason: null,
      ...unfolded,
    });
    if (job.mergeReason === 'fold')
      job = found(
        await orm.public.NormalizedJob.where({ id: job.id }).first(),
        'revived job',
      );
  }
  const before = job;
  // harvestapi's first sighting of this posting: its item was never linked,
  // and the job holds no other LINKEDIN_JOB_BOARD source.
  const firstBoardSource =
    isBoard && !link && (created || !(await hasHarvestSource(tx, job.id)));
  let current = processingOf(before);
  const previousLastSeenAt: Date | null = created ? null : before.lastSeenAt;

  if (!link) {
    await orm.public.NormalizedJobSource.create({
      jobId: job.id,
      rawItemId: input.rawItemId,
      normalizedVersionId: version.id,
      linkedAt: input.observedAt,
    });
  } else if (link.jobId === job.id) {
    if (link.normalizedVersionId !== version.id)
      await orm.public.NormalizedJobSource.where({ id: link.id }).updateAll({
        normalizedVersionId: version.id,
      });
  } else {
    // The item's job key changed: it leaves its old job for this one.
    const carried = await leaveJob(tx, {
      link,
      toJobId: job.id,
      normalizedVersionId: version.id,
      linkedAt: input.observedAt,
    });
    if (carried && current.status !== 'pending') {
      current = carried;
      await orm.public.NormalizedJob.where({ id: job.id }).updateAll(
        processingColumns(carried),
      );
    }
  }

  await remerge(tx, job.id);

  if (isBoard) {
    // Trial items with this LinkedIn id elsewhere follow it here, under the
    // version they are linked with: a trial source adds nothing to a harvestapi
    // job, so its latest version (perhaps unreadable) is never read. A
    // trial-only job left empty merges into this one, with its marks.
    const strays = await strayTwins(tx, item.sourceKey, job.id);
    for (const stray of strays) {
      const carried = await leaveJob(tx, {
        link: stray,
        toJobId: job.id,
        normalizedVersionId: stray.normalizedVersionId,
        linkedAt: input.observedAt,
      });
      if (carried && current.status !== 'pending') {
        current = carried;
        await orm.public.NormalizedJob.where({ id: job.id }).updateAll(
          processingColumns(carried),
        );
      }
    }
    if (strays.length > 0) await remerge(tx, job.id);
  }

  const joined =
    !input.rebuild && firstBoardSource && (await hasTrialSource(tx, job.id));
  const next: ProcessingState = isPost
    ? nextPostProcessing({
        record,
        created,
        joins: link?.jobId !== job.id,
        previousLastSeenAt,
        observedAt: input.observedAt,
        current,
        rebuild: input.rebuild,
      })
    : joined
      ? { status: 'pending', reason: 'joined', requestedAt: input.observedAt }
      : nextProcessing({
          created,
          previousLastSeenAt,
          observedAt: input.observedAt,
          current,
          rebuild: input.rebuild,
          sightingOnly:
            isTrialChannel(item.channel) &&
            (await hasHarvestSource(tx, job.id)),
        });
  const changed = !sameProcessing(next, current);
  if (changed)
    await orm.public.NormalizedJob.where({ id: job.id }).updateAll(
      processingColumns(next),
    );
  if (folds) {
    const settled = await settleFold(
      tx,
      input.rawItemId,
      input.observedAt,
      folds,
    );
    const final = await orm.public.NormalizedJob.where({
      id: settled.jobId,
    }).first();
    const stays = settled.jobId === job.id;
    return {
      jobId: settled.jobId,
      created: stays ? created : settled.created,
      reopened: stays && changed && next.reason === 'reopened',
      pending: final?.processingStatus === 'pending',
    };
  }
  return {
    jobId: job.id,
    created,
    reopened: changed && next.reason === 'reopened',
    pending: (changed ? next : current).status === 'pending',
  };
}

/**
 * The active job at the end of `jobId`'s mergedIntoId chain (at most 10
 * steps, as copyDecisionsBack), locked when `lock`; null when the chain ends
 * on no active job.
 */
export async function foldRoot(
  tx: DatabaseTransaction,
  jobId: string,
  lock: boolean,
): Promise<NormalizedJobRow | null> {
  let id: string | null = jobId;
  for (let depth = 0; id && depth <= 10; depth++) {
    const row: NormalizedJobRow | undefined | null =
      await tx.orm.public.NormalizedJob.where({
        id,
      }).first();
    if (!row) return null;
    if (row.status === 'active')
      return lock
        ? ((await tx.orm.public.NormalizedJob.where({ id: row.id })
            .forNoKeyUpdate()
            .first()) ?? null)
        : row;
    id = row.mergedIntoId;
  }
  return null;
}

/** The jobs a link may touch, by plain reads: the item's job, the key's job and its fold root. */
async function foldSeedJobs(
  tx: DatabaseTransaction,
  key: string,
  linkedJobId: string | null,
): Promise<string[]> {
  const keyed = await tx.orm.public.NormalizedJob.where({
    jobKey: key,
  }).first();
  const root =
    keyed?.status === 'merged' && keyed.mergeReason === 'fold'
      ? await foldRoot(tx, keyed.id, false)
      : null;
  return [linkedJobId, keyed?.id, root?.id].filter(
    (id): id is string => typeof id === 'string',
  );
}
