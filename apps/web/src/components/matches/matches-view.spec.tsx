import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobDetail } from '@/lib/lists/job-detail';
import {
  countsKey,
  jobKey,
  listKey,
  sourcesKey,
  type ListName,
  type ListParams,
} from '@/lib/lists/keys';
import { makeQueryClient } from '@/lib/lists/query-client';
import { groupByJob, type MatchRow } from '@/lib/matches/group';
import { viewStateHref, type ViewState } from '@/lib/matches/view-state';
import { MatchesView } from './matches-view';
import { NOW, P1, P2, hoursAgo, labels, matchRow } from './test-fixtures';

const push = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
// A stand-in for Next's sync: useSearchParams follows pushState and popstate.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh }),
  useSearchParams: () => {
    const [s, set] = useState(() => window.location.search);
    useEffect(() => {
      const on = () => set(window.location.search);
      const orig = window.history.pushState;
      window.history.pushState = function (
        ...a: Parameters<History['pushState']>
      ) {
        orig.apply(this, a);
        on();
      };
      window.addEventListener('popstate', on);
      return () => {
        window.history.pushState = orig;
        window.removeEventListener('popstate', on);
      };
    }, []);
    return new URLSearchParams(s);
  },
}));
/** The browser client's reads; every call is recorded. */
const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({ rpc }),
}));
const decideReviewAction = vi.hoisted(() => vi.fn());
const decideJobAction = vi.hoisted(() => vi.fn());
const clearJobDecisionAction = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/actions', () => ({
  decideReviewAction,
  decideJobAction,
  clearJobDecisionAction,
  reportMismatchAction: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

let qc = makeQueryClient();
beforeEach(() => {
  qc = makeQueryClient();
  qc.setDefaultOptions({
    queries: { ...qc.getDefaultOptions().queries, retry: false },
  });
  rpc.mockReset();
  rpc.mockResolvedValue({ data: [], error: null });
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  cleanup();
  push.mockClear();
  refresh.mockClear();
  decideReviewAction.mockReset();
  decideJobAction.mockReset();
  clearJobDecisionAction.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});

const render = (ui: ReactElement) =>
  rtlRender(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    ),
  });

type Profile = { id: string; label: string; state: 'draft' | 'published' };
const ONE: Profile[] = [
  { id: P1, label: 'Full-stack engineer', state: 'published' },
];
const TWO: Profile[] = [
  ...ONE,
  { id: P2, label: 'Backend engineer', state: 'published' },
];

const J1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const J2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const J3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const JR = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const FRESH = matchRow({
  jobId: J1,
  title: 'Fresh job',
  postedAt: hoursAgo(1),
});
const MID = matchRow({ jobId: J2, title: 'Mid job', postedAt: hoursAgo(5) });
const OLD = matchRow({ jobId: J3, title: 'Old job', postedAt: hoursAgo(50) });
/** Newest posted first, as the server pages them. */
const ROWS: MatchRow[] = [FRESH, MID, OLD];
const REVIEW: MatchRow[] = [
  matchRow({
    jobId: JR,
    matchId: 'm-rev',
    title: 'Review job',
    outcome: 'review',
    reviewRule: 'seniority',
    reviewField: 'seniority',
    postedAt: hoursAgo(2),
  }),
];

const DAY_MS = 24 * 3600_000;
const in24h = (rows: MatchRow[]) =>
  rows.filter(
    (r) =>
      new Date(NOW).getTime() - new Date(r.postedAt ?? 0).getTime() <= DAY_MS,
  );

const params = (over: Partial<ListParams> = {}): ListParams => ({
  scope: 'board',
  list: 'matches',
  window: '24h',
  profile: P1,
  source: 'all',
  sort: 'recent',
  ...over,
});

/** One cached first page, as the server prefetch or an earlier visit leaves it. */
function seedList(p: ListParams, rows: MatchRow[]) {
  qc.setQueryData(listKey(p), {
    pages: [
      {
        items: [],
        jobs: groupByJob(rows),
        extras: {},
        failedReasons: {},
        next: null,
      },
    ],
    pageParams: [null],
  });
}

type Counts = Record<ListName, { '24h': number; '7d': number }>;
const countsOf = (rows: MatchRow[], review: MatchRow[]): Counts => ({
  matches: { '24h': in24h(rows).length, '7d': rows.length },
  held: { '24h': 0, '7d': 0 },
  review: { '24h': in24h(review).length, '7d': review.length },
  disqualified: { '24h': 0, '7d': 0 },
  junk: { '24h': 0, '7d': 0 },
});

