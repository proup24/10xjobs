// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeSupabase } from '@/test/fake-supabase';
import {
  clearProfileTemplate,
  copyTemplateToProfile,
  saveTemplate,
} from './actions';

const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ revalidatePath }));

let db = fakeSupabase();
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => db.supabase,
}));

const P1 = '3f2b8c1e-6d4a-4b7e-9a1c-2e5f7d9b0a11';
const T = { subject: 'Hi {role}', body: 'Body' };

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeSupabase({
    claims: { sub: 'user-1' },
    reply: (c) =>
      c.table === 'profiles' ? { data: { id: P1 }, error: null } : undefined,
  });
});

describe('email template actions', () => {
  it('saves the user template as the session user and revalidates its page', async () => {
    expect(await saveTemplate(null, T)).toEqual({ status: 'saved' });
    const [insert] = db.queries('email_templates', 'insert');
    expect(insert.payload).toMatchObject({ userId: 'user-1', profileId: null });
    expect(revalidatePath).toHaveBeenCalledWith('/preferences/email-template');
  });

  it("a profile switch revalidates the profile's Email tab", async () => {
    expect(await copyTemplateToProfile(P1)).toEqual({ status: 'saved' });
    expect(await clearProfileTemplate(P1)).toEqual({ status: 'saved' });
    expect(revalidatePath).toHaveBeenCalledWith(
      `/preferences/profiles/${P1}/email`,
    );
  });

  it('fails without a session and touches nothing', async () => {
    db = fakeSupabase({ claims: null });
    expect(await saveTemplate(null, T)).toEqual({ status: 'failed' });
    expect(await clearProfileTemplate(P1)).toEqual({ status: 'failed' });
    expect(db.calls).toHaveLength(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
