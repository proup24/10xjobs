// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fakeSupabase } from '@/test/fake-supabase';
import { loadMatch, loadMatches } from './load';

describe('loadMatches', () => {
  it('reads list rows of all profiles since the given time, by outcome', async () => {
    const now = new Date('2026-11-10T21:00:00Z');
    const since = new Date(now.getTime() - 7 * 24 * 3600_000);
    const f = fakeSupabase({
      rpc: () => ({ data: [{ jobId: 'j' }], error: null }),
    });
    const rows = await loadMatches(f.supabase, { since, outcome: 'qualified' });
    expect(rows).toEqual([{ jobId: 'j' }]);
    expect(f.rpcs('match_details')[0].args).toEqual({
      p_since: '2026-11-03T21:00:00.000Z',
      p_details: false,
      p_outcome: 'qualified',
      p_kind: 'job',
    });
    await loadMatches(f.supabase, { since, outcome: 'review' });
    expect(f.rpcs('match_details')[1].args).toMatchObject({
      p_outcome: 'review',
    });
  });

  it('sends the kind it is given', async () => {
    const f = fakeSupabase({ rpc: () => ({ data: [], error: null }) });
    const since = new Date();
    await loadMatches(f.supabase, {
      since,
      outcome: 'qualified',
      kind: 'post_role',
    });
    expect(f.rpcs('match_details')[0].args).toMatchObject({
      p_kind: 'post_role',
    });
  });

  it('reads full rows when asked for details', async () => {
    const f = fakeSupabase({ rpc: () => ({ data: [], error: null }) });
    await loadMatches(f.supabase, {
      since: new Date(),
      outcome: 'rejected',
      kind: 'post_role',
      details: true,
    });
    expect(f.rpcs('match_details')[0].args).toMatchObject({
      p_details: true,
      p_outcome: 'rejected',
    });
  });

  it('throws through loadError on an rpc error', async () => {
    const f = fakeSupabase({
      rpc: () => ({ data: null, error: { code: '42501' } }),
    });
    await expect(
      loadMatches(f.supabase, { since: new Date(), outcome: 'qualified' }),
    ).rejects.toThrow('code=42501');
  });
});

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

  it('leaves p_seen_only to the function default otherwise', async () => {
    const f = fakeSupabase({ rpc: () => ({ data: [], error: null }) });
    await loadMatch(f.supabase, 'j');
    expect(f.rpcs('match_details')[0].args).toMatchObject({
      p_seen_only: true,
    });
  });
});