const LINKEDIN = [{ value: 'LINKEDIN_JOB_BOARD', label: 'LinkedIn' }];

function renderView(
  initial: Partial<ViewState> = {},
  opts: {
    rows?: MatchRow[];
    reviewRows?: MatchRow[];
    profiles?: Profile[];
    selected?: MatchRow[];
    notice?: ReactNode;
    basePath?: '/' | '/indeed';
    listingSearchesOff?: boolean;
    sources?: { value: string; label: string }[];
    /** Counts seeded for the matches list, in place of those the rows give. */
    matchesCounts?: { '24h': number; '7d': number };
    /** Leave these out of the cache. */
    unseeded?: ('list' | 'counts' | 'sources')[];
  } = {},
) {
  const profiles = opts.profiles ?? ONE;
  const state: ViewState = {
    list: 'matches',
    tab: '24h',
    profile: P1,
    source: 'all',
    job: null,
    sort: 'recent',
    ...initial,
  };
  const basePath = opts.basePath ?? '/';
  window.history.replaceState(
    null,
    '',
    viewStateHref(state, { tab: '24h', profile: P1 }, basePath),
  );
  const scope = basePath === '/indeed' ? 'indeed' : 'board';
  const rows = opts.rows ?? ROWS;
  const review = opts.reviewRows ?? [];
  const source =
    state.source === 'LINKEDIN_JOB_BOARD_CHEAP'
      ? 'LINKEDIN_JOB_BOARD'
      : state.source;
  const p = params({
    scope,
    list: state.list,
    window: state.tab,
    profile: state.profile,
    source,
  });
  const all = state.list === 'review' ? review : rows;
  if (!opts.unseeded?.includes('list'))
    seedList(p, state.tab === '24h' ? in24h(all) : all);
  if (!opts.unseeded?.includes('counts'))
    qc.setQueryData(countsKey(p), {
      ...countsOf(rows, review),
      ...(opts.matchesCounts && { matches: opts.matchesCounts }),
    });
  if (!opts.unseeded?.includes('sources'))
    qc.setQueryData(sourcesKey(p), opts.sources ?? LINKEDIN);
  if (state.job) {
    const detail: JobDetail = {
      rows: opts.selected ?? [],
      details: null,
      handEmail: null,
      rescues: [],
      postings: [],
      decision: null,
      email: null,
    };
    qc.setQueryData(jobKey(scope, state.job), detail);
  }
  render(
    <MatchesView
      profiles={profiles}
      labels={labels}
      now={NOW}
      userId="u1"
      notice={opts.notice}
      basePath={opts.basePath}
      listingSearchesOff={opts.listingSearchesOff}
    />,
  );
}

const rowLinks = (name = 'Matches') =>
  within(screen.getByRole('list', { name })).getAllByRole('link');

const url = () => window.location.pathname + window.location.search;

const fns = () => rpc.mock.calls.map(([fn]) => fn);

// Base UI commits a mouse pick only when the press started on the item.
async function pickList(name: string) {
  fireEvent.click(screen.getByRole('combobox', { name: 'List' }));
  const item = await screen.findByRole('option', { name });
  fireEvent.pointerDown(item, { pointerType: 'mouse' });
  fireEvent.click(item);
}

/** The List select's current label, with its count. */
const listLabel = () =>
  screen.getByRole('combobox', { name: 'List' }).textContent;

async function options(combobox: string) {
  fireEvent.click(screen.getByRole('combobox', { name: combobox }));
  const found = await screen.findAllByRole('option');
  return found.map((o) => o.textContent);
}

