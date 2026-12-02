import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import { withCatalog } from './support/pg.js';
import {
  cleanupDetailedJobs,
  publishProfile,
  seedDetailedJob,
  seedLinkedRole,
  seedProfile,
  seedSkill,
} from './support/fixtures.js';
import {
  cleanupTestUsers,
  createTestUser,
  type TestUser,
} from './support/test-users.js';

// Jobs first, then the users.
afterAll(async () => {
  await cleanupDetailedJobs();
  await cleanupTestUsers();
});

const PAST = '2020-01-01T00:00:00.000Z';
const DAY = 24 * 60 * 60 * 1000;
const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

type Switches = {
  boardSearch: boolean;
  postSearch: boolean;
  indeedSearch: boolean;
  boardSearchOnAt: string | null;
  postSearchOnAt: string | null;
  indeedSearchOnAt: string | null;
  publishedAt: string | null;
  matchVersion: number;
};

const read = async (id: string): Promise<Switches> => {
  const { data, error } = await admin()
    .from('profiles')
    .select(
      'boardSearch, postSearch, indeedSearch, boardSearchOnAt, postSearchOnAt, indeedSearchOnAt, publishedAt, matchVersion',
    )
    .eq('id', id)
    .single();
  if (error) throw new Error(error.message);
  return data as Switches;
};

const write = async (id: string, row: Record<string, unknown>) => {
  const { error } = await admin().from('profiles').update(row).eq('id', id);
  if (error) throw new Error(error.message);
};

const near = (value: string | null, expected: number, withinMs = 5000) => {
  expect(value).not.toBeNull();
  expect(Math.abs(new Date(value as string).getTime() - expected)).toBeLessThan(
    withinMs,
  );
};

/** Moves the first sighting of the job's raw items of one channel. */
const firstSeen = (jobId: string, channel: string, when: string) =>
  withCatalog((c) =>
    c.query(
      `UPDATE public.raw_items r
          SET "firstSeenAt" = $3, "lastSeenAt" = greatest(r."lastSeenAt", $3)
         FROM public.normalized_job_sources s
        WHERE s."rawItemId" = r.id AND s."jobId" = $1 AND r.channel = $2`,
      [jobId, channel, when],
    ),
  );

const call =
  (fn: 'profile_sees_job' | 'profile_job_may_act') =>
  async (profileId: string, jobId: string): Promise<boolean | null> =>
    withCatalog(async (c) => {
      const { rows } = await c.query<{ v: boolean | null }>(
        `SELECT public.${fn}($1, $2) AS v`,
        [profileId, jobId],
      );
      return rows[0].v;
    });
const sees = call('profile_sees_job');
const mayAct = call('profile_job_may_act');

