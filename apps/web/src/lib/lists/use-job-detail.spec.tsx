import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { matchRow, P1 } from '@/components/matches/test-fixtures';

const rpc = vi.hoisted(() => vi.fn());
const from = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({ rpc, from }),
}));

import { useJobDetail } from './use-job-detail';

const J = '99999999-9999-4999-8999-999999999999';
const rows = [
  matchRow({ jobId: J, profileId: P1, kind: 'post_role', outcome: 'rejected' }),
  matchRow({
    jobId: J,
    profileId: P1,
    matchId: 'm2',
    kind: 'post_role',
    outcome: 'qualified',
  }),
];

/** `from('email_sends')…limit(1)`: no hand email. */
const noHandEmail = () => {
  const chain = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: async () => ({ data: [], error: null }),
  };
  return chain;
};

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <Suspense fallback={null}>{children}</Suspense>
    </QueryClientProvider>
  );
  return { client, wrapper };
}

const profiles = [{ id: P1, state: 'published' as const }];

beforeEach(() => {
  rpc.mockReset();
  from.mockReset();
  from.mockImplementation(noHandEmail);
});

describe('useJobDetail', () => {
  it('on Matches a rescued job keeps all its rows', async () => {
    rpc.mockImplementation(async (fn: string) => {
      if (fn === 'match_details') return { data: rows, error: null };
      if (fn === 'post_rescue_list')
        return {
          data: [{ jobId: J, origin: 'disqualified', decisionStatus: null }],
          error: null,
        };
      if (fn === 'post_details')
        return {
          data: [{ jobId: J, rescue: { origin: 'disqualified' } }],
          error: null,
        };
      return { data: [], error: null };
    });
    const { wrapper } = setup();
    const { result } = renderHook(
      () =>
        useJobDetail('posts', J, 'matches', {
          userId: 'u1',
          profiles,
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current.selected?.map((r) => r.outcome).sort()).toEqual([
      'qualified',
      'rejected',
    ]);
    expect(result.current.details?.jobId).toBe(J);
    expect(result.current.handEmail).toBeNull();
    // One read of the job's rows, every outcome, so any list can pick its own.
    const reads = rpc.mock.calls.filter(([fn]) => fn === 'match_details');
    expect(reads).toHaveLength(1);
    expect(reads[0][1]).toMatchObject({
      p_job_id: J,
      p_outcome: null,
      p_kind: 'post_role',
    });
  });

  it('on Matches a job that is not rescued keeps only its qualified rows', async () => {
    rpc.mockImplementation(async (fn: string) => {
      if (fn === 'match_details') return { data: rows, error: null };
      return { data: [], error: null };
    });
    const { wrapper } = setup();
    const { result } = renderHook(
      () => useJobDetail('posts', J, 'matches', { userId: 'u1', profiles }),
      { wrapper },
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current.selected?.map((r) => r.outcome)).toEqual([
      'qualified',
    ]);
  });

  it('a malformed job id gives empty rows, no throw', async () => {
    const { wrapper } = setup();
    const { result } = renderHook(
      () =>
        useJobDetail('posts', 'not-a-uuid', 'matches', {
          userId: 'u1',
          profiles,
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current.selected).toEqual([]);
    expect(result.current.details).toBeNull();
    expect(result.current.handEmail).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });

  it('on the board reads the listing and its postings, no post reads', async () => {
    const listing = [
      matchRow({ jobId: J, profileId: P1, outcome: 'qualified' }),
      matchRow({
        jobId: J,
        profileId: P1,
        matchId: 'm2',
        outcome: 'review',
        reviewChoice: 'rejected',
      }),
    ];
    const postings = [{ jobId: J, title: 'Engineer' }];
    rpc.mockImplementation(async (fn: string) => {
      if (fn === 'match_details') return { data: listing, error: null };
      if (fn === 'job_postings') return { data: postings, error: null };
      return { data: [], error: null };
    });
    const { wrapper, client } = setup();
    const { result } = renderHook(
      () => useJobDetail('board', J, 'matches', { userId: 'u1', profiles }),
      { wrapper },
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(result.current.selected?.map((r) => r.matchId)).toHaveLength(1);
    expect(result.current.postings).toEqual([
      { ...postings[0], applyUrl: null, closed: false, fits: false },
    ]);
    expect(rpc.mock.calls.map(([fn]) => fn).sort()).toEqual([
      'job_postings',
      'match_details',
    ]);
    expect(
      rpc.mock.calls.find(([fn]) => fn === 'match_details')?.[1],
    ).toMatchObject({
      p_job_id: J,
      p_outcome: null,
      p_kind: 'job',
    });
    expect(from).not.toHaveBeenCalled();
    expect(client.getQueryData(['job', 'board', J])).toBeTruthy();
  });

  it('on Indeed the review list keeps only the undecided review rows', async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === 'match_details'
        ? {
            data: [
              matchRow({ jobId: J, profileId: P1, outcome: 'review' }),
              matchRow({
                jobId: J,
                profileId: P1,
                matchId: 'm2',
                outcome: 'review',
                reviewChoice: 'qualified',
              }),
            ],
            error: null,
          }
        : { data: [], error: null },
    );
    const { wrapper } = setup();
    const { result } = renderHook(
      () => useJobDetail('indeed', J, 'review', { userId: 'u1', profiles }),
      { wrapper },
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    const kept = result.current.selected?.map((r) => r.matchId) ?? [];
    expect(kept).toHaveLength(1);
    expect(kept).not.toContain('m2');
  });
});