describe('MatchesView on the query layer', () => {
  it('opening a job reads its detail and not the list', async () => {
    renderView();
    fireEvent.click(rowLinks()[1]);
    expect(url()).toBe(`/?job=${J2}`);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(
        'match_details',
        expect.objectContaining({ p_job_id: J2 }),
      ),
    );
    expect(rpc).toHaveBeenCalledWith('job_postings', { p_job_id: J2 });
    expect(fns()).not.toContain('match_list_page');
    expect(fns()).not.toContain('match_list_counts');
    expect(fns()).not.toContain('match_list_sources');
    expect(push).not.toHaveBeenCalled();
    // The browser's back closes it again, from the URL alone.
    act(() => {
      window.history.replaceState(null, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() =>
      expect(screen.queryByRole('link', { current: 'true' })).toBeNull(),
    );
    expect(fns()).not.toContain('match_list_page');
  });

  it('the source filter changes the list key and the counts', async () => {
    renderView(
      {},
      { sources: [...LINKEDIN, { value: 'ASHBY', label: 'Ashby' }] },
    );
    fireEvent.click(screen.getByRole('combobox', { name: 'Source' }));
    const ashby = await screen.findByRole('option', { name: 'Ashby' });
    fireEvent.pointerDown(ashby, { pointerType: 'mouse' });
    fireEvent.click(ashby);
    expect(url()).toBe('/?source=ASHBY');
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(
        'match_list_page',
        expect.objectContaining({
          p_scope: 'board',
          p_list: 'matches',
          p_window: '24h',
          p_source: 'ASHBY',
        }),
      ),
    );
    expect(rpc).toHaveBeenCalledWith('match_list_counts', {
      p_scope: 'board',
      p_profile_id: P1,
      p_source: 'ASHBY',
    });
    // The source options ignore the source: the cached ones serve.
    expect(fns()).not.toContain('match_list_sources');
    expect(
      qc.getQueryState(listKey(params({ source: 'ASHBY' })))?.status,
    ).toBeDefined();
  });

  it('list select counts show – until counts arrive', async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === 'match_list_counts'
        ? new Promise(() => undefined)
        : { data: [], error: null },
    );
    renderView({}, { unseeded: ['counts'] });
    expect(listLabel()).toContain('Matches (–)');
    expect(screen.getByRole('tab', { name: 'Last 24 hours (–)' })).toBeTruthy();
    expect(await options('List')).toEqual(['Matches (–)', 'Review (–)']);
  });

  it('a decision on the board edits the cache and never refreshes the router', async () => {
    decideJobAction.mockResolvedValue({ status: 'saved' });
    // The refetches after the save stay pending: what shows is the cache edit.
    rpc.mockImplementation(async (fn: string) =>
      fn === 'match_list_page' || fn === 'match_list_counts'
        ? new Promise(() => undefined)
        : { data: [], error: null },
    );
    renderView({ job: J1 }, { selected: [FRESH] });
    fireEvent.click(screen.getByRole('button', { name: 'Applied' }));
    await waitFor(() => expect(url()).toBe(`/?job=${J2}`));
    expect(decideJobAction).toHaveBeenCalledWith({
      jobId: J1,
      status: 'applied',
    });
    expect(
      rowLinks().map((l) => within(l).getByRole('heading').textContent),
    ).toEqual(['Mid job']);
    expect(listLabel()).toContain('Matches (2)');
    expect(refresh).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    // Undo puts it back, again without the router.
    clearJobDecisionAction.mockResolvedValue({ status: 'saved' });
    // Its refetch stays pending too: not awaited.
    act(() => {
      void toast.success.mock.calls[0][1].action.onClick();
    });
    await waitFor(() => expect(clearJobDecisionAction).toHaveBeenCalled());
    expect(clearJobDecisionAction).toHaveBeenCalledWith(J1);
    await waitFor(() =>
      expect(
        rowLinks().map((l) => within(l).getByRole('heading').textContent),
      ).toEqual(['Fresh job', 'Mid job']),
    );
    expect(refresh).not.toHaveBeenCalled();
  });

  it('a failed list read offers Retry', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    rpc.mockImplementation(async (fn: string) =>
      fn === 'match_list_page'
        ? { data: null, error: { code: 'XX000', message: 'boom' } }
        : { data: [], error: null },
    );
    renderView({}, { unseeded: ['list'] });
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
    err.mockRestore();
  });
});

