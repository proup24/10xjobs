import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import {
  cleanupDetailedJobs,
  jobSourceIds,
  publishProfile,
  type SeededJob,
  seedDetailedJob,
  seedFoldCopy,
  seedJobSource,
  seedSamePosting,
  seedMatchOn,
  seedProfile,
  setPlaceTimes,
} from './support/fixtures.js';
import { withCatalog } from './support/pg.js';
import {
  cleanupTestUsers,
  createTestUser,
  type TestUser,
} from './support/test-users.js';

// Same role, other places (spec 2026-12-16-same-role-other-places-design, "Decisions on a fold").

// Detailed jobs reference the users' profiles, so they go before the users.
afterAll(async () => {
  await cleanupDetailedJobs();
  await cleanupTestUsers();
});

const placeSourcesOf = async (userId: string, jobId: string) => {
  const { data, error } = await admin()
    .from('job_decisions')
    .select('placeSources')
    .eq('userId', userId)
    .eq('jobId', jobId)
    .maybeSingle();
  expect(error).toBeNull();
  return data ? ((data.placeSources as string[] | null) ?? null) : undefined;
};

/** The engine's call, as the matcher makes it. */
const drop = (matchId: string) =>
  withCatalog(async (c) => {
    const { rows } = await c.query<{ dropped: boolean }>(
      'SELECT public.drop_unseen_location_dismissal($1::uuid) AS dropped',
      [matchId],
    );
    return rows[0].dropped;
  });

const sorted = (ids: string[]) => [...ids].sort();

describe('job_decisions."placeSources"', () => {
  let a: TestUser;
  let profile: string;
  let job: SeededJob;

  beforeEach(async () => {
    a = await createTestUser();
    profile = await seedProfile(a.id);
    await publishProfile(profile);
    job = await seedDetailedJob();
    await seedMatchOn(a.id, profile, job);
  });

  it("an insert records the job's current sources, whatever the caller sent", async () => {
    const sources = await jobSourceIds(job.jobId);
    expect(sources).toHaveLength(1);
    const { error } = await a.client.from('job_decisions').insert({
      userId: a.id,
      jobId: job.jobId,
      status: 'dismissed',
      reason: 'location',
      placeSources: [job.extractionId],
    });
    expect(error).toBeNull();
    expect(await placeSourcesOf(a.id, job.jobId)).toEqual(sources);
  });

  it('a status or reason change records them again; a note, even sent with them unchanged, does not', async () => {
    const kenya = (await jobSourceIds(job.jobId))[0];
    const insert = await a.client.from('job_decisions').insert({
      userId: a.id,
      jobId: job.jobId,
      status: 'dismissed',
      reason: 'salary',
    });
    expect(insert.error).toBeNull();
    const canada = await seedJobSource(job.jobId);

    const note = await a.client
      .from('job_decisions')
      .update({ note: 'low pay' })
      .eq('jobId', job.jobId);
    expect(note.error).toBeNull();
    expect(await placeSourcesOf(a.id, job.jobId)).toEqual([kenya]);

    // The web app's update shape: status and reason sent unchanged with the note.
    const same = await a.client
      .from('job_decisions')
      .update({ status: 'dismissed', reason: 'salary', note: 'too low' })
      .eq('jobId', job.jobId);
    expect(same.error).toBeNull();
    expect(await placeSourcesOf(a.id, job.jobId)).toEqual([kenya]);

    const reason = await a.client
      .from('job_decisions')
      .update({ reason: 'location' })
      .eq('jobId', job.jobId);
    expect(reason.error).toBeNull();
    expect(await placeSourcesOf(a.id, job.jobId)).toEqual(
      sorted([kenya, canada]),
    );
  });

  it('a merge carrying the setting keeps the list it writes', async () => {
    const kept = await withCatalog(async (c) => {
      await c.query('BEGIN');
      await c.query(
        "SELECT set_config('xjobs.carry_place_sources', 'on', true)",
      );
      await c.query(
        `INSERT INTO public.job_decisions ("userId", "jobId", status, reason, "placeSources")
         VALUES ($1, $2, 'dismissed', 'location', ARRAY[$3]::uuid[])`,
        [a.id, job.jobId, job.extractionId],
      );
      await c.query('COMMIT');
      return placeSourcesOf(a.id, job.jobId);
    });
    expect(kept).toEqual([job.extractionId]);
  });
});

