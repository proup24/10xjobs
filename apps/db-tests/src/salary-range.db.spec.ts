import { randomUUID } from 'node:crypto';
import type { PostgrestError } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import { profileFields, seedSetupDraft } from './support/fixtures.js';
import { cleanupTestUsers, createTestUser } from './support/test-users.js';
import type { TestUser } from './support/test-users.js';

afterAll(cleanupTestUsers);

const CHECK_VIOLATION = '23514';

function expectCheckViolation(error: PostgrestError | null, name: string) {
  expect(error?.code).toBe(CHECK_VIOLATION);
  expect(error?.message).toContain(name);
}

const range = (overrides: Record<string, unknown>) => ({
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: 'EUR',
  salaryPeriod: 'year',
  ...overrides,
});

describe('profiles salary range', () => {
  let a: TestUser;

  const insertProfile = (overrides: Record<string, unknown>) =>
    a.client.from('profiles').insert({
      id: randomUUID(),
      userId: a.id,
      ...profileFields(),
      ...overrides,
    });

  beforeAll(async () => {
    a = await createTestUser();
  });

  it('accepts a maximum only', async () => {
    const { error } = await insertProfile(range({ salaryMax: 150000 }));
    expect(error).toBeNull();
  });

  it('refuses a maximum below the minimum', async () => {
    const { error } = await insertProfile(
      range({ salaryMin: 100000, salaryMax: 90000 }),
    );
    expectCheckViolation(error, 'profiles_salary_max_at_least_min');
  });

  it('refuses amounts without currency and period', async () => {
    const { error } = await insertProfile(
      range({ salaryMax: 150000, salaryCurrency: null, salaryPeriod: null }),
    );
    expectCheckViolation(error, 'profiles_salary_range_all_or_none');
  });

  it('refuses currency without an amount', async () => {
    const { error } = await insertProfile(range({}));
    expectCheckViolation(error, 'profiles_salary_range_all_or_none');
  });

  it('create_profile_from_setup stores salaryMax', async () => {
    const u = await createTestUser();
    await seedSetupDraft(u.id);
    const skills = [{ technology: 'typescript', isMain: true }];
    const { error } = await u.client.rpc('create_profile_from_setup', {
      p_profile: {
        ...profileFields(),
        ...range({ salaryMax: 150000 }),
      },
      p_skills: skills,
    });
    expect(error).toBeNull();
    const stored = await admin()
      .from('profiles')
      .select('salaryMax')
      .eq('userId', u.id)
      .single();
    expect(stored.data?.salaryMax).toBe(150000);

    const v = await createTestUser();
    await seedSetupDraft(v.id);
    const omitted = await v.client.rpc('create_profile_from_setup', {
      p_profile: profileFields(),
      p_skills: skills,
    });
    expect(omitted.error).toBeNull();
    const none = await admin()
      .from('profiles')
      .select('salaryMax')
      .eq('userId', v.id)
      .single();
    expect(none.data?.salaryMax).toBeNull();
  });

  it('authenticated may update salaryMax', async () => {
    const u = await createTestUser();
    const id = randomUUID();
    const inserted = await u.client.from('profiles').insert({
      id,
      userId: u.id,
      ...profileFields(),
      ...range({ salaryMax: 100000 }),
    });
    expect(inserted.error).toBeNull();
    const { error } = await u.client
      .from('profiles')
      .update({ salaryMax: 120000 })
      .eq('id', id);
    expect(error).toBeNull();
    const stored = await u.client
      .from('profiles')
      .select('salaryMax')
      .eq('id', id)
      .single();
    expect(stored.data?.salaryMax).toBe(120000);
  });
});