describe('MatchesView counts', () => {
  const failingCounts = () => {
    let fail = true;
    rpc.mockImplementation(async (fn: string) => {
      if (fn === 'match_list_counts' && fail)
        return { data: null, error: { code: 'XX000', message: 'boom' } };
      if (fn === 'match_list_counts')
        return {
          data: [{ list: 'matches', count24h: 2, count7d: 3 }],
          error: null,
        };
      if (fn === 'match_list_page' && fail)
        return { data: null, error: { code: 'XX000', message: 'boom' } };
      return { data: [], error: null };
    });
    return () => (fail = false);
  };

  it("the list's Retry also reads the failed counts again", async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const recover = failingCounts();
    renderView({}, { unseeded: ['list', 'counts'] });
    const retry = await screen.findByRole('button', { name: 'Retry' });
    await waitFor(() =>
      expect(qc.getQueryState(countsKey(params()))?.status).toBe('error'),
    );
    expect(listLabel()).toContain('Matches (–)');
    recover();
    fireEvent.click(retry);
    await waitFor(() => expect(listLabel()).toContain('Matches (3)'));
    err.mockRestore();
  });

  it('failed counts read again when the window regains focus', async () => {
    const recover = failingCounts();
    renderView({}, { unseeded: ['counts'] });
    await waitFor(() =>
      expect(qc.getQueryState(countsKey(params()))?.status).toBe('error'),
    );
    recover();
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(listLabel()).toContain('Matches (3)'));
    focusManager.setFocused(undefined);
  });

  it('a draft profile shows no count tabs and reads no counts', () => {
    renderView(
      {},
      {
        profiles: [{ id: P1, label: 'Full-stack engineer', state: 'draft' }],
        rows: [],
        unseeded: ['list', 'counts', 'sources'],
      },
    );
    expect(screen.queryByRole('combobox', { name: 'List' })).toBeNull();
    expect(screen.queryByRole('tablist', { name: 'Posted' })).toBeNull();
    expect(screen.queryByText(/–/)).toBeNull();
    expect(fns()).not.toContain('match_list_counts');
  });
});

