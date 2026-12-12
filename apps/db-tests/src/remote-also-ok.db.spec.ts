import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import { withCatalog } from './support/pg.js';
import {
  blockAuthor,
  seedProfile,
  seedWorkAuthorization,
} from './support/fixtures.js';
import {
  cleanupTestUsers,
  createTestUser,
  type TestUser,
} from './support/test-users.js';

afterAll(cleanupTestUsers);

const MIGRATION = join(
  import.meta.dirname,
  '../../../libs/database/src/migrations/app/20261212T0050_remote_also_ok/ops.json',
);

/** The data move's SQL, read from the migration so the test runs what ships. */
function dataMoveSql(): string {
  const ops = JSON.parse(readFileSync(MIGRATION, 'utf8')) as {
    id: string;
    execute: { sql: string }[];
  }[];
  const op = ops.find((o) => o.id === 'data.remote_also_ok_move');
  if (!op) throw new Error('data move op not found');
  return op.execute[0].sql;
}

const region = (code: string) => ({ kind: 'region', code });
const country = (code: string) => ({ kind: 'country', code });

describe('remoteAlsoOk', () => {
  let a: TestUser;
  let profileId: string;
  let bengaluru: string;

  const update = (row: Record<string, unknown>) =>
    a.client.from('profiles').update(row).eq('id', profileId);

  const matchVersion = async (): Promise<number> => {
    const { data, error } = await admin()
      .from('profiles')
      .select('matchVersion')
      .eq('id', profileId)
      .single();
    expect(error).toBeNull();
    return (data as { matchVersion: number }).matchVersion;
  };

  beforeAll(async () => {
    a = await createTestUser();
    profileId = await seedProfile(a.id, {
      locations: { remote: [], hybrid: [], onsite: [country('MA')] },
    });
    const city = await admin()
      .from('cities')
      .select('id')
      .eq('countryCode', 'IN')
      .eq('status', 'approved')
      .limit(1)
      .single();
    expect(city.error).toBeNull();
    bengaluru = (city.data as { id: string }).id;
  });

  it('migrates remote into remoteAlsoOk', async () => {
    const remote = [
      country('MA'),
      region('EU'),
      { kind: 'city', id: bengaluru },
      country('US'),
    ];
    await withCatalog(async (db) => {
      await db.query('BEGIN');
      try {
        // Back to the pre-migration shape, inside a transaction that is rolled back.
        await db.query(
          `ALTER TABLE public.profiles DROP CONSTRAINT profiles_locations_remote_empty_9754ea11`,
        );
        await db.query(
          `UPDATE public.users SET "residenceCountry" = 'MA' WHERE id = $1`,
          [a.id],
        );
        await db.query(
          `UPDATE public.profiles SET locations = jsonb_set(locations, '{remote}', $2::jsonb) WHERE id = $1`,
          [profileId, JSON.stringify(remote)],
        );
        await db.query(dataMoveSql());
        const { rows } = await db.query(
          `SELECT "remoteAlsoOk", locations FROM public.profiles WHERE id = $1`,
          [profileId],
        );
        expect(rows[0].remoteAlsoOk).toEqual([
          region('EU'),
          country('IN'),
          country('US'),
        ]);
        expect(rows[0].locations.remote).toEqual([]);
        // The other arrangements are untouched.
        expect(rows[0].locations.onsite).toEqual([country('MA')]);
      } finally {
        await db.query('ROLLBACK');
      }
    });
  });

  it('the data move keeps clearance and region codes, collapses duplicates, drops work countries, bumps every profile once', async () => {
    const other = await seedProfile(a.id, {
      locations: { remote: [], hybrid: [], onsite: [country('FR')] },
    });
    const remote = [
      country('DE'),
      country('FR'),
      region('MENA'),
      country('US'),
      { kind: 'city', id: bengaluru },
      region('EU'),
      country('IN'),
    ];
    await withCatalog(async (db) => {
      await db.query('BEGIN');
      try {
        await db.query(
          `ALTER TABLE public.profiles DROP CONSTRAINT profiles_locations_remote_empty_9754ea11`,
        );
        // Residence MA; DE and EU work places; clearance for FR (not a work place).
        await db.query(
          `UPDATE public.users SET "residenceCountry" = 'MA' WHERE id = $1`,
          [a.id],
        );
        await db.query(
          `INSERT INTO public.work_authorizations (id, "userId", kind, place)
           VALUES (gen_random_uuid(), $1, 'work-permit', 'DE'),
                  (gen_random_uuid(), $1, 'residency', 'EU'),
                  (gen_random_uuid(), $1, 'clearance', 'FR')`,
          [a.id],
        );
        await db.query(
          `UPDATE public.profiles SET locations = jsonb_set(locations, '{remote}', $2::jsonb) WHERE id = $1`,
          [profileId, JSON.stringify(remote)],
        );
        const before = await db.query(
          `SELECT id, "matchVersion" FROM public.profiles WHERE id = ANY($1)`,
          [[profileId, other]],
        );
        await db.query(dataMoveSql());
        const { rows } = await db.query(
          `SELECT id, "remoteAlsoOk", "matchVersion" FROM public.profiles WHERE id = ANY($1)`,
          [[profileId, other]],
        );
        const row = (id: string, list: typeof rows) =>
          list.find((r) => r.id === id);
        // Country DE (work permit) is dropped; FR (clearance), region MENA and region EU (same code as
        // a work place, but a region) stay; the city and the country IN collapse to one.
        expect(row(profileId, rows)?.remoteAlsoOk).toEqual([
          country('FR'),
          region('MENA'),
          country('US'),
          country('IN'),
          region('EU'),
        ]);
        expect(row(other, rows)?.remoteAlsoOk).toEqual([]);
        for (const id of [profileId, other]) {
          expect(row(id, rows)?.matchVersion).toBe(
            (row(id, before.rows)?.matchVersion as number) + 1,
          );
        }
      } finally {
        await db.query('ROLLBACK');
      }
    });
  });

  it('refuses a city in remoteAlsoOk', async () => {
    const { error } = await update({
      remoteAlsoOk: [{ kind: 'city', id: bengaluru }],
    });
    expect(error?.message).toMatch(/only a region or a country/);
  });

  it('refuses a non-empty locations.remote', async () => {
    const { error } = await update({
      locations: { remote: [country('FR')], hybrid: [], onsite: [] },
    });
    expect(error?.message).toMatch(/profiles_locations_remote_empty/);
  });

  it('accepts regions and countries, and refuses an unknown code', async () => {
    const ok = await update({ remoteAlsoOk: [region('EU'), country('US')] });
    expect(ok.error).toBeNull();
    const bad = await update({ remoteAlsoOk: [country('ZZ')] });
    expect(bad.error?.message).toMatch(/not an approved countries code/);
  });

  it('bumps matchVersion when remoteAlsoOk changes', async () => {
    const before = await matchVersion();
    const { error } = await update({ remoteAlsoOk: [region('MENA')] });
    expect(error).toBeNull();
    expect(await matchVersion()).toBe(before + 1);
  });

  it('accepts a profile with no places at all', async () => {
    const { error } = await update({
      locations: { remote: [], hybrid: [], onsite: [] },
      remoteAlsoOk: [],
    });
    expect(error).toBeNull();
  });

  it("a blocked-author insert does not bump the user's profiles' matchVersion", async () => {
    const before = await matchVersion();
    await blockAuthor(a.id, `profile:remote-also-ok-${Date.now()}`);
    expect(await matchVersion()).toBe(before);
  });

  it("an authorization insert bumps the user's profiles' matchVersion", async () => {
    const before = await matchVersion();
    await seedWorkAuthorization(a.id, 'work-permit', 'FR');
    expect(await matchVersion()).toBe(before + 1);
  });
});
