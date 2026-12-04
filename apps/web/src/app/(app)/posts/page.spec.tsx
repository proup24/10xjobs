import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Page from './page';

const redirect = vi.hoisted(() =>
  vi.fn((to: string) => {
    throw new Error(`redirect ${to}`);
  }),
);
vi.mock('next/navigation', () => ({
  redirect,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
const engine = vi.hoisted(() => ({ searchesState: vi.fn() }));
vi.mock('@/lib/engine/server', () => ({ engineClient: async () => engine }));
const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({
    auth: { getClaims: async () => ({ data: { claims: { sub: 'u1' } } }) },
    rpc,
  }),
}));
const profiles = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock('../preferences/data', () => ({
  preferenceProfiles: async () => ({ items: profiles.items, labels: {} }),
  preferenceLists: async () => ({
    positions: [],
    seniorities: [],
    techs: [],
    countries: [],
    regions: [],
    cities: [],
    languages: [],
    currencies: [],
    contractTypes: [],
  }),
}));
const viewProps = vi.hoisted(() => ({
  last: null as null | Record<string, unknown>,
}));
vi.mock('@/components/posts/posts-view', () => ({
  PostsView: (props: Record<string, unknown>) => {
    viewProps.last = props;
    // Renders the slot the way the real view does, next to a marker outside it.
    return (
      <>
        <h1>Social posts</h1>
        {props.notice as ReactNode}
      </>
    );
  },
}));
vi.mock('@/lib/posts/email-env', () => ({
  loadEmailEnv: async () => ({
    gmail: null,
    sendingOn: null,
    everOn: null,
    noResume: [],
    sends: [],
    settled: [],
  }),
}));
vi.mock('@/lib/posts/hand-send', () => ({
  loadHandEmail: async () => null,
}));
vi.mock('../searches-actions', () => ({ resumeSearchesAction: vi.fn() }));
vi.mock('../actions', () => ({
  decideReviewAction: vi.fn(),
  decideJobAction: vi.fn(),
  clearJobDecisionAction: vi.fn(),
  reportMismatchAction: vi.fn(),
}));

const P1 = '11111111-1111-4111-8111-111111111111';
const profile = (postSearch: boolean) => ({
  id: P1,
  position: 'Engineer',
  state: 'published',
  postSearch,
});

beforeEach(() => {
  vi.clearAllMocks();
  engine.searchesState.mockResolvedValue({ kind: 'unauthorized' });
  rpc.mockResolvedValue({ data: [], error: null });
});
afterEach(cleanup);

/** The (app) layout's query provider wraps the page. */
const renderPage = async (sp: Record<string, string> = {}) =>
  render(await Page({ searchParams: Promise.resolve(sp) }), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={new QueryClient()}>
        {children}
      </QueryClientProvider>
    ),
  });

describe('Social posts page', () => {
  it('redirects to the job board when no profile has post search on', async () => {
    profiles.items = [profile(false)];
    await expect(renderPage()).rejects.toThrow('redirect /');
    expect(rpc).not.toHaveBeenCalled();
  });

  it("prefetches only the URL's list, its counts and the open job", async () => {
    profiles.items = [profile(true)];
    const J = '99999999-9999-4999-8999-999999999999';
    await renderPage({ list: 'review', tab: '7d', job: J });
    const calls = (fn: string) => rpc.mock.calls.filter(([f]) => f === fn);
    expect(calls('match_list_page')).toHaveLength(1);
    expect(calls('match_list_page')[0][1]).toMatchObject({
      p_scope: 'posts',
      p_list: 'review',
      p_window: '7d',
      p_profile_id: P1,
      p_after_job: null,
      p_limit: 20,
    });
    expect(calls('match_list_counts')).toHaveLength(1);
    expect(calls('match_list_counts')[0][1]).toMatchObject({
      p_scope: 'posts',
      p_profile_id: P1,
    });
    expect(calls('post_junk_list')).toHaveLength(0);
    // No read of every list: a match_details call names its jobs.
    for (const [, args] of calls('match_details'))
      expect(args.p_job_id ?? args.p_job_ids).toBeTruthy();
    expect(calls('match_details')).toHaveLength(1);
    expect(calls('match_details')[0][1]).toMatchObject({ p_job_id: J });
    expect(calls('post_details')).toHaveLength(1);
    expect(viewProps.last).not.toBeNull();
  });

  it('reads no job detail without a job in the URL', async () => {
    profiles.items = [profile(true)];
    await renderPage();
    const fns = rpc.mock.calls.map(([f]) => f).sort();
    expect(fns).toEqual(['match_list_counts', 'match_list_page']);
  });

  it('a foreign profile in the URL prefetches the default profile', async () => {
    profiles.items = [profile(true)];
    await renderPage({ profile: '22222222-2222-4222-8222-222222222222' });
    expect(rpc).toHaveBeenCalledWith(
      'match_list_page',
      expect.objectContaining({ p_profile_id: P1 }),
    );
  });

  // A decision inherited through a linked group opens the copy that holds it.
  it("redirects a decided post to its group's decided copy in Applications", async () => {
    profiles.items = [profile(true)];
    const J = '99999999-9999-4999-8999-999999999999';
    const L = '88888888-8888-4888-8888-888888888888';
    rpc.mockImplementation(
      async (fn: string, args: Record<string, unknown>) => {
        if (fn === 'match_details' && args.p_job_id === J)
          return {
            data: [
              {
                jobId: J,
                matchId: 'm',
                profileId: P1,
                kind: 'post_role',
                outcome: 'qualified',
                closed: false,
                decisionStatus: 'applied',
              },
            ],
            error: null,
          };
        if (fn === 'group_decision_job') return { data: L, error: null };
        return { data: [], error: null };
      },
    );
    await expect(renderPage({ job: J })).rejects.toThrow(
      `redirect /applications?job=${L}`,
    );
    expect(rpc).toHaveBeenCalledWith('group_decision_job', { p_job_id: J });
  });

  it('reads no group decision for an undecided post', async () => {
    profiles.items = [profile(true)];
    await renderPage({ job: '99999999-9999-4999-8999-999999999999' });
    expect(rpc).not.toHaveBeenCalledWith(
      'group_decision_job',
      expect.anything(),
    );
  });

  it('passes the paused notice to the view', async () => {
    profiles.items = [profile(true)];
    engine.searchesState.mockResolvedValue({
      kind: 'ok',
      data: {
        board: { paused: false, lastActiveAt: null },
        indeed: { paused: false, lastActiveAt: null },
        posts: {
          paused: true,
          lastActiveAt: '2026-11-27T17:41:00.000Z',
          gmail: 'none',
        },
      },
    });
    // act lets the streamed (async) notice settle.
    await act(async () => {
      await renderPage();
    });
    expect(
      await screen.findByRole('button', { name: 'Resume post searches' }),
    ).toBeTruthy();
  });

  it('renders without waiting on the engine', async () => {
    profiles.items = [profile(true)];
    engine.searchesState.mockReturnValue(new Promise(() => undefined));
    await renderPage();
    expect(screen.getByRole('heading', { name: 'Social posts' })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Resume post searches' }),
    ).toBeNull();
  });
});
