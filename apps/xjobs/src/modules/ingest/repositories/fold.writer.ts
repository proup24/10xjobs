import { Logger } from '@nestjs/common';
import { Channel, isTrialChannel } from 'src/common/enums';
import type { NormalizedJobRow } from 'src/database';
import type { DatabaseTransaction } from '@xjobs/database';
import {
  isStrongJobKey,
  NORMALIZER_VERSION,
  type NormalizedRecord,
  type ProcessingState,
} from '../normalize';
import { foldBlockKey, foldComponents } from '../normalize/role-fold';
import {
  copyDecisionsBack,
  copyViewsBack,
  effectiveKey,
  leaveJob,
  processingColumns,
  remerge,
} from './jobs.writer';

/**
 * Past this many sources a block is not folded at all: a partial block would
 * give a different answer (role-fold.ts), so it is never folded in part.
 */
export const FOLD_SOURCE_CAP = 500;

const logger = new Logger('RoleFold');

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';
const JSONB = 'pg/jsonb@1';
const TIMESTAMP = 'pg/timestamptz-date@1';

/** The fold block keys this transaction holds. */
export type FoldLocks = Set<string>;

/** One linked source of a listing job in the fold closure. */
interface FoldRow {
  linkId: string;
  rawItemId: string;
  jobId: string;
  normalizedVersionId: string;
  record: NormalizedRecord | null;
  /** The linked version's own job key. */
  versionKey: string | null;
  channel: string;
  sourceKey: string;
  latestVersionId: string | null;
  firstSeenAt: Date;
}

/** `map.get(key)`, which the caller knows is set. */
function must<K, V>(map: Map<K, V>, key: K): V {
  const value = map.get(key);
  if (value === undefined) throw new Error(`role fold: missing ${String(key)}`);
  return value;
}

const arrayLiteral = (values: Iterable<string>): string =>
  `{${[...values].join(',')}}`;

/**
 * A deadlock on a fold block lock settleFold took late (after linkJob locked
 * job rows). It keeps the database error as its cause, so the transaction is
 * still retried; the retry logs the block (see logFoldRetry).
 */
export class FoldLateLockDeadlock extends Error {
  constructor(
    readonly blockKey: string,
    readonly rawItemId: string,
    cause: unknown,
  ) {
    super(`role fold: deadlock on the late lock of block ${blockKey}`, {
      cause,
    });
    this.name = 'FoldLateLockDeadlock';
  }
}

