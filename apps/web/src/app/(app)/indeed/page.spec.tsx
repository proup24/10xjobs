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
  last: null as null | {
    notice: ReactNode;
    basePath?: string;
  },
}));
vi.mock('@/components/matches/matches-view', () => ({
  MatchesView: (props: NonNullable<typeof viewProps.last>) => {
    viewProps.last = props;
    return (
      <>
        <h1>Matches</h1>
        {props.notice}
      </>
    );
  },
}));
vi.mock('../searches-actions', () => ({ resumeSearchesAction: vi.fn() }));
vi.mock('../actions', () => ({
  decideReviewAction: vi.fn(),
  decideJobAction: vi.fn(),
  clearJobDecisionAction: vi.fn(),
  reportMismatchAction: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockReset();
  rpc.mockResolvedValue({ data: [], error: null });
  profiles.items = [
    {
      id: 'p1',
      position: 'Engineer',
      state: 'published',
      postSearch: false,
      boardSearch: false,
      indeedSearch: true,
    },
  ];
  engine.searchesState.mockResolvedValue({ kind: 'unauthorized' });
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

describe('Indeed page', () => {
  it('redirects to the job board when no profile has Indeed on', async () => {
    profiles.items = [
      {
        id: 'p1',
        position: 'Engineer',
        state: 'published',
        postSearch: false,
        boardSearch: true,
        indeedSearch: false,
      },
    ];
    await expect(renderPage({ tab: '7d' })).rejects.toThrow(
      'redirect /?tab=7d',
    );
    await expect(renderPage()).rejects.toThrow('redirect /');
    // Nothing is read for a tab that is not offered.
    expect(rpc).not.toHaveBeenCalled();
  });

  it('gives the view the /indeed base path', async () => {
    await renderPage();
    expect(viewProps.last?.basePath).toBe('/indeed');
  });

  it('prefetches the Indeed list, its counts and sources', async () => {
    await renderPage({ tab: '7d' });
    const fns = rpc.mock.calls.map(([f]) => f).sort();
    expect(fns).toEqual([
      'match_list_counts',
      'match_list_page',
      'match_list_sources',
    ]);
    for (const [, args] of rpc.mock.calls)
      expect(args).toMatchObject({ p_scope: 'indeed', p_profile_id: 'p1' });
    expect(
      rpc.mock.calls.find(([f]) => f === 'match_list_page')?.[1],
    ).toMatchObject({ p_list: 'matches', p_window: '7d' });
  });

  it('passes the indeed notice', async () => {
    engine.searchesState.mockResolvedValue({
      kind: 'ok',
      data: {
        board: { paused: false, lastActiveAt: null },
        indeed: { paused: true, lastActiveAt: '2026-11-27T17:41:00.000Z' },
        posts: { paused: false, lastActiveAt: null, gmail: 'none' },
      },
    });
    await act(async () => {
      await renderPage();
    });
    expect(
      await screen.findByRole('button', { name: 'Resume Indeed searches' }),
    ).toBeTruthy();
  });

  it('renders without waiting on the engine', async () => {
    engine.searchesState.mockReturnValue(new Promise(() => undefined));
    await renderPage();
    expect(screen.getByRole('heading', { name: 'Matches' })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Resume Indeed searches' }),
    ).toBeNull();
  });
});
