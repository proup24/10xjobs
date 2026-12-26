import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { publishProfile, seedProfile, seedSkill } from './support/fixtures.js';
import { withCatalog } from './support/pg.js';
import {
  cleanupTestUsers,
  createTestUser,
  type TestUser,
} from './support/test-users.js';

// The users' profiles go with them, and the lines with the profiles.
afterAll(cleanupTestUsers);

/**
 * Blocking an author writes the profile's line from the user's row; saving skills writes it from
 * the profile's row. Each takes its own row first, so with no line there yet one waits for the
 * other's new line. A lock on the profile that the line's foreign key had to wait for would make
 * that a deadlock.
 */
describe('blocking an author and saving skills at once', () => {
  let user: TestUser;
  let profileId: string;

  const linesOf = () =>
    withCatalog(async (client) => {
      const { rows } = await client.query(
        `SELECT kind FROM public.match_requests WHERE target = $1 ORDER BY kind`,
        [profileId],
      );
      return rows.map((r) => r.kind as string);
    });
  const clearLines = () =>
    withCatalog((client) =>
      client.query(`DELETE FROM public.match_requests WHERE target = $1`, [
        profileId,
      ]),
    );

  beforeAll(async () => {
    user = await createTestUser();
    profileId = await seedProfile(user.id);
    await seedSkill(user.id, profileId);
    await publishProfile(profileId);
  });
  beforeEach(clearLines);

  // `then` sends the request; a builder alone waits to be awaited.
  const block = () =>
    user.client
      .from('blocked_authors')
      .insert({
        id: randomUUID(),
        userId: user.id,
        authorKey: `profile:${randomUUID()}`,
      })
      .then(({ error }) => error);
  const saveSkills = () =>
    user.client
      .rpc('replace_profile_skills', {
        p_profile_id: profileId,
        p_skills: [{ technology: 'go', isMain: true }],
      })
      .then(({ error }) => error);

  const blockSql = (client: pg.Client) =>
    client.query(
      `INSERT INTO public.blocked_authors (id, "userId", "authorKey") VALUES ($1, $2, $3)`,
      [randomUUID(), user.id, `profile:${randomUUID()}`],
    );
  const saveSkillsSql = (client: pg.Client) =>
    client.query(`SELECT public.replace_profile_skills($1, $2)`, [
      profileId,
      JSON.stringify([{ technology: 'rust', isMain: true }]),
    ]);

  /** Resolves once a statement waits for a lock the backend holds. */
  async function someoneWaitsFor(pid: number): Promise<void> {
    await withCatalog(async (client) => {
      for (let i = 0; i < 150; i++) {
        const { rowCount } = await client.query(
          `SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY (pg_blocking_pids(pid))`,
          [pid],
        );
        if (rowCount) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('nothing waited for the open transaction');
    });
  }

  /**
   * Runs `first` as the user, starts `second` while that transaction is still open, and commits
   * once `second` waits for it. Returns the error of `second`.
   */
  async function overlap(
    first: (client: pg.Client) => Promise<unknown>,
    second: () => PromiseLike<unknown>,
  ): Promise<unknown> {
    let pending: Promise<unknown> | undefined;
    // PostgREST cannot hold a transaction open, so this side sets the same role and claims.
    await withCatalog(async (client) => {
      const { rows } = await client.query(`SELECT pg_backend_pid() AS pid`);
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)`,
        [JSON.stringify({ sub: user.id, role: 'authenticated' })],
      );
      await first(client);
      pending = Promise.resolve(second());
      await someoneWaitsFor(rows[0].pid);
      await client.query('COMMIT');
    });
    return pending;
  }

  it('blocking an author, then saving skills', async () => {
    expect(await overlap(blockSql, saveSkills)).toBeNull();
    expect(await linesOf()).toEqual(['profile', 'searches']);
  });

  it('saving skills, then blocking an author', async () => {
    expect(await overlap(saveSkillsSql, block)).toBeNull();
    expect(await linesOf()).toEqual(['profile', 'searches']);
  });

  it('blocking an author while a skill save is between its profile lock and its line', async () => {
    let saving: Promise<unknown> | undefined;
    await withCatalog(async (client) => {
      const { rows } = await client.query(`SELECT pg_backend_pid() AS pid`);
      await client.query('BEGIN');
      // The save locks the profile, then stops here: it cannot delete these skills yet.
      await client.query(
        `SELECT 1 FROM public.profile_skills WHERE "profileId" = $1 FOR UPDATE`,
        [profileId],
      );
      saving = Promise.resolve(saveSkills());
      await someoneWaitsFor(rows[0].pid);
      // Ends while the save still holds its lock: the new line's foreign key does not wait.
      expect(await block()).toBeNull();
      expect(await linesOf()).toEqual(['profile']);
      await client.query('COMMIT');
    });
    expect(await saving).toBeNull();
    expect(await linesOf()).toEqual(['profile', 'searches']);
  });

  it('20 rounds of both at once', { timeout: 60_000 }, async () => {
    let retries = 5;
    for (let round = 0; round < 20; ) {
      await clearLines();
      const errors = await Promise.all([block(), saveSkills()]);
      // Another spec may be altering a table right now (stack-skills does): that deadlock waits
      // for a whole table, never for a row, and says nothing about these two.
      if (
        retries > 0 &&
        errors.some((e) => e && /waits for \w+ on relation/.test(e.details))
      ) {
        retries--;
        continue;
      }
      // A deadlock of the two would be error 40P01 on one of them.
      expect(errors).toEqual([null, null]);
      expect(await linesOf()).toEqual(['profile', 'searches']);
      round++;
    }
  });
});