function isDeadlock(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 10 && current; depth++) {
    if (typeof current !== 'object') return false;
    if ((current as { sqlState?: unknown }).sqlState === '40P01') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Logs a retried transaction that lost a late fold block lock to a deadlock,
 * with the block key and the attempt that failed, so rollout contention shows.
 */
export function logFoldRetry(error: unknown, attempt: number): void {
  let current: unknown = error;
  for (let depth = 0; depth < 10 && current; depth++) {
    if (current instanceof FoldLateLockDeadlock) {
      logger.warn(
        `item ${current.rawItemId}: deadlock on the late lock of fold block ${current.blockKey} (attempt ${attempt + 1}); retrying`,
      );
      return;
    }
    if (typeof current !== 'object') return;
    current = (current as { cause?: unknown }).cause;
  }
}

/**
 * Takes each fold block's advisory lock not yet held, in sorted order; returns
 * whether any was new. With `lateFor` (the item settleFold settles), a
 * deadlock is rethrown as FoldLateLockDeadlock.
 */
async function lockBlocks(
  tx: DatabaseTransaction,
  keys: Iterable<string>,
  held: FoldLocks,
  lateFor?: string,
): Promise<boolean> {
  const fresh = [...new Set(keys)].filter((k) => !held.has(k)).sort();
  for (const key of fresh) {
    try {
      await tx.query(
        tx.raw
          .sql`SELECT pg_advisory_xact_lock(hashtextextended(${'fold:' + key}::text, 0))::text AS locked`
          .returnsRow({ locked: TEXT })
          .build(),
      );
    } catch (error) {
      if (lateFor !== undefined && isDeadlock(error))
        throw new FoldLateLockDeadlock(key, lateFor, error);
      throw error;
    }
    held.add(key);
  }
  return fresh.length > 0;
}

/**
 * The fold closure of some blocks and jobs, by plain reads: every listing
 * source whose linked version is in one of the blocks or that sits on one of
 * the jobs, then the blocks and jobs of those, until nothing new joins. A
 * source's block is computed from its record, so a source linked under an
 * older normalizer version still brings its block. Null past FOLD_SOURCE_CAP.
 */
async function gather(
  tx: DatabaseTransaction,
  seeds: { blocks: Iterable<string>; jobs: Iterable<string> },
): Promise<{ rows: FoldRow[]; blocks: Set<string> } | null> {
  const blocks = new Set(seeds.blocks);
  const jobs = new Set(seeds.jobs);
  for (;;) {
    // Two indexed branches (a source of a block version through its raw item;
    // a source by its job) rather than one OR across the join.
    const found = await tx.query(
      tx.raw.sql`WITH picked AS (
          SELECT s.id
            FROM normalized_versions v
            JOIN raw_item_versions rv ON rv.id = v."rawVersionId"
            JOIN normalized_job_sources s
              ON s."rawItemId" = rv."rawItemId" AND s."normalizedVersionId" = v.id
            WHERE v."foldBlockKey" = ANY(${arrayLiteral(blocks)}::text[])
          UNION
          SELECT s.id FROM normalized_job_sources s
            WHERE s."jobId" = ANY(${arrayLiteral(jobs)}::uuid[])
        )
        SELECT s.id AS "linkId", s."rawItemId", s."jobId", s."normalizedVersionId",
          v.record, v."jobKey" AS "versionKey", i.channel, i."sourceKey",
          i."latestVersionId", i."firstSeenAt"
        FROM picked p
        JOIN normalized_job_sources s ON s.id = p.id
        JOIN normalized_versions v ON v.id = s."normalizedVersionId"
        JOIN normalized_jobs j ON j.id = s."jobId"
        JOIN raw_items i ON i.id = s."rawItemId"
        WHERE j.kind = 'job'
        ORDER BY s."rawItemId"
        LIMIT ${FOLD_SOURCE_CAP + 1}::int`
        .returnsRow({
          linkId: UUID,
          rawItemId: UUID,
          jobId: UUID,
          normalizedVersionId: UUID,
          record: JSONB,
          versionKey: TEXT,
          channel: TEXT,
          sourceKey: TEXT,
          latestVersionId: UUID,
          firstSeenAt: TIMESTAMP,
        })
        .build(),
    );
    if (found.length > FOLD_SOURCE_CAP) return null;
    const rows = found.map(
      (r): FoldRow => ({
        linkId: r.linkId as string,
        rawItemId: r.rawItemId as string,
        jobId: r.jobId as string,
        normalizedVersionId: r.normalizedVersionId as string,
        record: (r.record as NormalizedRecord | null) ?? null,
        versionKey: (r.versionKey as string | null) ?? null,
        channel: r.channel as string,
        sourceKey: r.sourceKey as string,
        latestVersionId: (r.latestVersionId as string | null) ?? null,
        firstSeenAt: r.firstSeenAt as Date,
      }),
    );
    let grew = false;
    for (const row of rows) {
      const block = row.record ? foldBlockKey(row.record) : null;
      if (block && !blocks.has(block)) {
        blocks.add(block);
        grew = true;
      }
      if (!jobs.has(row.jobId)) {
        jobs.add(row.jobId);
        grew = true;
      }
    }
    if (!grew) return { rows, blocks };
  }
}

/**
 * Locks the fold blocks a link may touch, before the link locks any job row:
 * the closure of `blocks` and `jobs` (see gather). Returns the held set for
 * settleFold.
 */
export async function lockFoldClosure(
  tx: DatabaseTransaction,
  seeds: { blocks: (string | null)[]; jobs: string[] },
): Promise<FoldLocks> {
  const held: FoldLocks = new Set();
  const blocks = seeds.blocks.filter((b): b is string => b !== null);
  const closure = await gather(tx, { blocks, jobs: seeds.jobs });
  await lockBlocks(tx, closure ? closure.blocks : blocks, held);
  return held;
}

async function jobsByKey(
  tx: DatabaseTransaction,
  keys: Iterable<string>,
): Promise<Map<string, NormalizedJobRow>> {
  const list = [...new Set(keys)];
  if (list.length === 0) return new Map();
  const rows = await tx.orm.public.NormalizedJob.where((row) =>
    row.jobKey.in(list),
  ).all();
  return new Map(rows.map((r) => [r.jobKey, r]));
}

const isFoldMerged = (job: NormalizedJobRow | undefined): boolean =>
  job?.status === 'merged' && job.mergeReason === 'fold';

/**
 * The key each source folds under (FoldSource.jobKey): the key of the job it
 * is linked to, except for a copy the fold moved there, whose own key still
 * names its fold-merged job. Only such a copy can split back out; a source
 * joined by its key, its effective key or its harvestapi twin stays with the
 * job it is on.
 */
async function ownKeys(
  tx: DatabaseTransaction,
  rows: FoldRow[],
  jobs: Map<string, NormalizedJobRow>,
): Promise<Map<string, string>> {
  const linkedKey = (row: FoldRow) => must(jobs, row.jobId).jobKey;
  const away = rows.filter(
    (r) => r.versionKey !== null && r.versionKey !== linkedKey(r),
  );
  const byKey = await jobsByKey(
    tx,
    away.map((r) => r.versionKey as string),
  );
  const own = new Map<string, string>();
  for (const row of rows) {
    const linked = linkedKey(row);
    if (!away.includes(row)) {
      own.set(row.rawItemId, linked);
      continue;
    }
    const versionKey = row.versionKey as string;
    const keyed = byKey.get(versionKey);
    if (keyed && keyed.id !== row.jobId && isFoldMerged(keyed)) {
      own.set(row.rawItemId, versionKey);
      continue;
    }
    // A fallback key may stand for an earlier posting key (effectiveKey).
    if (!isStrongJobKey(versionKey) && row.channel !== Channel.LINKEDIN_POSTS) {
      const effective = await effectiveKey(
        tx,
        {
          id: row.rawItemId,
          channel: row.channel,
          sourceKey: row.sourceKey,
          latestVersionId: row.latestVersionId,
        },
        versionKey,
      );
      if (effective !== versionKey) {
        const job = (await jobsByKey(tx, [effective])).get(effective);
        if (job && job.id !== row.jobId && isFoldMerged(job)) {
          own.set(row.rawItemId, effective);
          continue;
        }
      }
    }
    own.set(row.rawItemId, linked);
  }
  // A trial item keys where its harvestapi twin on the same job does.
  for (const row of rows) {
    if (!isTrialChannel(row.channel)) continue;
    const twin = rows.find(
      (r) =>
        r.channel === Channel.LINKEDIN_JOB_BOARD &&
        r.sourceKey === row.sourceKey &&
        r.jobId === row.jobId,
    );
    if (twin) own.set(row.rawItemId, must(own, twin.rawItemId));
  }
  return own;
}

const byFirstSeen = (a: FoldRow, b: FoldRow): number =>
  a.firstSeenAt.getTime() - b.firstSeenAt.getTime() ||
  (a.rawItemId < b.rawItemId ? -1 : a.rawItemId > b.rawItemId ? 1 : 0);

/** The survivor order: a current extraction, then first seen earliest, then the lowest id. */
const bySurvivor = (a: NormalizedJobRow, b: NormalizedJobRow): number =>
  Number(b.currentExtractionId !== null) -
    Number(a.currentExtractionId !== null) ||
  a.firstSeenAt.getTime() - b.firstSeenAt.getTime() ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

type PlaceTimes = { rawItemId: string; firstSeenAt: string };

const placesOf = (job: NormalizedJobRow | undefined): PlaceTimes[] =>
  Array.isArray(job?.places) ? (job.places as PlaceTimes[]) : [];

/** How recent a gained place must be (by its first sighting) to send a skipped job back. */
export const REFOLD_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a prefilter-`skipped` job that gained places in a fold goes back to
 * `pending` (`folded`): it is still open (not closed, not past `expiresAt`, as
 * db:recheck-skips reads it) and a place it gained was first seen within
 * REFOLD_WINDOW_MS of now. So a db:renormalize over old copies sends nothing
 * old to Process; a rebuild's observation time is the item's old last
 * sighting, so the window is read against the clock.
 */
export function refolds(
  after: NormalizedJobRow,
  before: NormalizedJobRow | undefined,
  at: Date,
): boolean {
  if (after.closed) return false;
  if (after.expiresAt && after.expiresAt.getTime() <= at.getTime())
    return false;
  const had = new Set(placesOf(before).map((p) => p.rawItemId));
  return placesOf(after).some(
    (p) =>
      !had.has(p.rawItemId) &&
      at.getTime() - new Date(p.firstSeenAt).getTime() <= REFOLD_WINDOW_MS,
  );
}

/**
 * Whether a folded copy seen again still folds into `rootId`'s group: with its
 * new version's `record` (under its own key `key`), its component in the
 * closure of the record's block and the root holds a source on the root. A
 * closure past FOLD_SOURCE_CAP folds nothing, so the copy stays where it is.
 * Plain reads, under the block locks linkJob took for this closure.
 */
export async function stillFolds(
  tx: DatabaseTransaction,
  input: {
    rawItemId: string;
    record: NormalizedRecord;
    key: string;
    rootId: string;
  },
): Promise<boolean> {
  const block = foldBlockKey(input.record);
  const closure = await gather(tx, {
    blocks: block ? [block] : [],
    jobs: [input.rootId],
  });
  if (!closure) return true;
  const rows = closure.rows.filter((r) => r.rawItemId !== input.rawItemId);
  const jobIds = [...new Set(rows.map((r) => r.jobId))];
  const jobs = new Map(
    jobIds.length === 0
      ? []
      : (
          await tx.orm.public.NormalizedJob.where((row) =>
            row.id.in(jobIds),
          ).all()
        ).map((j) => [j.id, j]),
  );
  const own = await ownKeys(tx, rows, jobs);
  const components = foldComponents([
    ...rows
      .filter((r) => r.record !== null)
      .map((r) => ({
        rawItemId: r.rawItemId,
        jobKey: must(own, r.rawItemId),
        record: r.record as NormalizedRecord,
      })),
    { rawItemId: input.rawItemId, jobKey: input.key, record: input.record },
  ]);
  const mine = components.find((ids) => ids.includes(input.rawItemId)) ?? [];
  const onRoot = new Set(
    rows.filter((r) => r.jobId === input.rootId).map((r) => r.rawItemId),
  );
  return mine.some((id) => onRoot.has(id));
}

/**
 * Whether a fold survivor takes the `pending` state of a job emptied into it:
 * not when it is already pending, nor when the prefilter skipped it (refolds
 * decides that), nor when it has a current extraction and is not archived, so
 * a fold never costs an extra Claude call for a job already read.
 */
export function takesPending(survivor: NormalizedJobRow): boolean {
  const status = survivor.processingStatus;
  if (status === 'pending' || status === 'skipped') return false;
  return survivor.currentExtractionId === null || status === 'archived';
}

/**
 * Settles the role-fold component of a just-linked listing item (spec "Ingest:
 * folding"), under the fold block locks:
 *
 * 1. Gathers the closure of the item's block and job (every source in those
 *    blocks, every source on their jobs, transitively), locking any block not
 *    yet held in sorted order (then reading again). Past FOLD_SOURCE_CAP it
 *    folds nothing.
 * 2. Splits the closure into components with foldComponents, each source keyed
 *    by ownKeys (its linked job's key; a folded copy's own key).
 * 3. Each job holding sources belongs to the component with most of them (on a
 *    tie, the one without the item, then the one holding a source of the
 *    job's own key, then the lowest first id). A component's survivor is the
 *    best job it owns (bySurvivor).
 *    A component that owns none gets the own-key job of its earliest source
 *    whose key job is free: created, or revived with a copy of its decisions
 *    and views; with none free, the earliest source's key job, which another
 *    component owns, gives its key to that component's first folded copy's
 *    merged job (a key swap), so the group's job id stays with the group. That
 *    job is `pending`, reason `new`.
 * 4. Moves every source onto its survivor with leaveJob; a job emptied so is
 *    `merged` with `mergeReason = 'fold'` and its decisions and views move
 *    (applied beats dismissed beats expired). Nothing moves when nothing changed.
 * 5. Re-merges each job that gained a source (leaveJob re-merged those that
 *    lost one); a prefilter-`skipped` job that gained a fresh place goes back
 *    to `pending`, reason `folded` (see refolds).
 *
 * Returns the job the item ends on, and whether this settle created it.
 */
export async function settleFold(
  tx: DatabaseTransaction,
  rawItemId: string,
  observedAt: Date,
  held: FoldLocks = new Set(),
  now: () => Date = () => new Date(),
): Promise<{ jobId: string; created: boolean }> {
  const { orm } = tx;
  const link = await orm.public.NormalizedJobSource.where({
    rawItemId,
  }).first();
  if (!link) throw new Error('role fold: the item is not linked');
  const version = await orm.public.NormalizedVersion.where({
    id: link.normalizedVersionId,
  }).first();
  const seeds = {
    blocks: version?.foldBlockKey ? [version.foldBlockKey] : [],
    jobs: [link.jobId],
  };
  let closure = await gather(tx, seeds);
  while (closure && (await lockBlocks(tx, closure.blocks, held, rawItemId)))
    closure = await gather(tx, seeds);
  if (!closure) {
    logger.warn(
      `item ${rawItemId}: its fold closure has over ${FOLD_SOURCE_CAP} sources; not folded`,
    );
    return { jobId: link.jobId, created: false };
  }
  const { rows } = closure;
  const jobIds = [...new Set(rows.map((r) => r.jobId))].sort();
  // Every job of the closure, locked in id order.
  const jobs = new Map<string, NormalizedJobRow>();
  for (const id of jobIds) {
    const row = await orm.public.NormalizedJob.where({ id })
      .forNoKeyUpdate()
      .first();
    if (row) jobs.set(id, row);
  }
  const own = await ownKeys(tx, rows, jobs);
  const components = foldComponents(
    rows
      .filter((r) => r.record !== null)
      .map((r) => ({
        rawItemId: r.rawItemId,
        jobKey: must(own, r.rawItemId),
        record: r.record as NormalizedRecord,
      })),
  );
  const compOf = new Map<string, number>();
  components.forEach((ids, c) => ids.forEach((id) => compOf.set(id, c)));
  const rowsOf = (c: number) =>
    rows.filter((r) => compOf.get(r.rawItemId) === c);

  // 3. Which component each job belongs to.
  const owner = new Map<string, number>();
  for (const id of jobIds) {
    const counts = new Map<number, number>();
    for (const r of rows)
      if (r.jobId === id && compOf.has(r.rawItemId)) {
        const c = must(compOf, r.rawItemId);
        counts.set(c, (counts.get(c) ?? 0) + 1);
      }
    const jobKey = jobs.get(id)?.jobKey;
    const holdsOwnKey = (c: number) =>
      rows.some(
        (r) =>
          r.jobId === id &&
          compOf.get(r.rawItemId) === c &&
          own.get(r.rawItemId) === jobKey,
      );
    // The item just linked is the copy that changed, so on a tie the job stays
    // with the copies it did not hold.
    const without = (c: number) => Number(compOf.get(rawItemId) !== c);
    const best = [...counts.entries()].sort(
      ([a, na], [b, nb]) =>
        nb - na ||
        without(b) - without(a) ||
        Number(holdsOwnKey(b)) - Number(holdsOwnKey(a)) ||
        a - b,
    )[0];
    if (best) owner.set(id, best[0]);
  }

  const survivors = new Map<number, string>();
  const fresh = new Set<string>();
  let createdForItem = false;
  for (const [c] of components.entries()) {
    const owned = jobIds
      .filter((id) => owner.get(id) === c)
      .map((id) => must(jobs, id))
      .filter((j) => j.status === 'active')
      .sort(bySurvivor);
    if (owned[0]) {
      survivors.set(c, owned[0].id);
      continue;
    }
    const members = rowsOf(c).sort(byFirstSeen);
    const keyed = await jobsByKey(
      tx,
      members.map((m) => must(own, m.rawItemId)),
    );
    let picked: NormalizedJobRow | null = null;
    let createdNow = false;
    for (const member of members) {
      const key = must(own, member.rawItemId);
      const job = keyed.get(key);
      if (!job) {
        picked = await orm.public.NormalizedJob.create({
          jobKey: key,
          kind: 'job',
          status: 'active',
          mergedIntoId: null,
          postingUrl: (member.record as NormalizedRecord).postingUrl,
          closed: (member.record as NormalizedRecord).closed,
          fieldSources: {} as NormalizedJobRow['fieldSources'],
          firstSeenAt: observedAt,
          lastSeenAt: observedAt,
          normalizerVersion: NORMALIZER_VERSION,
        });
        createdNow = true;
        break;
      }
      if (job.status === 'merged') {
        picked = job;
        break;
      }
      // An active key job outside every component (it holds none of the closure's sources).
      if (!owner.has(job.id)) {
        picked = job;
        break;
      }
    }
    if (!picked) {
      const key = must(own, members[0].rawItemId);
      const held = [...jobs.values()].find((job) => job.jobKey === key);
      const group = held ? owner.get(held.id) : undefined;
      if (!held || group === undefined)
        throw new Error(`role fold: no job holds the key ${key}`);
      // The holder's group's folded copies, earliest first: their own keys name fold-merged jobs.
      const copies = rowsOf(group)
        .filter((r) => r.jobId === held.id && own.get(r.rawItemId) !== key)
        .sort(byFirstSeen)
        .map((r) => must(own, r.rawItemId));
      picked = await swapKey(tx, held, key, copies);
    }
    // Only a job this settle created or revived is sent to Process as new; an
    // active key job taken as it is keeps its processing state.
    const revived = picked.status === 'merged';
    if (revived) {
      await copyDecisionsBack(tx, picked.id);
      await copyViewsBack(tx, picked.id);
    }
    if (revived || createdNow)
      await orm.public.NormalizedJob.where({ id: picked.id }).updateAll({
        status: 'active',
        mergedIntoId: null,
        mergeReason: null,
        ...processingColumns({
          status: 'pending',
          reason: 'new',
          requestedAt: observedAt,
        }),
      });
    owner.set(picked.id, c);
    survivors.set(c, picked.id);
    fresh.add(picked.id);
    if (createdNow && compOf.get(rawItemId) === c) createdForItem = true;
  }

  // 4. Moves, in raw item order.
  const gained = new Set<string>();
  const carried = new Map<string, ProcessingState>();
  for (const row of [...rows].sort(byFirstSeen)) {
    const c = compOf.get(row.rawItemId);
    if (c === undefined) continue;
    const target = must(survivors, c);
    if (row.jobId === target) continue;
    const state = await leaveJob(tx, {
      link: { id: row.linkId, jobId: row.jobId },
      toJobId: target,
      normalizedVersionId: row.normalizedVersionId,
      linkedAt: observedAt,
      mergeReason: 'fold',
    });
    gained.add(target);
    if (state && !carried.has(target)) carried.set(target, state);
  }
  // A job emptied while `pending` hands its wait to its survivor when the
  // survivor has no extraction to show for it (see takesPending).
  for (const [id, state] of [...carried.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    if (fresh.has(id)) continue;
    const survivor = await orm.public.NormalizedJob.where({ id }).first();
    if (survivor && takesPending(survivor))
      await orm.public.NormalizedJob.where({ id }).updateAll(
        processingColumns(state),
      );
  }

  // 5. Re-merge and the prefilter's second look.
  for (const id of [...new Set([...gained, ...fresh])].sort()) {
    await remerge(tx, id);
    const after = await orm.public.NormalizedJob.where({ id }).first();
    if (!after || fresh.has(id) || after.processingStatus !== 'skipped')
      continue;
    if (refolds(after, jobs.get(id), now()))
      await orm.public.NormalizedJob.where({ id }).updateAll(
        processingColumns({
          status: 'pending',
          reason: 'folded',
          requestedAt: observedAt,
        }),
      );
  }
  const c = compOf.get(rawItemId);
  return {
    jobId: c === undefined ? link.jobId : must(survivors, c),
    created: createdForItem,
  };
}

/**
 * The key swap of settleFold step 3: `held` (another group's job) carries the
 * key `key` of a component that owns no job. It takes the key of the first of
 * its group's folded `copies` whose key names a fold-merged job, and that
 * merged job takes `key`. Returns the merged job, now under `key`, for
 * reviving. Through a free key, since jobKey is unique.
 */
async function swapKey(
  tx: DatabaseTransaction,
  held: NormalizedJobRow,
  key: string,
  copies: string[],
): Promise<NormalizedJobRow> {
  const merged = await jobsByKey(tx, copies);
  const giver = copies.map((k) => merged.get(k)).find((j) => isFoldMerged(j));
  if (!giver) throw new Error(`role fold: no folded copy to swap ${key} with`);
  const { orm } = tx;
  await orm.public.NormalizedJob.where({ id: giver.id })
    .forNoKeyUpdate()
    .first();
  await orm.public.NormalizedJob.where({ id: held.id }).updateAll({
    jobKey: `fold-swap:${held.id}`,
  });
  await orm.public.NormalizedJob.where({ id: giver.id }).updateAll({
    jobKey: key,
  });
  await orm.public.NormalizedJob.where({ id: held.id }).updateAll({
    jobKey: giver.jobKey,
  });
  held.jobKey = giver.jobKey;
  return { ...giver, jobKey: key };
}
