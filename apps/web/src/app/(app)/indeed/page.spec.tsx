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
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({
    auth: { getClaims: async () => ({ data: { claims: { sub: 'u1' } } }) },
  }),
}));
const reads = vi.hoisted(() => ({ qualified: [] as unknown[] }));
vi.mock('@/lib/matches/load', () => ({
  loadMatches: async (_s: unknown, { outcome }: { outcome: string }) =>
    outcome === 'qualified' ? reads.qualified : [],
}));
vi.mock('@/lib/matches/postings', () => ({ loadPostings: async () => [] }));
vi.mock('@/lib/matches/selected', () => ({
  selectedRows: async () => null,
  decidedJobHref: () => null,
  decidedJobId: async () => null,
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
    jobs: { jobId: string }[];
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

const row = (jobId: string, ...channels: string[]) => ({
  jobId,
  matchId: `m-${jobId}`,
  profileId: 'p1',
  kind: 'job',
  outcome: 'qualified',
  closed: false,
  decisionStatus: null,
  postedAt: new Date().toISOString(),
  firstSeenAt: new Date().toISOString(),
  channels,
});

beforeEach(() => {
  vi.clearAllMocks();
  reads.qualified = [];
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

const renderPage = async (sp: Record<string, string> = {}) =>
  render(await Page({ searchParams: Promise.resolve(sp) }));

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
  });

  it('gives the view the /indeed base path', async () => {
    await renderPage();
    expect(viewProps.last?.basePath).toBe('/indeed');
  });

  it('lists only Indeed jobs', async () => {
    reads.qualified = [
      row('board-job', 'LINKEDIN_JOB_BOARD'),
      row('indeed-job', 'INDEED'),
      row('shared-job', 'LINKEDIN_JOB_BOARD', 'INDEED'),
    ];
    await renderPage();
    expect(viewProps.last?.jobs.map((j) => j.jobId).sort()).toEqual([
      'indeed-job',
      'shared-job',
    ]);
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
