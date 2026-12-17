import { QueryClientProvider } from '@tanstack/react-query';
import { makeQueryClient } from '@/lib/lists/query-client';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Page from './page';

const engine = vi.hoisted(() => ({ searchesState: vi.fn() }));
vi.mock('@/lib/engine/server', () => ({ engineClient: async () => engine }));
const redirect = vi.hoisted(() =>
  vi.fn((to: string) => {
    throw new Error(`redirect ${to}`);
  }),
);
vi.mock('next/navigation', () => ({
  redirect,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
/** The server client's reads; every call is recorded. */
const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({
    auth: { getClaims: async () => ({ data: { claims: { sub: 'u1' } } }) },
    rpc,
  }),
}));
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({ rpc }),
}));
const P1 = '11111111-1111-4111-8111-111111111111';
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
vi.mock('../searches-actions', () => ({ resumeSearchesAction: vi.fn() }));
vi.mock('../actions', () => ({
  decideReviewAction: vi.fn(),
  decideJobAction: vi.fn(),
  clearJobDecisionAction: vi.fn(),
  reportMismatchAction: vi.fn(),
}));

const profile = (over: Record<string, unknown> = {}) => ({
  id: P1,
  position: 'Engineer',
  state: 'published',
  postSearch: false,
  boardSearch: true,
  indeedSearch: false,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockReset();
  rpc.mockResolvedValue({ data: [], error: null });
  profiles.items = [profile()];
  window.history.replaceState(null, '', '/');
});
afterEach(cleanup);

/** The (app) layout's query provider wraps the page. */
const renderPage = async (sp: Record<string, string> = {}) =>
  render(await Page({ searchParams: Promise.resolve(sp) }), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={makeQueryClient()}>
        {children}
      </QueryClientProvider>
    ),
  });

const J = '99999999-9999-4999-8999-999999999999';

/** The open job's rows, as `match_details` returns them for one job. */
const jobRow = (channels: string[], over: Record<string, unknown> = {}) => ({
  jobId: J,
  matchId: 'm-J',
  profileId: P1,
  kind: 'job',
  outcome: 'qualified',
  closed: false,
  decisionStatus: null,
  postedAt: new Date().toISOString(),
  firstSeenAt: new Date().toISOString(),
  channels,
  ...over,
});

/** `match_details` for the open job answers `rows`; every other read is empty. */
const openJobRows = (rows: unknown[]) =>
  rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) =>
    fn === 'match_details' && args.p_job_id === J
      ? { data: rows, error: null }
      : { data: [], error: null },
  );

const calls = (fn: string) => rpc.mock.calls.filter(([f]) => f === fn);

const resumeButton = () =>
  screen.queryByRole('button', { name: 'Resume job board searches' });