describe('drop_unseen_location_dismissal', () => {
  let a: TestUser;
  let profile: string;
  let job: SeededJob;
  let kenya: string;

  const dismiss = async (reason: string) => {
    const { error } = await a.client.from('job_decisions').insert({
      userId: a.id,
      jobId: job.jobId,
      status: 'dismissed',
      reason,
    });
    expect(error).toBeNull();
  };

  beforeEach(async () => {
    a = await createTestUser();
    profile = await seedProfile(a.id);
    await publishProfile(profile);
    job = await seedDetailedJob();
    kenya = (await jobSourceIds(job.jobId))[0];
  });

  /** A qualified match (by default) whose fitting places are `fit` (null: every place fits). */
  const match = async (
    fit: string[] | null,
    outcome: 'qualified' | 'review' = 'qualified',
  ) => {
    const id = await seedMatchOn(a.id, profile, job, {
      outcome,
      ...(outcome === 'review'
        ? { review: { rule: 'location', field: 'places' } }
        : {}),
    });
    if (fit)
      await setPlaceTimes(id, {
        fitSources: fit,
        placePostedAt: null,
        placeFirstSeenAt: new Date().toISOString(),
      });
    return id;
  };

  it('a qualified match through a folded-in place the user never saw drops the location dismissal', async () => {
    const id = await match(null);
    await dismiss('location');
    const canada = await seedFoldCopy(job.jobId);
    await setPlaceTimes(id, {
      fitSources: [canada],
      placePostedAt: null,
      placeFirstSeenAt: new Date().toISOString(),
    });
    expect(await drop(id)).toBe(true);
    expect(await placeSourcesOf(a.id, job.jobId)).toBeUndefined();
  });

  it('every place fitting (no fitSources) counts every source, so an unseen fold copy drops it', async () => {
    const id = await match(null);
    await dismiss('location');
    await seedFoldCopy(job.jobId);
    expect(await drop(id)).toBe(true);
    expect(await placeSourcesOf(a.id, job.jobId)).toBeUndefined();
  });

  it('a dismissal for another reason stays', async () => {
    const id = await match(null);
    await dismiss('salary');
    const canada = await seedFoldCopy(job.jobId);
    await setPlaceTimes(id, {
      fitSources: [canada],
      placePostedAt: null,
      placeFirstSeenAt: new Date().toISOString(),
    });
    expect(await drop(id)).toBe(false);
    expect(await placeSourcesOf(a.id, job.jobId)).toEqual([kenya]);
  });

  it('a fitting place the user saw keeps it', async () => {
    const id = await match(null);
    await dismiss('location');
    await seedFoldCopy(job.jobId);
    await setPlaceTimes(id, {
      fitSources: [kenya],
      placePostedAt: null,
      placeFirstSeenAt: new Date().toISOString(),
    });
    expect(await drop(id)).toBe(false);
    expect(await placeSourcesOf(a.id, job.jobId)).toEqual([kenya]);
  });

  it('a review match keeps it', async () => {
    const id = await match(null, 'review');
    await dismiss('location');
    const canada = await seedFoldCopy(job.jobId);
    await setPlaceTimes(id, {
      fitSources: [canada],
      placePostedAt: null,
      placeFirstSeenAt: new Date().toISOString(),
    });
    expect(await drop(id)).toBe(false);
    expect(await placeSourcesOf(a.id, job.jobId)).toEqual([kenya]);
  });

  it('a decision with no list compares by link time', async () => {
    const id = await match(null);
    await dismiss('location');
    const canada = await seedFoldCopy(job.jobId);
    await withCatalog(async (c) => {
      await c.query(
        `UPDATE public.job_decisions SET "placeSources" = NULL, "decidedAt" = now() - interval '1 hour'
          WHERE "userId" = $1 AND "jobId" = $2`,
        [a.id, job.jobId],
      );
      await c.query(
        `UPDATE public.normalized_job_sources SET "linkedAt" = now() - interval '2 hours'
          WHERE "rawItemId" = $1`,
        [kenya],
      );
    });
    // Kenya was linked before the decision: seen.
    await setPlaceTimes(id, {
      fitSources: [kenya],
      placePostedAt: null,
      placeFirstSeenAt: new Date().toISOString(),
    });
    expect(await drop(id)).toBe(false);
    // Canada was linked after it: unseen.
    await setPlaceTimes(id, {
      fitSources: [canada],
      placePostedAt: null,
      placeFirstSeenAt: new Date().toISOString(),
    });
    expect(await drop(id)).toBe(true);
    expect(await placeSourcesOf(a.id, job.jobId)).toBeUndefined();
  });

  it('a second source of the same posting (a key or twin merge) is never unseen', async () => {
    const id = await match(null);
    await dismiss('location');
    const twin = await seedSamePosting(job.jobId);
    expect(await drop(id)).toBe(false);
    await setPlaceTimes(id, {
      fitSources: [twin],
      placePostedAt: null,
      placeFirstSeenAt: new Date().toISOString(),
    });
    expect(await drop(id)).toBe(false);
    expect(await placeSourcesOf(a.id, job.jobId)).toEqual([kenya]);
  });

  it('with no list, a same-posting source linked after the decision keeps it; a fold copy drops it', async () => {
    const id = await match(null);
    await dismiss('location');
    const twin = await seedSamePosting(job.jobId);
    await withCatalog(async (c) => {
      await c.query(
        `UPDATE public.job_decisions SET "placeSources" = NULL, "decidedAt" = now() - interval '1 hour'
          WHERE "userId" = $1 AND "jobId" = $2`,
        [a.id, job.jobId],
      );
      // Kenya was linked before the decision; the twin of its posting after it.
      await c.query(
        `UPDATE public.normalized_job_sources SET "linkedAt" = now() - interval '2 hours'
          WHERE "rawItemId" = $1`,
        [kenya],
      );
    });
    await setPlaceTimes(id, {
      fitSources: [twin],
      placePostedAt: null,
      placeFirstSeenAt: new Date().toISOString(),
    });
    expect(await drop(id)).toBe(false);
    expect(await placeSourcesOf(a.id, job.jobId)).toBeNull();

    const canada = await seedFoldCopy(job.jobId);
    await setPlaceTimes(id, {
      fitSources: [canada],
      placePostedAt: null,
      placeFirstSeenAt: new Date().toISOString(),
    });
    expect(await drop(id)).toBe(true);
    expect(await placeSourcesOf(a.id, job.jobId)).toBeUndefined();
  });

  describe('a dismissal carried from a folded copy', () => {
    let canada: string;
    let id: string;

    // The user dismissed copy B (Canada); B folded into this job A (Kenya), carrying its list.
    beforeEach(async () => {
      id = await match(null);
      canada = await seedFoldCopy(job.jobId);
      await withCatalog(async (c) => {
        await c.query('BEGIN');
        await c.query(
          "SELECT set_config('xjobs.carry_place_sources', 'on', true)",
        );
        await c.query(
          `INSERT INTO public.job_decisions ("userId", "jobId", status, reason, "placeSources")
           VALUES ($1, $2, 'dismissed', 'location', ARRAY[$3]::uuid[])`,
          [a.id, job.jobId, canada],
        );
        await c.query('COMMIT');
      });
    });

    it("drops when the survivor's own place qualifies: the user never saw it", async () => {
      await setPlaceTimes(id, {
        fitSources: [kenya],
        placePostedAt: null,
        placeFirstSeenAt: new Date().toISOString(),
      });
      expect(await drop(id)).toBe(true);
      expect(await placeSourcesOf(a.id, job.jobId)).toBeUndefined();
    });

    it("stays when only the copy's own place fits", async () => {
      await setPlaceTimes(id, {
        fitSources: [canada],
        placePostedAt: null,
        placeFirstSeenAt: new Date().toISOString(),
      });
      expect(await drop(id)).toBe(false);
      expect(await placeSourcesOf(a.id, job.jobId)).toEqual([canada]);
    });
  });

  it('only the engine runs it', async () => {
    const id = await match(null);
    const { error } = await a.client.rpc('drop_unseen_location_dismissal', {
      p_match: id,
    });
    expect(error).not.toBeNull();
  });
});