describe('channel switches', () => {
  let user: TestUser;

  const published = async (overrides: Record<string, unknown> = {}) => {
    const id = await seedProfile(user.id, overrides);
    await seedSkill(user.id, id);
    await publishProfile(id);
    return id;
  };

  beforeAll(async () => {
    user = await createTestUser();
  });

  it('defaults: boardSearch true, boardSearchOnAt set, other on-times null', async () => {
    const id = await seedProfile(user.id);
    await seedSkill(user.id, id);
    await publishProfile(id);
    const row = await read(id);
    expect(row.boardSearch).toBe(true);
    near(row.boardSearchOnAt, new Date(row.publishedAt as string).getTime());
    expect(row.postSearchOnAt).toBeNull();
    expect(row.indeedSearchOnAt).toBeNull();
  });

  it('turning a switch on stamps its on-time; off keeps it', async () => {
    const id = await published();
    await write(id, { indeedSearch: true });
    const on = (await read(id)).indeedSearchOnAt;
    near(on, Date.now());
    await write(id, { indeedSearch: false });
    expect((await read(id)).indeedSearchOnAt).toBe(on);
  });

  it('publish stamps the on-time of each switch already on', async () => {
    const id = await seedProfile(user.id, { postSearch: true });
    await seedSkill(user.id, id);
    await withCatalog((c) =>
      c.query(
        `UPDATE public.profiles SET "postSearchOnAt" = now() - interval '1 day' WHERE id = $1`,
        [id],
      ),
    );
    near((await read(id)).postSearchOnAt, Date.now() - DAY, 60_000);
    await publishProfile(id);
    const row = await read(id);
    near(row.postSearchOnAt, new Date(row.publishedAt as string).getTime());
  });

  it('a switch flip does not bump matchVersion', async () => {
    const id = await published();
    const { error } = await admin()
      .from('search_resumes')
      .upsert(
        ['board', 'indeed', 'posts'].map((scope) => ({
          userId: user.id,
          scope,
          resumedAt: PAST,
        })),
      );
    if (error) throw new Error(error.message);
    const before = await read(id);
    await write(id, { boardSearch: false });
    await write(id, { boardSearch: true });
    expect((await read(id)).matchVersion).toBe(before.matchVersion);
    const { data } = await admin()
      .from('search_resumes')
      .select('resumedAt')
      .eq('userId', user.id);
    expect(
      (data as { resumedAt: string }[]).map((r) =>
        new Date(r.resumedAt).toISOString(),
      ),
    ).toEqual([PAST, PAST, PAST]);
  });

  it('sees a job when any of its channels is on', async () => {
    const id = await published();
    const job = await seedDetailedJob({
      channels: ['INDEED', 'LINKEDIN_JOB_BOARD'],
    });
    await write(id, { boardSearch: false, indeedSearch: true });
    expect(await sees(id, job.jobId)).toBe(true);
    await write(id, { indeedSearch: false });
    expect(await sees(id, job.jobId)).toBe(false);
    await write(id, { boardSearch: true });
    expect(await sees(id, job.jobId)).toBe(true);

    const bebity = await seedDetailedJob({
      channels: ['LINKEDIN_JOB_BOARD_BEBITY'],
    });
    expect(await sees(id, bebity.jobId)).toBe(true);

    expect(await sees(randomUUID(), job.jobId)).toBe(false);
    expect(await mayAct(randomUUID(), job.jobId)).toBe(false);
  });

  it('a post role is seen only with post search on', async () => {
    const id = await published();
    const role = await seedLinkedRole([]);
    expect(await sees(id, role.jobId)).toBe(false);
    expect(await mayAct(id, role.jobId)).toBe(false);
    await write(id, { postSearch: true });
    await write(id, { postSearchOnAt: at(-DAY) });
    expect(await sees(id, role.jobId)).toBe(true);
    expect(await mayAct(id, role.jobId)).toBe(true);
  });

  it('may act only for a channel first seen at or after its on-time', async () => {
    const id = await published();
    const job = await seedDetailedJob({
      channels: ['INDEED', 'LINKEDIN_JOB_BOARD'],
    });
    const onAt = at(-DAY);
    // Turning a switch on stamps now(), so the on-time is moved by a later write.
    await write(id, { boardSearch: false, indeedSearch: true });
    await write(id, { indeedSearchOnAt: onAt });
    await firstSeen(job.jobId, 'INDEED', at(-2 * DAY));
    expect(await mayAct(id, job.jobId)).toBe(false);
    await firstSeen(job.jobId, 'INDEED', onAt);
    expect(await mayAct(id, job.jobId)).toBe(true);
    await firstSeen(job.jobId, 'INDEED', at(-2 * DAY));

    await write(id, { boardSearch: true });
    await write(id, { boardSearchOnAt: at(-3 * DAY) });
    await firstSeen(job.jobId, 'LINKEDIN_JOB_BOARD', at(-DAY / 2));
    expect(await mayAct(id, job.jobId)).toBe(true);
  });

  it('a channel that is off never acts', async () => {
    const id = await published();
    const job = await seedDetailedJob({ channels: ['INDEED'] });
    await write(id, { boardSearch: false, indeedSearch: true });
    await write(id, { indeedSearchOnAt: at(-DAY) });
    await write(id, { indeedSearch: false });
    expect(await mayAct(id, job.jobId)).toBe(false);
  });
});