describe('Matches page', () => {
  it('streams in the notice when searches are paused', async () => {
    engine.searchesState.mockResolvedValue({
      kind: 'ok',
      data: {
        board: { paused: true, lastActiveAt: '2026-11-20T10:00:00.000Z' },
        indeed: { paused: false, lastActiveAt: null },
        posts: { paused: false, lastActiveAt: null, gmail: 'none' },
      },
    });
    // The notice is an async server component: its read settles inside act, so React retries it.
    await act(async () => {
      await renderPage();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(
      await screen.findByRole('button', { name: 'Resume job board searches' }),
    ).toBeTruthy();
  });

  it('Matches loads without waiting on the engine', async () => {
    // Never settles: an engine that hangs.
    engine.searchesState.mockReturnValue(new Promise(() => undefined));
    await renderPage();
    expect(screen.getByRole('heading', { name: 'Matches' })).toBeTruthy();
    expect(resumeButton()).toBeNull();
  });

  it('Matches loads when the state read fails', async () => {
    engine.searchesState.mockResolvedValue({ kind: 'unauthorized' });
    await renderPage();
    expect(screen.getByRole('heading', { name: 'Matches' })).toBeTruthy();
    await vi.waitFor(() => expect(engine.searchesState).toHaveBeenCalled());
    expect(resumeButton()).toBeNull();
  });

  it('Matches loads when the state read throws', async () => {
    engine.searchesState.mockRejectedValue(new Error('down'));
    await renderPage();
    expect(screen.getByRole('heading', { name: 'Matches' })).toBeTruthy();
    expect(resumeButton()).toBeNull();
  });
});

describe('Matches page reads', () => {
  beforeEach(() =>
    engine.searchesState.mockResolvedValue({ kind: 'unauthorized' }),
  );

  it("prefetches only the URL's list, its counts and sources", async () => {
    // The server's reads only: the browser may read more once it renders.
    await Page({
      searchParams: Promise.resolve({
        list: 'review',
        tab: '7d',
        source: 'LINKEDIN_JOB_BOARD_CHEAP',
        job: J,
      }),
    });
    expect(calls('match_list_page')).toHaveLength(1);
    // A trial channel in the URL is the LinkedIn source it belongs to.
    expect(calls('match_list_page')[0][1]).toMatchObject({
      p_scope: 'board',
      p_list: 'review',
      p_window: '7d',
      p_profile_id: P1,
      p_source: 'LINKEDIN_JOB_BOARD',
      p_after_job: null,
      p_limit: 20,
    });
    expect(calls('match_list_counts')).toHaveLength(1);
    expect(calls('match_list_counts')[0][1]).toMatchObject({
      p_scope: 'board',
      p_profile_id: P1,
      p_source: 'LINKEDIN_JOB_BOARD',
    });
    // The source options ignore the source.
    expect(calls('match_list_sources')).toHaveLength(1);
    expect(calls('match_list_sources')[0][1]).toEqual({
      p_scope: 'board',
      p_list: 'review',
      p_profile_id: P1,
    });
    // No read of every match: a match_details call names its job.
    expect(calls('match_details')).toHaveLength(1);
    expect(calls('match_details')[0][1]).toMatchObject({ p_job_id: J });
    expect(calls('job_postings')).toEqual([['job_postings', { p_job_id: J }]]);
  });

  it('reads no job detail without a job in the URL', async () => {
    await renderPage();
    const fns = rpc.mock.calls.map(([f]) => f).sort();
    expect(fns).toEqual([
      'match_list_counts',
      'match_list_page',
      'match_list_sources',
    ]);
  });

  it('a foreign profile in the URL prefetches the default profile', async () => {
    await renderPage({ profile: '22222222-2222-4222-8222-222222222222' });
    expect(calls('match_list_page')[0][1]).toMatchObject({
      p_profile_id: P1,
    });
  });

  it('a draft profile prefetches no list', async () => {
    profiles.items = [profile({ state: 'draft' })];
    await renderPage();
    expect(rpc).not.toHaveBeenCalled();
    expect(screen.getByText("This profile isn't live yet")).toBeTruthy();
  });
});

describe('Matches page source switch', () => {
  beforeEach(() =>
    engine.searchesState.mockResolvedValue({ kind: 'unauthorized' }),
  );

  it('has no switch when no profile has post search on', async () => {
    await renderPage();
    expect(screen.queryByRole('link', { name: 'Social posts' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Job board' })).toBeNull();
  });

  it('shows the switch, Job board current, when a profile has post search on', async () => {
    profiles.items = [profile({ postSearch: true })];
    await renderPage();
    expect(
      screen
        .getByRole('link', { name: 'Job board' })
        .getAttribute('aria-current'),
    ).toBe('page');
    expect(
      screen.getByRole('link', { name: 'Social posts' }).getAttribute('href'),
    ).toBe('/posts');
  });

  it('shows the switch when only Indeed is on', async () => {
    profiles.items = [profile({ boardSearch: false, indeedSearch: true })];
    await renderPage();
    expect(screen.getByRole('link', { name: 'Indeed' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Social posts' })).toBeNull();
  });
});

describe('Matches page listing sources', () => {
  beforeEach(() =>
    engine.searchesState.mockResolvedValue({ kind: 'unauthorized' }),
  );

  it('tells the user no listing source is on when every published profile has the board and Indeed off', async () => {
    profiles.items = [
      profile({ postSearch: true, boardSearch: false, indeedSearch: false }),
    ];
    await renderPage();
    expect(await screen.findByText('No job board search is on')).toBeTruthy();
    expect(
      screen.getByText(
        'Turn on LinkedIn or Indeed for a profile in Preferences.',
      ),
    ).toBeTruthy();
  });

  it('does not say it when a published profile has the board on', async () => {
    await renderPage();
    expect(
      await screen.findByText('No matches in the last 7 days'),
    ).toBeTruthy();
    expect(screen.queryByText(/No job board search is on/)).toBeNull();
  });
});

describe('Matches page redirects', () => {
  beforeEach(() =>
    engine.searchesState.mockResolvedValue({ kind: 'unauthorized' }),
  );

  it('redirects an Indeed-only job link to the Indeed tab', async () => {
    openJobRows([jobRow(['INDEED'], { outcome: 'review' })]);
    await expect(renderPage({ job: J, list: 'review' })).rejects.toThrow(
      `redirect /indeed?job=${J}&list=review`,
    );
  });

  it('keeps a shared job link on the job board', async () => {
    openJobRows([jobRow(['LINKEDIN_JOB_BOARD', 'INDEED'])]);
    await renderPage({ job: J });
    expect(redirect).not.toHaveBeenCalled();
  });

  // A decision inherited through a linked group opens the copy that holds it.
  it("redirects a decided job to its group's decided copy in Applications", async () => {
    const L = '88888888-8888-4888-8888-888888888888';
    rpc.mockImplementation(
      async (fn: string, args: Record<string, unknown>) => {
        if (fn === 'match_details' && args.p_job_id === J)
          return {
            data: [
              jobRow(['LINKEDIN_JOB_BOARD'], { decisionStatus: 'applied' }),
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

  it('reads no group decision for an undecided job', async () => {
    openJobRows([jobRow(['LINKEDIN_JOB_BOARD'])]);
    await renderPage({ job: J });
    expect(calls('group_decision_job')).toHaveLength(0);
  });
});
