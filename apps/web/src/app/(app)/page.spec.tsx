import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Page from './page';

const engine = vi.hoisted(() => ({ searchesState: vi.fn() }));
vi.mock('@/lib/engine/server', () => ({ engineClient: async () => engine }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({
    auth: { getClaims: async () => ({ data: { claims: { sub: 'u1' } } }) },
  }),
}));
vi.mock('@/lib/matches/load', () => ({ loadMatches: async () => [] }));
vi.mock('@/lib/matches/postings', () => ({ loadPostings: async () => [] }));
vi.mock('@/lib/matches/selected', () => ({
  selectedRows: async () => null,
  decidedJobHref: () => null,
  decidedJobId: async () => null,
}));
const profiles = vi.hoisted(() => ({
  items: [
    {
      id: 'p1',
      position: 'Engineer',
      state: 'published',
      postSearch: false,
      boardSearch: true,
      indeedSearch: false,
    },
  ],
}));
vi.mock('./preferences/data', () => ({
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
vi.mock('./searches-actions', () => ({ resumeSearchesAction: vi.fn() }));
vi.mock('./actions', () => ({
  decideReviewAction: vi.fn(),
  decideJobAction: vi.fn(),
  clearJobDecisionAction: vi.fn(),
  reportMismatchAction: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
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
});
afterEach(cleanup);

const renderPage = async () =>
  render(await Page({ searchParams: Promise.resolve({}) }));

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
    await renderPage();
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
    profiles.items = [
      {
        id: 'p1',
        position: 'Engineer',
        state: 'published',
        postSearch: true,
        boardSearch: true,
        indeedSearch: false,
      },
    ];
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
});

describe('Matches page listing sources', () => {
  beforeEach(() =>
    engine.searchesState.mockResolvedValue({ kind: 'unauthorized' }),
  );

  it('tells the user no listing source is on when every published profile has the board and Indeed off', async () => {
    profiles.items = [
      {
        id: 'p1',
        position: 'Engineer',
        state: 'published',
        postSearch: true,
        boardSearch: false,
        indeedSearch: false,
      },
    ];
    await renderPage();
    expect(screen.getByText('No job board search is on')).toBeTruthy();
    expect(
      screen.getByText(
        'Turn on LinkedIn or Indeed for a profile in Preferences.',
      ),
    ).toBeTruthy();
  });

  it('does not say it when a published profile has the board on', async () => {
    await renderPage();
    expect(screen.queryByText(/No job board search is on/)).toBeNull();
  });
});
