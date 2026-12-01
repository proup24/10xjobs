import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Channel } from 'src/common/enums';
import {
  DatabaseService,
  isRetryableTransactionError,
  type QuerySearchBuilderRow,
} from 'src/database';
import type { DatabaseTransaction } from '@xjobs/database';
import type {
  QuerySearchRecipe,
  QuerySearchAttachResult,
  QuerySearchReplaceExpected,
  QuerySearchReplaceResult,
  QuerySearchReplaceSkip,
} from '../types';

/**
 * Query search builders are shared recipes, deduplicated by hash across every
 * profile. A profile uses them through association rows; each builder counts
 * its associations and is active while it has at least one.
 */
export abstract class QuerySearchRepository {
  /**
   * Links the profile to the shared builder of each recipe, creating missing
   * builders; each newly linked builder gains one associated profile and is
   * active. Idempotent. Soft-deleted builders are never linked.
   */
  abstract attach(
    profileId: string,
    recipes: QuerySearchRecipe[],
  ): Promise<QuerySearchAttachResult>;
  /**
   * Unlinks every builder from the profile: each loses one associated profile
   * and goes inactive at 0. Returns how many links were removed.
   */
  abstract detach(profileId: string): Promise<number>;
  /** Like `detach`, only for the builders on `channels`; the other links stay. */
  abstract detachChannels(
    profileId: string,
    channels: readonly Channel[],
  ): Promise<number>;
  /**
   * The profile's linked, non-deleted builders, oldest first, optionally for one
   * channel; null when the profile is not this user's.
   */
  abstract list(
    userId: string,
    profileId: string,
    channel?: Channel,
  ): Promise<QuerySearchBuilderRow[] | null>;
  /**
   * Every active, non-deleted builder of one channel, across all profiles,
   * oldest first: what that channel's collection job searches.
   */
  abstract listActive(channel: Channel): Promise<QuerySearchBuilderRow[]>;
  /**
   * Soft-deletes builders of a recipe older than `version` that nothing uses
   * any more (inactive). Returns how many it retired.
   */
  abstract retireOutdated(version: number): Promise<number>;
  /**
   * Swaps the profile's builders for those of `recipes` in one transaction:
   * links the wanted ones, unlinks the rest (a builder the profile keeps is
   * never unlinked), then records `searchesVersion` on the published profile.
   * Skipped, with nothing changed, when the profile is not published or any
   * of its search switches is no longer as in `expected.switches`: the recipes
   * were built from an older read, and the caller retries with a fresh one.
   */
  abstract replace(
    profileId: string,
    recipes: QuerySearchRecipe[],
    expected: QuerySearchReplaceExpected,
  ): Promise<QuerySearchReplaceResult>;
  /**
   * In one transaction, unlinks every builder and deletes the published
   * profile. False, with nothing released, when no published profile matched.
   */
  abstract releaseAndDelete(profileId: string): Promise<boolean>;
  /** Retires a builder: unlinks every profile and deactivates it for good. */
  abstract softDelete(queryId: string): Promise<QuerySearchBuilderRow | null>;
}

/** Thrown inside a swap to roll it back when the profile moved under it. */
class SwapSkipped extends Error {
  constructor(readonly skipped: QuerySearchReplaceSkip) {
    super(`Search swap skipped: ${skipped}`);
  }
}

const MAX_TRANSACTION_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 10;

const UUID = 'pg/uuid@1';
const TEXT = 'pg/text@1';

/**
 * `count` UUIDv7 ids of this millisecond in ascending order, the kind the ORM
 * writes on create (`@onCreate(uuid(7))`). Builders created together share
 * `createdAt` (the transaction's `now()`), so `listActive` breaks the tie by
 * id; handed out in hash order, these ids keep that order the old one-by-one
 * creation gave.
 */
