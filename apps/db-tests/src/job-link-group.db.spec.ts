import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import {
  cleanupDetailedJobs,
  linkedinJobId,
  seedKeyedListing,
  seedLinkedRole,
} from './support/fixtures.js';
import { withCatalog } from './support/pg.js';
import {
  cleanupTestUsers,
  createTestUser,
  type TestUser,
} from './support/test-users.js';

// Detailed jobs go before the users.
afterAll(async () => {
  await cleanupDetailedJobs();
  await cleanupTestUsers();
});

/** The job's linked group, sorted, read the way match_details reads it (as the owner). */
const groupOf = (jobId: string): Promise<string[]> =>
  withCatalog(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      'SELECT public.job_link_group($1) AS id',
      [jobId],
    );
    return rows.map((r) => r.id).sort();
  });

const sorted = (...ids: string[]) => [...ids].sort();

const mergedIntoOf = async (jobId: string): Promise<string> => {
  const { data, error } = await admin()
    .from('normalized_jobs')
    .select('mergedIntoId')
    .eq('id', jobId)
    .single();
  expect(error).toBeNull();
  return data!.mergedIntoId as string;
};

/** Marks `jobId` folded into `survivorId`, as the role fold leaves a copy it merged. */
const foldInto = async (jobId: string, survivorId: string) => {
  const { error } = await admin()
    .from('normalized_jobs')
    .update({ status: 'merged', mergedIntoId: survivorId, mergeReason: 'fold' })
    .eq('id', jobId);
  expect(error).toBeNull();
};

describe('job_link_group', () => {
  it('a role linking linkedin-job:<id> finds the listing keyed url:… through its harvestapi source id:<id>', async () => {
    const id = linkedinJobId();
    const listing = await seedKeyedListing({
      jobKey: `url:https://careers.acme.example/jobs/${id}`,
      linkedinId: id,
    });
    const role = await seedLinkedRole([`linkedin-job:${id}`]);
    expect(await groupOf(role.jobId)).toEqual(
      sorted(role.jobId, listing.jobId),
    );
    expect(await groupOf(listing.jobId)).toEqual(
      sorted(role.jobId, listing.jobId),
    );
  });

  it('two roles sharing an ats: key are one group with no listing', async () => {
    const key = `ats:ashby/acme/${linkedinJobId()}`;
    const a = await seedLinkedRole([key]);
    const b = await seedLinkedRole([
      `url:https://other.example/${linkedinJobId()}`,
      key,
    ]);
    expect(await groupOf(a.jobId)).toEqual(sorted(a.jobId, b.jobId));
    expect(await groupOf(b.jobId)).toEqual(sorted(a.jobId, b.jobId));
  });

  it('role A → listing → role B is one group', async () => {
    const id = linkedinJobId();
    const ats = `ats:greenhouse/acme/${id}`;
    const listing = await seedKeyedListing({ jobKey: ats, linkedinId: id });
    // A links the listing by its posting; B only by its LinkedIn id.
    const a = await seedLinkedRole([ats]);
    const b = await seedLinkedRole([`linkedin-job:${id}`]);
    const all = sorted(a.jobId, listing.jobId, b.jobId);
    expect(await groupOf(a.jobId)).toEqual(all);
    expect(await groupOf(b.jobId)).toEqual(all);
    expect(await groupOf(listing.jobId)).toEqual(all);
  });

  it("an unlinked job's group is itself", async () => {
    const id = linkedinJobId();
    const listing = await seedKeyedListing({
      jobKey: `linkedin-job:${id}`,
      linkedinId: id,
    });
    const role = await seedLinkedRole([]);
    expect(await groupOf(listing.jobId)).toEqual([listing.jobId]);
    expect(await groupOf(role.jobId)).toEqual([role.jobId]);
  });

  it('a merged listing counts through the job it merged into; a merged role never joins', async () => {
    const id = linkedinJobId();
    const ats = `ats:ashby/acme/${id}`;
    const merged = await seedKeyedListing({
      jobKey: ats,
      linkedinId: id,
      status: 'merged',
    });
    const into = await mergedIntoOf(merged.jobId);
    const mergedRole = await seedLinkedRole([ats], { status: 'merged' });
    const role = await seedLinkedRole([ats, `linkedin-job:${id}`]);
    expect(await groupOf(role.jobId)).toEqual(sorted(role.jobId, into));
    // From the survivor: its keys hold the merged listing's key.
    expect(await groupOf(into)).toEqual(sorted(role.jobId, into));
    // The job asked about is always in its own group.
    expect(await groupOf(merged.jobId)).toContain(merged.jobId);
    expect(await groupOf(mergedRole.jobId)).toContain(mergedRole.jobId);
  });

  it("a role linking a folded copy's apply URL finds the survivor, two folds deep", async () => {
    const survivor = await seedKeyedListing({
      jobKey: `url:https://careers.acme.example/${linkedinJobId()}`,
    });
    const middle = await seedKeyedListing({
      jobKey: `url:https://careers.acme.example/${linkedinJobId()}`,
    });
    const copyKey = `url:https://careers.acme.example/${linkedinJobId()}`;
    const copy = await seedKeyedListing({ jobKey: copyKey });
    await foldInto(middle.jobId, survivor.jobId);
    await foldInto(copy.jobId, middle.jobId);
    const role = await seedLinkedRole([copyKey]);
    expect(await groupOf(role.jobId)).toEqual(
      sorted(role.jobId, survivor.jobId),
    );
    expect(await groupOf(survivor.jobId)).toEqual(
      sorted(role.jobId, survivor.jobId),
    );
  });
});

describe('job link helpers', () => {
  let user: TestUser;

  it.each([
    'public.job_link_keys(uuid)',
    'public.job_link_group(uuid)',
    'public.group_decision_status(uuid, uuid)',
  ])(
    '%s exists and neither anon nor authenticated may execute it',
    async (sig) => {
      const row = await withCatalog(async (client) => {
        const { rows } = await client.query<{
          fn: string | null;
          authenticated: boolean;
          anon: boolean;
        }>(
          `SELECT to_regprocedure($1)::text AS fn,
                has_function_privilege('authenticated', $1, 'EXECUTE') AS authenticated,
                has_function_privilege('anon', $1, 'EXECUTE') AS anon`,
          [sig],
        );
        return rows[0];
      });
      expect(row.fn).not.toBeNull();
      expect(row.authenticated).toBe(false);
      expect(row.anon).toBe(false);
    },
  );

  beforeAll(async () => {
    user = await createTestUser();
  });

  it.each([
    ['job_link_keys', { p_job: '00000000-0000-0000-0000-000000000000' }],
    ['job_link_group', { p_job: '00000000-0000-0000-0000-000000000000' }],
    [
      'group_decision_status',
      {
        p_user: '00000000-0000-0000-0000-000000000000',
        p_job: '00000000-0000-0000-0000-000000000000',
      },
    ],
  ])('an authenticated client cannot call %s', async (fn, args) => {
    const { data, error } = await user.client.rpc(fn, args);
    expect(error).not.toBeNull();
    expect(
      error?.code === '42501' ||
        error?.code === 'PGRST202' ||
        /permission denied|Could not find the function/.test(
          error?.message ?? '',
        ),
    ).toBe(true);
    expect(data).toBeNull();
  });
});
