import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin } from './support/admin.js';
import {
  pdfBytes,
  publishProfile,
  resumeKeyFor,
  seedProfile,
  seedSkill,
} from './support/fixtures.js';
import { cleanupTestUsers, createTestUser } from './support/test-users.js';
import type { TestUser } from './support/test-users.js';

afterAll(cleanupTestUsers);

const PAST = '2020-01-01T00:00:00.000Z';

describe('search_resumes', () => {
  let user: TestUser;

  type Row = { scope: string; resumedAt: string };
  const rows = async (): Promise<Row[]> => {
    const { data, error } = await admin()
      .from('search_resumes')
      .select('scope, resumedAt')
      .eq('userId', user.id)
      .order('scope');
    if (error) throw new Error(error.message);
    return data as Row[];
  };
  const clear = async () => {
    const { error } = await admin()
      .from('search_resumes')
      .delete()
      .eq('userId', user.id);
    if (error) throw new Error(error.message);
  };
  const expectAllScopesJustNow = async () => {
    const got = await rows();
    expect(got.map((r) => r.scope)).toEqual(['board', 'indeed', 'posts']);
    for (const r of got) {
      expect(
        Math.abs(Date.now() - new Date(r.resumedAt).getTime()),
      ).toBeLessThan(60_000);
    }
  };

  beforeAll(async () => {
    user = await createTestUser();
  });

  it('edit of a published profile writes all three scopes', async () => {
    const id = await seedProfile(user.id);
    await seedSkill(user.id, id);
    await publishProfile(id);
    await clear();
    const { error } = await user.client
      .from('profiles')
      .update({ yearsOfExperience: 11 })
      .eq('id', id);
    expect(error).toBeNull();
    await expectAllScopesJustNow();
  });

  it('draft edit and resume-only save write nothing', async () => {
    const draft = await seedProfile(user.id);
    await clear();
    const edited = await user.client
      .from('profiles')
      .update({ yearsOfExperience: 12 })
      .eq('id', draft);
    expect(edited.error).toBeNull();
    expect(await rows()).toEqual([]);

    const pub = await seedProfile(user.id);
    await publishProfile(pub);
    await clear();
    const key = resumeKeyFor(user.id, pub);
    const up = await user.client.storage
      .from('resumes')
      .upload(key, pdfBytes(1024), { contentType: 'application/pdf' });
    expect(up.error).toBeNull();
    const saved = await user.client.rpc('set_profile_resume', {
      profile_id: pub,
      key,
      filename: 'cv.pdf',
      sha256: 'a'.repeat(64),
    });
    expect(saved.error).toBeNull();
    expect(await rows()).toEqual([]);
  });

  it('a profile_skills change of a published profile writes all three scopes', async () => {
    const id = await seedProfile(user.id);
    await seedSkill(user.id, id);
    await publishProfile(id);
    await clear();
    const { error } = await user.client.rpc('replace_profile_skills', {
      p_profile_id: id,
      p_skills: [
        { technology: 'go', domain: 'devops', mastery: 6, importance: 5 },
      ],
    });
    expect(error).toBeNull();
    await expectAllScopesJustNow();
  });

  it('an edit never moves resumedAt back', async () => {
    const id = await seedProfile(user.id);
    await seedSkill(user.id, id);
    await publishProfile(id);
    await clear();
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const seeded = await admin()
      .from('search_resumes')
      .insert(
        ['board', 'indeed', 'posts'].map((scope) => ({
          userId: user.id,
          scope,
          resumedAt: future,
        })),
      );
    expect(seeded.error).toBeNull();
    const { error } = await user.client
      .from('profiles')
      .update({ yearsOfExperience: 13 })
      .eq('id', id);
    expect(error).toBeNull();
    const got = await rows();
    expect(got).toHaveLength(3);
    for (const r of got) {
      expect(new Date(r.resumedAt).toISOString()).toBe(future);
    }
  });

  it('owner cannot read or write search_resumes', async () => {
    await clear();
    const seeded = await admin()
      .from('search_resumes')
      .insert({ userId: user.id, scope: 'board', resumedAt: PAST });
    expect(seeded.error).toBeNull();
    const read = await user.client
      .from('search_resumes')
      .select('scope')
      .eq('userId', user.id);
    expect(read.data ?? []).toEqual([]);
    const write = await user.client
      .from('search_resumes')
      .insert({ userId: user.id, scope: 'posts', resumedAt: PAST });
    expect(write.error).not.toBeNull();
  });
});