function uuidV7s(count: number): string[] {
  const ms = Date.now();
  const ids: Buffer[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = randomBytes(16);
    bytes.writeUIntBE(ms, 0, 6);
    bytes[6] = 0x70 | (bytes[6] & 0x0f);
    bytes[8] = 0x80 | (bytes[8] & 0x3f);
    ids.push(bytes);
  }
  return ids
    .sort(Buffer.compare)
    .map((bytes) => bytes.toString('hex'))
    .map(
      (hex) =>
        `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
    );
}

@Injectable()
export class PrismaQuerySearchRepository extends QuerySearchRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  /** Re-runs the complete transaction on races, so counters never drift. */
  private async transaction<T>(
    work: (tx: DatabaseTransaction) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.database.db.transaction(work);
      } catch (error) {
        if (
          attempt >= MAX_TRANSACTION_RETRIES ||
          !isRetryableTransactionError(error)
        )
          throw error;
        await new Promise((resolve) =>
          setTimeout(resolve, RETRY_BASE_DELAY_MS * 2 ** attempt),
        );
      }
    }
  }

  /**
   * Adds `sign` times one association per entry of `queryIds` to those
   * builders (an id listed twice moves by two); each stays active only while
   * used and not deleted, and never drops below 0. The rows are locked in id
   * order first, so concurrent calls queue on them in the same order. NO KEY
   * UPDATE, since no key column changes: it does not conflict with the KEY
   * SHARE that another transaction's link insert (its foreign key check)
   * holds on the same builders, which FOR UPDATE would deadlock against.
   */
  private static async adjust(
    tx: DatabaseTransaction,
    queryIds: string[],
    sign: 1 | -1,
  ): Promise<void> {
    if (queryIds.length === 0) return;
    const ids = JSON.stringify(queryIds);
    const locked = await tx.query(
      tx.raw.sql`SELECT id FROM query_search_builder
        WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${ids}::jsonb))
        ORDER BY id
        FOR NO KEY UPDATE`
        .returnsRow({ id: UUID })
        .build(),
    );
    if (locked.length !== new Set(queryIds).size)
      throw new Error('Query search builders vanished while adjusting counts');
    // SET reads the row as it was before this UPDATE, so both columns use the old count.
    await tx.execute(
      tx.raw.sql`UPDATE query_search_builder b SET
          "associatedProfiles" = GREATEST(0, b."associatedProfiles" + ${sign}::int * d.n),
          "isActive" = GREATEST(0, b."associatedProfiles" + ${sign}::int * d.n) > 0 AND NOT b."isDeleted",
          "updatedAt" = now()
        FROM (
          SELECT value::uuid AS id, count(*)::int AS n
          FROM jsonb_array_elements_text(${ids}::jsonb) GROUP BY value
        ) d
        WHERE b.id = d.id`
        .affectedCount()
        .build(),
    );
  }

  attach(
    profileId: string,
    recipes: QuerySearchRecipe[],
  ): Promise<QuerySearchAttachResult> {
    return this.transaction((tx) =>
      PrismaQuerySearchRepository.attachIn(tx, profileId, recipes),
    );
  }

  /**
   * Three statements, plus `adjust`'s two when anything was linked, whatever
   * the number of recipes: insert the missing builders, lock the wanted ones,
   * link the profile to every one that is not deleted and not yet linked,
   * then count the new links on their builders.
   *
   * Builder rows are locked in id order and only FOR NO KEY UPDATE, which the
   * KEY SHARE of other transactions' link inserts does not conflict with, so
   * two profiles' attaches or an attach and a release take turns instead of
   * deadlocking. Should locks still cross, the 40P01 retry in `transaction`
   * re-runs the whole transaction.
   */
  private static async attachIn(
    tx: DatabaseTransaction,
    profileId: string,
    recipes: QuerySearchRecipe[],
  ): Promise<QuerySearchAttachResult> {
    if (recipes.length === 0) return { created: 0, existing: 0 };
    // A stable order keeps concurrent syncs from locking builders crosswise.
    const byHash = new Map<string, QuerySearchRecipe>();
    for (const recipe of recipes)
      if (!byHash.has(recipe.hash)) byHash.set(recipe.hash, recipe);
    const wanted = [...byHash.values()].sort((a, b) =>
      a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0,
    );
    const builderIds = uuidV7s(wanted.length);
    const linkIds = uuidV7s(wanted.length);
    // `position`, `languages` and `experienceLevel` only shape the keyword and are not columns.
    const rows = JSON.stringify(
      wanted.map((recipe, index) => ({
        id: builderIds[index],
        linkId: linkIds[index],
        channel: recipe.channel,
        location: recipe.location,
        experience: recipe.experience,
        technologies: recipe.technologies,
        domain: recipe.domain,
        type: recipe.type,
        keyword: recipe.keyword,
        version: recipe.version,
        params: recipe.params,
        hash: recipe.hash,
      })),
    );

    // A builder another transaction is creating waits for it, then counts as existing.
    const inserted = await tx.query(
      tx.raw.sql`INSERT INTO query_search_builder
          (id, channel, location, experience, technologies, domain, type,
           keyword, version, params, hash, "associatedProfiles", "isActive", "isDeleted")
        SELECT r.id, r.channel, r.location, r.experience, r.technologies,
          r.domain, r.type, r.keyword, r.version, r.params, r.hash, 0, false, false
        FROM jsonb_to_recordset(${rows}::jsonb) AS r(
          id uuid, channel text, location text, experience text, technologies text[],
          domain text, type text, keyword text, version int, params jsonb, hash text)
        ORDER BY r.hash
        ON CONFLICT (hash) DO NOTHING
        RETURNING hash`
        .returnsRow({ hash: TEXT })
        .build(),
    );
    // A recipe listed twice counted as existing the second time; it still does.
    const created = inserted.length;
    const result: QuerySearchAttachResult = {
      created,
      existing: recipes.length - created,
    };

    // Locked before the link insert reads `isDeleted`: a concurrent softDelete
    // (FOR UPDATE) commits first, and the insert then sees the builder deleted.
    await tx.query(
      tx.raw.sql`SELECT b.id FROM query_search_builder b
        WHERE b.hash IN (SELECT r.hash FROM jsonb_to_recordset(${rows}::jsonb) AS r(hash text))
        ORDER BY b.id
        FOR NO KEY UPDATE`
        .returnsRow({ id: UUID })
        .build(),
    );
    // Soft-deleted builders are never linked; a link already there is kept as is.
    const linked = await tx.query(
      tx.raw
        .sql`INSERT INTO profile_query_search_builders (id, "profileId", "queryId")
        SELECT r."linkId", ${profileId}::uuid, b.id
        FROM jsonb_to_recordset(${rows}::jsonb) AS r("linkId" uuid, hash text)
        JOIN query_search_builder b ON b.hash = r.hash
        WHERE NOT b."isDeleted"
        ORDER BY b.id
        ON CONFLICT ("profileId", "queryId") DO NOTHING
        RETURNING "queryId"`
        .returnsRow({ queryId: UUID })
        .build(),
    );
    await PrismaQuerySearchRepository.adjust(
      tx,
      linked.map((row) => row.queryId as string),
      1,
    );
    return result;
  }

  // Same note as `attachIn`: a deadlock here is retried by `transaction`.
  /** Unlinks the profile's builders (all, or those whose hash `keepHashes` lacks); returns how many. */
  private static releaseIn(
    tx: DatabaseTransaction,
    profileId: string,
    keepHashes?: Set<string>,
  ): Promise<number> {
    return PrismaQuerySearchRepository.unlink(tx, profileId, {
      keepHashes: keepHashes ? [...keepHashes] : [],
    });
  }

  /**
   * Deletes the profile's links, except those to a builder whose hash is in
   * `keepHashes` and, given `channels`, those to a builder on another
   * channel; takes one association off each builder whose link this call
   * removed and returns how many it removed. The links are locked in
   * `queryId` order first; one another transaction already deleted (an
   * overlapping detach or swap) is waited for, then skipped, so it is not
   * counted twice. One statement, plus `adjust`'s two when any was removed.
   */
  private static async unlink(
    tx: DatabaseTransaction,
    profileId: string,
    which: { keepHashes?: readonly string[]; channels?: readonly Channel[] },
  ): Promise<number> {
    const keep = JSON.stringify(which.keepHashes ?? []);
    const anyChannel = which.channels === undefined;
    const channels = JSON.stringify(which.channels ?? []);
    const removed = await tx.query(
      tx.raw.sql`DELETE FROM profile_query_search_builders
        WHERE id IN (
          SELECT l.id FROM profile_query_search_builders l
          JOIN query_search_builder b ON b.id = l."queryId"
          WHERE l."profileId" = ${profileId}::uuid
            AND NOT (b.hash IN (SELECT jsonb_array_elements_text(${keep}::jsonb)))
            AND (${anyChannel}::boolean
              OR b.channel IN (SELECT jsonb_array_elements_text(${channels}::jsonb)))
          ORDER BY l."queryId"
          FOR UPDATE OF l)
        RETURNING "queryId"`
        .returnsRow({ queryId: UUID })
        .build(),
    );
    await PrismaQuerySearchRepository.adjust(
      tx,
      removed.map((row) => row.queryId as string),
      -1,
    );
    return removed.length;
  }

  /**
   * The published profile, locked for a swap; null when none is published.
   * FOR KEY SHARE blocks a DELETE and FOR UPDATE (`releaseAndDelete`, the
   * web's draft delete), so a deleted profile never gains links that its
   * cascade would drop without `adjust`. It blocks no FOR NO KEY UPDATE: a
   * user's PATCH, `replace_profile_skills` and `set_profile_resume` (both lock
   * FOR NO KEY UPDATE) and the `profile_skills` trigger's "matchVersion"
   * write go through while a long swap runs. Nor does it block another
   * swap's KEY SHARE; `replace` serializes swaps with an advisory lock.
   */
  private static lockForSwap(tx: DatabaseTransaction, profileId: string) {
    return tx.orm.public.Profile.where({ id: profileId, state: 'published' })
      .forKeyShare()
      .first();
  }

  replace(
    profileId: string,
    recipes: QuerySearchRecipe[],
    expected: QuerySearchReplaceExpected,
  ): Promise<QuerySearchReplaceResult> {
    const nothing = { created: 0, existing: 0, released: 0 };
    const wanted = new Set(recipes.map((recipe) => recipe.hash));
    return this.transaction<QuerySearchReplaceResult>(async (tx) => {
      // Lock the profile first: a draft or missing profile must never gain
      // links, since deleting it would skip `adjust` (see `lockForSwap`).
      const profile = await PrismaQuerySearchRepository.lockForSwap(
        tx,
        profileId,
      );
      if (!profile) return { ...nothing, skipped: 'not_published' };
      // KEY SHARE does not exclude another swap of this profile (a sync tick
      // and db:regenerate, or two ticks): two swaps reading and writing the
      // same links at once leave a mix of both recipe sets. This lock makes
      // them take turns, released at commit; edits never take it, so they
      // stay unblocked. The second swap reads the links after the first one
      // commits, and its final write still checks the flag.
      await tx.execute(
        tx.raw
          .sql`SELECT pg_advisory_xact_lock(hashtextextended(${profileId}::text, 0))`
          .affectedCount()
          .build(),
      );
      // The switch path writes a flag before it attaches or detaches that
      // switch's builders: any flag that moved since the caller's read means
      // its recipes are stale, so change nothing. A cheap short-cut; the final
      // write below is the check that counts.
      if (
        profile.boardSearch !== expected.switches.boardSearch ||
        profile.postSearch !== expected.switches.postSearch ||
        profile.indeedSearch !== expected.switches.indeedSearch
      )
        return { ...nothing, skipped: 'switch_changed' };
      const attached = await PrismaQuerySearchRepository.attachIn(
        tx,
        profileId,
        recipes,
      );
      const released = await PrismaQuerySearchRepository.releaseIn(
        tx,
        profileId,
        wanted,
      );
      // KEY SHARE lets edits land during the swap, so the version is written
      // only while the profile still has every `expected` flag; otherwise the
      // whole swap rolls back and the next tick retries with fresh recipes.
      // This UPDATE then holds the row until commit, so a switch writing its
      // flag after it waits, and attaches or detaches its builders after the
      // swap: the race stays closed both ways. Every switch column of
      // `SEARCH_SWITCHES` is compared here and in the short-cut above.
      const { affectedRows } = await tx.execute(
        tx.raw
          .sql`UPDATE profiles SET "searchesVersion" = ${expected.searchesVersion} WHERE id = ${profileId}::uuid AND state = 'published' AND "boardSearch" = ${expected.switches.boardSearch} AND "postSearch" = ${expected.switches.postSearch} AND "indeedSearch" = ${expected.switches.indeedSearch}`
          .affectedCount()
          .build(),
      );
      // Only a flag can make this 0: users cannot write `state`, nothing in
      // the engine unpublishes, and KEY SHARE holds off a DELETE.
      if (affectedRows === 0) throw new SwapSkipped('switch_changed');
      return { ...attached, released, skipped: null };
    }).catch((error: unknown) => {
      // The sentinel has no SQLSTATE, so `transaction` never retries it.
      if (error instanceof SwapSkipped)
        return { ...nothing, skipped: error.skipped };
      throw error;
    });
  }

  releaseAndDelete(profileId: string): Promise<boolean> {
    return this.transaction(async (tx) => {
      // FOR UPDATE waits for a running swap's KEY SHARE (see `lockForSwap`)
      // and then finds what the swap committed.
      const profile = await tx.orm.public.Profile.where({
        id: profileId,
        state: 'published',
      })
        .forUpdate()
        .first();
      if (!profile) return false;
      // A match job inserting a decision for this profile meanwhile can hit a
      // 23503 foreign key error; that job retries and finds the profile gone.
      await PrismaQuerySearchRepository.releaseIn(tx, profileId);
      // The row is locked and published, so this deletes exactly it.
      await tx.orm.public.Profile.where({ id: profileId }).deleteAll();
      return true;
    });
  }

  detach(profileId: string): Promise<number> {
    return this.transaction((tx) =>
      PrismaQuerySearchRepository.releaseIn(tx, profileId),
    );
  }

  detachChannels(
    profileId: string,
    channels: readonly Channel[],
  ): Promise<number> {
    if (channels.length === 0) return Promise.resolve(0);
    return this.transaction((tx) =>
      PrismaQuerySearchRepository.unlink(tx, profileId, { channels }),
    );
  }

  async list(
    userId: string,
    profileId: string,
    channel?: Channel,
  ): Promise<QuerySearchBuilderRow[] | null> {
    const orm = this.database.db.orm.public;
    const profile = await orm.Profile.where({ id: profileId, userId }).first();
    if (!profile) return null;
    const links = await orm.ProfileQuerySearchBuilder.where({
      profileId,
    }).all();
    if (links.length === 0) return [];
    const ids = links.map((link) => link.queryId);
    const builders = orm.QuerySearchBuilder.where(
      channel ? { channel, isDeleted: false } : { isDeleted: false },
    ).where((row) => row.id.in(ids));
    return await builders.orderBy((row) => row.createdAt.asc()).all();
  }

  async listActive(channel: Channel): Promise<QuerySearchBuilderRow[]> {
    return await this.database.db.orm.public.QuerySearchBuilder.where({
      channel,
      isActive: true,
      isDeleted: false,
    })
      .orderBy((row) => row.createdAt.asc())
      .orderBy((row) => row.id.asc())
      .all();
  }

  retireOutdated(version: number): Promise<number> {
    return this.database.db.orm.public.QuerySearchBuilder.where({
      isActive: false,
      isDeleted: false,
    })
      .where((row) => row.version.lt(version))
      .updateAndCount({ isDeleted: true });
  }

  softDelete(queryId: string): Promise<QuerySearchBuilderRow | null> {
    return this.transaction(async (tx) => {
      const orm = tx.orm.public;
      const builder = await orm.QuerySearchBuilder.where({ id: queryId })
        .forUpdate()
        .first();
      if (!builder) return null;
      await orm.ProfileQuerySearchBuilder.where({ queryId }).deleteAll();
      return orm.QuerySearchBuilder.where({ id: queryId }).update({
        isDeleted: true,
        isActive: false,
        associatedProfiles: 0,
      });
    });
  }
}
