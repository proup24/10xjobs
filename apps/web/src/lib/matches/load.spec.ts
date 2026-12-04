// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fakeSupabase } from '@/test/fake-supabase';
import { loadMatch } from './load';

describe('loadMatch', () => {
  it('reads one job in full, with no since', async () => {
    const f = fakeSupabase({ rpc: () => ({ data: [], error: null }) });
    await loadMatch(f.supabase, 'j1');
    expect(f.rpcs('match_details')[0].args).toEqual({
      p_job_id: 'j1',
      p_outcome: 'qualified',
      p_kind: 'job',
      p_seen_only: true,
    });
    await loadMatch(f.supabase, 'j1', 'review', 'post_role');
    expect(f.rpcs('match_details')[1].args).toEqual({
      p_job_id: 'j1',
      p_outcome: 'review',
      p_kind: 'post_role',
      p_seen_only: true,
    });
  });
});

describe('loadMatch seenOnly', () => {
  it('passes p_seen_only false when asked', async () => {
    const f = fakeSupabase({ rpc: () => ({ data: [], error: null }) });
    await loadMatch(f.supabase, 'j', null, null, false);
    expect(f.rpcs('match_details')[0].args).toMatchObject({
      p_seen_only: false,
    });
  });

  it('passes p_seen_only true otherwise', async () => {
    const f = fakeSupabase({ rpc: () => ({ data: [], error: null }) });
    await loadMatch(f.supabase, 'j');
    expect(f.rpcs('match_details')[0].args).toMatchObject({
      p_seen_only: true,
    });
  });
});