describe('MatchesView actor badges', () => {
  it('shows both actors on a job found by both, harvestapi first', () => {
    renderView(
      {},
      {
        rows: [
          matchRow({
            jobId: J1,
            title: 'Both job',
            postedAt: hoursAgo(1),
            channels: ['LINKEDIN_JOB_BOARD_CHEAP', 'LINKEDIN_JOB_BOARD'],
          }),
        ],
      },
    );
    const a = screen.getByText('LinkedIn · harvestapi');
    const b = screen.getByText('LinkedIn · cheap_scraper');
    expect(
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe('MatchesView lists', () => {
  it('counts both lists in the List select', async () => {
    renderView({}, { reviewRows: REVIEW });
    expect(await options('List')).toEqual(['Matches (3)', 'Review (1)']);
  });

  it('puts the Profile select before the List select', () => {
    renderView({}, { profiles: TWO });
    const profile = screen.getByRole('combobox', { name: 'Profile' });
    const list = screen.getByRole('combobox', { name: 'List' });
    expect(
      profile.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('switches to the review list in the URL, closing the open job', async () => {
    renderView({ job: J2 }, { reviewRows: REVIEW, selected: [MID] });
    await pickList('Review (1)');
    expect(url()).toBe('/?list=review');
  });

  it('picking the current list changes nothing', async () => {
    renderView({ job: J2 }, { reviewRows: REVIEW, selected: [MID] });
    await pickList('Matches (3)');
    expect(url()).toBe(`/?job=${J2}`);
    expect(
      screen.getByRole('heading', { name: 'Mid job', level: 2 }),
    ).toBeTruthy();
  });

  it('lists the review jobs on the review list', () => {
    renderView({ list: 'review' }, { reviewRows: REVIEW });
    const links = rowLinks('Review');
    expect(links).toHaveLength(1);
    expect(within(links[0]).getByRole('heading').textContent).toBe(
      'Review job',
    );
  });

  it('says there is nothing to review', () => {
    renderView({ list: 'review', tab: '7d' });
    expect(
      screen.getByText('Nothing to review from 1–7 days ago'),
    ).toBeTruthy();
  });

  it('records a decision, then closes the job', async () => {
    decideReviewAction.mockResolvedValue({ status: 'saved' });
    renderView(
      { list: 'review', job: JR },
      { reviewRows: REVIEW, selected: REVIEW },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Move to matches' }));
    await waitFor(() => expect(url()).toBe('/?list=review'));
    expect(decideReviewAction).toHaveBeenCalledWith({
      matchId: 'm-rev',
      choice: 'qualified',
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('offers no review choice on the matches list', () => {
    renderView({ job: J2 }, { selected: [MID] });
    expect(
      screen.queryByRole('button', { name: 'Move to matches' }),
    ).toBeNull();
  });
});

describe('MatchesView', () => {
  it('lists rows in the order the server pages them', () => {
    renderView({ tab: '7d' });
    expect(
      rowLinks().map((l) => within(l).getByRole('heading').textContent),
    ).toEqual(['Fresh job', 'Mid job', 'Old job']);
  });

  it('links a row to its job, keeping tab, profile and source', () => {
    renderView(
      { tab: '7d', profile: P2, source: 'LINKEDIN_JOB_BOARD' },
      { profiles: TWO, rows: ROWS.map((r) => ({ ...r, profileId: P2 })) },
    );
    expect(rowLinks()[0].getAttribute('href')).toBe(
      `/?tab=7d&profile=${P2}&source=LINKEDIN_JOB_BOARD&job=${J1}`,
    );
  });

  it('marks the selected row', () => {
    renderView({ job: J2 }, { selected: [MID] });
    const [fresh, mid] = rowLinks();
    expect(mid.getAttribute('aria-current')).toBe('true');
    expect(fresh.getAttribute('aria-current')).toBeNull();
  });

  it("shows the window's counts on the period tabs", () => {
    renderView();
    expect(screen.getByRole('tab', { name: 'Last 24 hours (2)' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: '1–7 days ago (1)' })).toBeTruthy();
    expect(rowLinks()).toHaveLength(2);
  });

  it('shows the week less 24 hours on the older tab', () => {
    renderView({}, { matchesCounts: { '24h': 3, '7d': 10 } });
    expect(screen.getByRole('tab', { name: 'Last 24 hours (3)' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: '1–7 days ago (7)' })).toBeTruthy();
    // The list count stays the whole week.
    expect(listLabel()).toContain('Matches (10)');
  });

  it('sorts Matches Recent by default; Top keeps tab, profile, source and job', async () => {
    renderView({ tab: '7d', source: 'LINKEDIN_JOB_BOARD', job: J1 });
    const sort = screen.getByRole('combobox', { name: 'Sort' });
    expect(sort.textContent).toContain('Recent');
    fireEvent.click(sort);
    const item = await screen.findByRole('option', { name: 'Top' });
    fireEvent.pointerDown(item, { pointerType: 'mouse' });
    fireEvent.click(item);
    expect(url()).toBe(`/?tab=7d&source=LINKEDIN_JOB_BOARD&job=${J1}&sort=top`);
  });

  it('has no sort on the Review list', () => {
    renderView({ list: 'review', tab: '7d' });
    expect(screen.queryByRole('combobox', { name: 'Sort' })).toBeNull();
  });

  it('switches tab through the URL', () => {
    renderView();
    fireEvent.click(screen.getByRole('tab', { name: /1–7 days ago/ }));
    expect(url()).toBe('/?tab=7d');
    expect(push).not.toHaveBeenCalled();
  });

  it('lists only LinkedIn as a source for LinkedIn-only data', async () => {
    renderView();
    expect(await options('Source')).toEqual(['All sources', 'LinkedIn']);
  });

  it("adds the URL's source when the list has none of it", async () => {
    renderView({ source: 'ASHBY' }, { rows: [] });
    expect(await options('Source')).toEqual([
      'All sources',
      'LinkedIn',
      'Ashby',
    ]);
  });

  it('reads a trial-channel source as LinkedIn, with no extra option', async () => {
    renderView({ source: 'LINKEDIN_JOB_BOARD_CHEAP' });
    expect(screen.queryByText('No matches for this filter')).toBeNull();
    expect(await options('Source')).toEqual(['All sources', 'LinkedIn']);
  });

  it('has no profile switcher for a single profile', () => {
    renderView();
    expect(screen.queryByRole('combobox', { name: 'Profile' })).toBeNull();
  });

  it('offers "All profiles" first with two published profiles', async () => {
    renderView({ profile: 'all' }, { profiles: TWO });
    expect(await options('Profile')).toEqual([
      'All profiles',
      'Full-stack engineer',
      'Backend engineer',
    ]);
  });

  it('in "All profiles" shows one row per job with a badge per profile', () => {
    renderView(
      { profile: 'all' },
      {
        profiles: TWO,
        rows: [
          matchRow({ jobId: J1, profileId: P1 }),
          matchRow({ jobId: J1, profileId: P2 }),
        ],
      },
    );
    const [row] = rowLinks();
    expect(rowLinks()).toHaveLength(1);
    expect(within(row).getByText('Full-stack engineer')).toBeTruthy();
    expect(within(row).getByText('Backend engineer')).toBeTruthy();
  });
});

describe('MatchesView empty states', () => {
  it('points a user with no profile to setup', () => {
    renderView({}, { profiles: [], rows: [] });
    expect(screen.getByText('No profile yet')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: /set up/i }).getAttribute('href'),
    ).toBe('/setup');
    expect(rpc).not.toHaveBeenCalled();
  });

  describe('the empty states still pick the right kind', () => {
    it('filtered: the source has nothing, all sources have jobs in the window', async () => {
      rpc.mockImplementation(
        async (fn: string, args: { p_source?: unknown }) =>
          fn === 'match_list_counts' && args.p_source === null
            ? {
                data: [{ list: 'matches', count24h: 2, count7d: 3 }],
                error: null,
              }
            : { data: [], error: null },
      );
      renderView({ source: 'ASHBY' }, { rows: [] });
      expect(
        await screen.findByText('No matches for this filter'),
      ).toBeTruthy();
      expect(
        screen
          .getByRole('link', { name: 'Clear filters' })
          .getAttribute('href'),
      ).toBe('/');
    });

    it('a source with nothing anywhere in the window: the plain empty state', async () => {
      renderView({ source: 'ASHBY' }, { rows: [] });
      expect(
        await screen.findByText('No matches in the last 24 hours'),
      ).toBeTruthy();
      expect(screen.queryByText('No matches for this filter')).toBeNull();
    });

    it('no listing search: says so on Matches, not on Review', () => {
      renderView({}, { rows: [], listingSearchesOff: true });
      expect(screen.getByText('No job board search is on')).toBeTruthy();
      cleanup();
      renderView(
        { list: 'review', tab: '7d' },
        { rows: [], listingSearchesOff: true },
      );
      expect(
        screen.getByText('Nothing to review from 1–7 days ago'),
      ).toBeTruthy();
    });

    it('the older tab with a source: the plain empty state when only the last 24 hours have jobs', async () => {
      rpc.mockImplementation(
        async (fn: string, args: { p_source?: unknown }) =>
          fn === 'match_list_counts' && args.p_source === null
            ? {
                data: [{ list: 'matches', count24h: 2, count7d: 2 }],
                error: null,
              }
            : { data: [], error: null },
      );
      renderView({ source: 'ASHBY', tab: '7d' }, { rows: [] });
      expect(
        await screen.findByText('No matches from 1–7 days ago'),
      ).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Clear filters' })).toBeNull();
    });

    it('no 24h matches: offers the last 7 days, in place', () => {
      renderView({}, { rows: [OLD] });
      expect(screen.getByText('No matches in the last 24 hours')).toBeTruthy();
      const week = screen.getByRole('link', { name: '1–7 days ago' });
      expect(week.getAttribute('href')).toBe('/?tab=7d');
      fireEvent.click(week);
      expect(url()).toBe('/?tab=7d');
      expect(push).not.toHaveBeenCalled();
    });

    it('a draft profile: finish setup, and no list read', () => {
      renderView(
        {},
        {
          profiles: [{ id: P1, label: 'Full-stack engineer', state: 'draft' }],
          rows: [],
          unseeded: ['list', 'counts', 'sources'],
        },
      );
      expect(screen.getByText("This profile isn't live yet")).toBeTruthy();
      expect(
        screen.getByText('Finish setting it up to start matching.'),
      ).toBeTruthy();
      expect(
        screen.getByRole('link', { name: 'Finish setup' }).getAttribute('href'),
      ).toBe(`/preferences/new/${P1}/resume`);
      expect(rpc).not.toHaveBeenCalled();
    });
  });

  it('Clear filters clears the source in place', async () => {
    rpc.mockImplementation(async (fn: string, args: { p_source?: unknown }) =>
      fn === 'match_list_counts' && args.p_source === null
        ? {
            data: [{ list: 'matches', count24h: 2, count7d: 3 }],
            error: null,
          }
        : { data: [], error: null },
    );
    renderView({ source: 'ASHBY' }, { rows: [] });
    fireEvent.click(await screen.findByRole('link', { name: 'Clear filters' }));
    expect(url()).toBe('/');
    expect(push).not.toHaveBeenCalled();
  });

  it('lists a draft beside one published profile, without "All profiles"', async () => {
    renderView(
      {},
      {
        profiles: [
          { id: P1, label: 'Full-stack engineer', state: 'published' },
          { id: P2, label: 'Backend engineer', state: 'draft' },
        ],
      },
    );
    expect(await options('Profile')).toEqual([
      'Full-stack engineer',
      'Backend engineer (Draft)',
    ]);
  });

  it('says no matches yet on an empty 7 day tab', () => {
    renderView({ tab: '7d' }, { rows: [] });
    expect(screen.getByText('No matches from 1–7 days ago')).toBeTruthy();
    expect(
      screen.getByText("New jobs are matched as they're collected."),
    ).toBeTruthy();
  });

  it('says so when the job is not in the matches', () => {
    renderView({ job: J3 }, { selected: [] });
    expect(screen.getByText("This job isn't in your matches")).toBeTruthy();
  });

  // Below `md` the list and heading are hidden while a job is open, so the pane needs its
  // own way back.
  it('links back to the list from a job that is not in the matches', () => {
    renderView({ job: J3, tab: '7d' }, { selected: [] });
    const back = screen.getByRole('link', { name: 'Back to matches' });
    expect(back.getAttribute('href')).toBe('/?tab=7d');
    fireEvent.click(back);
    expect(url()).toBe('/?tab=7d');
  });
});

describe('MatchesView job decisions', () => {
  const open = () => {
    decideJobAction.mockResolvedValue({ status: 'saved' });
    renderView({ job: J1 }, { selected: [FRESH] });
    fireEvent.click(screen.getByRole('button', { name: 'Applied' }));
  };

  it('selects the next job after marking one applied', async () => {
    open();
    // Newest first: fresh, mid.
    await waitFor(() => expect(url()).toBe(`/?job=${J2}`));
  });

  it('Expired moves the job to Applications with Undo', async () => {
    decideJobAction.mockResolvedValue({ status: 'saved' });
    renderView({ job: J1 }, { selected: [FRESH] });
    fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Moved to Applications',
        expect.objectContaining({
          action: expect.objectContaining({ label: 'Undo' }),
        }),
      ),
    );
    expect(decideJobAction).toHaveBeenCalledWith({
      jobId: J1,
      status: 'expired',
    });
  });

  /** A save whose answer the test gives when it likes. */
  function heldSave() {
    let answer: (r: { status: 'saved' }) => void = () => undefined;
    decideJobAction.mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );
    return () => answer({ status: 'saved' });
  }

  it('a save answered after a list switch does not open a job from the old list', async () => {
    const save = heldSave();
    renderView({ job: J1 }, { selected: [FRESH] });
    fireEvent.click(screen.getByRole('button', { name: 'Applied' }));
    await waitFor(() => expect(decideJobAction).toHaveBeenCalled());
    // The user moves to the last 7 days while the save runs; the decided job stays open.
    fireEvent.click(screen.getByRole('tab', { name: /1–7 days ago/ }));
    expect(url()).toBe(`/?tab=7d&job=${J1}`);
    await act(async () => save());
    // Mid job was next in the 24h list: it is not opened in the 7d one; the decided job closes.
    await waitFor(() => expect(url()).toBe('/?tab=7d'));
    expect(toast.success).toHaveBeenCalled();
  });

  it('a save answered after the user opened another job leaves that job open', async () => {
    const save = heldSave();
    renderView({ job: J1 }, { selected: [FRESH] });
    qc.setQueryData(jobKey('board', J3), {
      rows: [OLD],
      details: null,
      handEmail: null,
      rescues: [],
      postings: [],
      decision: null,
      email: null,
    } satisfies JobDetail);
    fireEvent.click(screen.getByRole('button', { name: 'Applied' }));
    await waitFor(() => expect(decideJobAction).toHaveBeenCalled());
    act(() => {
      window.history.pushState(null, '', `/?job=${J3}`);
    });
    await act(async () => save());
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(url()).toBe(`/?job=${J3}`);
  });

  it('toasts an error and stays put when the save is refused', async () => {
    decideJobAction.mockResolvedValue({ status: 'failed' });
    // The refetch after the refusal stays pending: the job is back from the cache.
    rpc.mockImplementation(async (fn: string) =>
      fn === 'match_list_page'
        ? new Promise(() => undefined)
        : { data: [], error: null },
    );
    renderView({ job: J1 }, { selected: [FRESH] });
    fireEvent.click(screen.getByRole('button', { name: 'Applied' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't save. Try again."),
    );
    expect(url()).toBe(`/?job=${J1}`);
    expect(rowLinks()).toHaveLength(2);
  });
});

describe('MatchesView decided job', () => {
  it('a decided job reopened by Back says so and links to Applications, with no decisions', async () => {
    // The decision is inherited through a linked group: its copy J3 holds it.
    rpc.mockImplementation(async (fn: string) =>
      fn === 'group_decision_job'
        ? { data: J3, error: null }
        : { data: [], error: null },
    );
    renderView(
      { job: J1 },
      { selected: [{ ...FRESH, decisionStatus: 'dismissed' }] },
    );
    expect(screen.getByText('You already decided on this job')).toBeTruthy();
    for (const name of ['Applied', 'Not for me', 'Expired'])
      expect(screen.queryByRole('button', { name })).toBeNull();
    await waitFor(() =>
      expect(
        screen
          .getByRole('link', { name: 'See it in Applications' })
          .getAttribute('href'),
      ).toBe(`/applications?status=dismissed&job=${J3}`),
    );
    expect(rpc).toHaveBeenCalledWith('group_decision_job', { p_job_id: J1 });
  });

  it('an undecided job reads no group decision and offers the decisions', () => {
    renderView({ job: J1 }, { selected: [FRESH] });
    expect(screen.getByRole('button', { name: 'Applied' })).toBeTruthy();
    expect(screen.queryByText('You already decided on this job')).toBeNull();
    expect(fns()).not.toContain('group_decision_job');
  });
});

describe('MatchesView notice slot', () => {
  it('shows the notice under the heading, above the list', () => {
    renderView({}, { notice: <p>Paused notice</p> });
    const notice = screen.getByText('Paused notice');
    const heading = screen.getByRole('heading', { name: 'Matches' });
    const list = screen.getByRole('list', { name: 'Matches' });
    expect(
      heading.compareDocumentPosition(notice) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      notice.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('keeps job, filter and Back links on /indeed on the Indeed tab', () => {
    renderView({ tab: '7d' }, { basePath: '/indeed' });
    expect(rowLinks()[0].getAttribute('href')).toBe(`/indeed?tab=7d&job=${J1}`);
    cleanup();
    renderView({ job: J3, tab: '7d' }, { basePath: '/indeed', selected: [] });
    expect(
      screen
        .getByRole('link', { name: 'Back to matches' })
        .getAttribute('href'),
    ).toBe('/indeed?tab=7d');
  });

  it('reads the indeed scope and pushes list changes to /indeed', async () => {
    renderView(
      { job: J2 },
      { basePath: '/indeed', reviewRows: REVIEW, selected: [MID] },
    );
    await pickList('Review (1)');
    expect(url()).toBe('/indeed?list=review');
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(
        'match_list_page',
        expect.objectContaining({ p_scope: 'indeed', p_list: 'review' }),
      ),
    );
  });

  it('closes a decided review job on /indeed', async () => {
    decideReviewAction.mockResolvedValue({ status: 'saved' });
    renderView(
      { list: 'review', job: JR },
      { basePath: '/indeed', reviewRows: REVIEW, selected: REVIEW },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Move to matches' }));
    await waitFor(() => expect(url()).toBe('/indeed?list=review'));
  });
});

describe('MatchesView on a narrow screen', () => {
  let scrollTo: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    // Below md: the page shows the list or the open job, not both.
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia;
    Object.defineProperty(window, 'scrollY', {
      value: 500,
      configurable: true,
    });
    scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(((
      _x: number,
      y: number,
    ) => {
      Object.defineProperty(window, 'scrollY', {
        value: y,
        configurable: true,
      });
    }) as typeof window.scrollTo);
  });
  afterEach(() => {
    delete (window as Partial<Window>).matchMedia;
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    scrollTo.mockRestore();
  });

  it('opens a job at the top and Back returns to the list place', async () => {
    renderView();
    qc.setQueryData(jobKey('board', J2), {
      rows: [],
      details: null,
      handEmail: null,
      rescues: [],
      postings: [],
      decision: null,
      email: null,
    } satisfies JobDetail);
    fireEvent.click(rowLinks()[1]);
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
    fireEvent.click(
      await screen.findByRole('link', { name: /Back to matches/ }),
    );
    expect(url()).toBe('/');
    expect(scrollTo).toHaveBeenLastCalledWith(0, 500);
  });
});
