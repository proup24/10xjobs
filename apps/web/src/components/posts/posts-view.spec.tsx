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
import { groupByJob, type MatchRow } from '@/lib/matches/group';
import type {
  JunkRow,
  PostDetails,
  PostExtras,
  PostListItem,
  RescueRow,
} from '@/lib/posts/load';
import { groupJunk, matchedJobItems } from '@/lib/posts/load';
import {
  postsViewStateHref,
  type PostsViewState,
} from '@/lib/posts/view-state';
import { NO_EMAIL_ENV, type EmailEnv } from '@/lib/posts/email-reason';
import type { JobDetail } from '@/lib/lists/job-detail';
import {
  countsKey,
  emailEnvKey,
  jobKey,
  listKey,
  type ListName,
  type ListParams,
} from '@/lib/lists/keys';
import { makeQueryClient } from '@/lib/lists/query-client';
import {
  NOW,
  P1,
  P2,
  hoursAgo,
  labels,
  matchRow,
} from '@/components/matches/test-fixtures';
import {
  cancelHandSendAction,
  decideReviewAction,
  decideJobAction,
  handSendAction,
  loadEmailEnvAction,
  loadHandOptionsAction,
  rescuePostAction,
  undoRescueAction,
} from '@/app/(app)/actions';
import { unblockAuthorAction } from '@/app/(app)/preferences/actions';
import { toast } from 'sonner';
import { PostsView } from './posts-view';

const refresh = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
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
const noHandEmail = () => {
  const chain = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: async () => ({ data: [], error: null }),
  };
  return chain;
};
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({ rpc, from: noHandEmail }),
}));
vi.mock('@/app/(app)/actions', () => ({
  decideReviewAction: vi.fn(),
  decideJobAction: vi.fn(),
  clearJobDecisionAction: vi.fn(),
  reportMismatchAction: vi.fn(),
  rescuePostAction: vi.fn(),
  undoRescueAction: vi.fn(),
  loadHandOptionsAction: vi.fn(),
  handSendAction: vi.fn(),
  cancelHandSendAction: vi.fn(),
  loadEmailEnvAction: vi.fn(async () => NO_EMAIL_ENV),
}));
vi.mock('@/app/(app)/preferences/actions', () => ({
  blockAuthorAction: vi.fn(),
  unblockAuthorAction: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeEach(() => {
  vi.mocked(loadHandOptionsAction).mockResolvedValue(null);
  rpc.mockReset();
  rpc.mockResolvedValue({ data: [], error: null });
  window.history.replaceState(null, '', '/posts');
});

afterEach(cleanup);

const post = (over: Parameters<typeof matchRow>[0]) =>
  matchRow({
    kind: 'post_role',
    channels: ['LINKEDIN_POSTS'],
    ...over,
  });

const QUALIFIED: MatchRow[] = [
  post({ jobId: 'q1', title: 'Go engineer', postedAt: hoursAgo(2) }),
];
const REVIEW: MatchRow[] = [
  post({
    jobId: 'rv1',
    title: 'Unsure role',
    outcome: 'review',
    reviewRule: 'hiringVerdict',
    postedAt: hoursAgo(3),
  }),
];
const REJECTED: MatchRow[] = [
  post({
    jobId: 'r1',
    title: 'Rescued role',
    outcome: 'rejected',
    checks: null, // list rows: the page sends failedReasons apart
    postedAt: hoursAgo(4),
    decidedAt: hoursAgo(1),
  }),
  post({
    jobId: 'd1',
    title: 'Junior role',
    outcome: 'rejected',
    checks: null, // list rows: the page sends failedReasons apart
    postedAt: hoursAgo(5),
    decidedAt: hoursAgo(2),
  }),
];
const JUNK = [
  {
    jobId: 'j1',
    profileIds: [P1],
    verdict: 'not_hiring',
    confidence: 'sure',
    reason: 'the author is looking for a job',
    postingUrl: 'https://www.linkedin.com/posts/j1',
    postedAt: hoursAgo(6),
    firstSeenAt: hoursAgo(6),
    authorName: 'Jane Doe',
    authorUrl: null,
    authorKey: 'jane',
    text: 'Open to work',
  },
] as unknown as JunkRow[];
const RESCUES = [
  {
    jobId: 'r1',
    kind: 'post_role',
    origin: 'disqualified',
    profileIds: [P1],
    title: 'Rescued role',
    companyName: 'Acme',
    postingUrl: null,
    postedAt: hoursAgo(4),
    firstSeenAt: hoursAgo(4),
    authorName: 'Ann',
    decisionStatus: null,
  },
] as unknown as RescueRow[];
const EXTRAS: Record<string, PostExtras> = {
  q1: {
    jobId: 'q1',
    emailPending: true,
    // Sendable: no reason (the RPC returns null; the generated type says string).
    emailReason: null as unknown as string,
    applyKinds: ['email'],
    authorName: 'Bob',
    authorUrl: '',
    authorKey: 'bob',
    rescued: false,
    covering: null,
    handLive: false,
  },
  r1: {
    jobId: 'r1',
    emailPending: false,
    emailReason: 'rescued',
    applyKinds: ['connect_dm_comment'],
    authorName: 'Ann',
    authorUrl: '',
    authorKey: 'ann',
    rescued: true,
    covering: null,
    handLive: false,
  },
};

/** The (app) layout's query client, fresh per test. */
let qc = makeQueryClient();
beforeEach(() => {
  qc = makeQueryClient();
  qc.setDefaultOptions({
    queries: { ...qc.getDefaultOptions().queries, retry: false },
  });
});
const render = (ui: ReactElement) =>
  rtlRender(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    ),
  });

const params = (over: Partial<ListParams> = {}): ListParams => ({
  scope: 'posts',
  list: 'matches',
  window: '24h',
  profile: P1,
  source: 'all',
  sort: 'recent',
  ...over,
});

const items = (rows: MatchRow[]) => matchedJobItems(groupByJob(rows));
const MATCHES: PostListItem[] = [
  ...items(QUALIFIED),
  { ...items([REJECTED[0]])[0], rescueOrigin: 'disqualified' },
];
const LISTS: Record<ListName, PostListItem[]> = {
  matches: MATCHES,
  held: [],
  review: items(REVIEW),
  disqualified: items([REJECTED[1]]),
  junk: groupJunk(JUNK),
};
const FAILED = {
  r1: { [P1]: 'job seniority junior is below yours' },
  d1: { [P1]: 'job seniority intern is below yours' },
};
const COUNTS = {
  matches: { '24h': 2, '7d': 2 },
  held: { '24h': 3, '7d': 108 },
  review: { '24h': 1, '7d': 1 },
  disqualified: { '24h': 1, '7d': 1 },
  junk: { '24h': 1, '7d': 1 },
};

/** One cached first page, as the server prefetch or an earlier visit leaves it. */
function seedList(
  p: ListParams,
  list: PostListItem[],
  extras: Record<string, PostExtras> = EXTRAS,
) {
  qc.setQueryData(listKey(p), {
    pages: [
      { items: list, jobs: [], extras, failedReasons: FAILED, next: null },
    ],
    pageParams: [null],
  });
}

const PROFILES = [{ id: P1, label: 'Backend', state: 'published' as const }];

function renderView(
  initial: Partial<PostsViewState> = {},
  open: {
    notice?: ReactNode;
    selected?: MatchRow[] | null;
    details?: PostDetails | null;
    rescues?: RescueRow[];
    junk?: JunkRow[];
    /** The list's items in place of the default ones. */
    list?: PostListItem[];
    extras?: Record<string, PostExtras>;
    emailEnv?: EmailEnv;
    handEmail?: {
      id: string;
      status: string;
      maybeSent: boolean;
      reason: string | null;
    } | null;
    profiles?:
      | typeof PROFILES
      | { id: string; label: string; state: 'draft' }[];
    /** Leave the list, the counts or both out of the cache. */
    unseeded?: ('list' | 'counts')[];
  } = {},
) {
  const state: PostsViewState = {
    list: 'matches',
    tab: '24h',
    profile: P1,
    job: null,
    sort: 'recent',
    ...initial,
  };
  window.history.replaceState(
    null,
    '',
    postsViewStateHref(state, { tab: '24h', profile: P1 }),
  );
  const p = params({ list: state.list, window: state.tab });
  if (!open.unseeded?.includes('list'))
    seedList(
      p,
      open.list ??
        (state.list === 'junk' && open.junk
          ? groupJunk(open.junk)
          : LISTS[state.list]),
      open.extras ?? EXTRAS,
    );
  if (!open.unseeded?.includes('counts')) qc.setQueryData(countsKey(p), COUNTS);
  // The server prefetches the sending facts with the page.
  qc.setQueryData(emailEnvKey(), open.emailEnv ?? NO_EMAIL_ENV);
  if (state.job) {
    const detail: JobDetail = {
      rows: open.selected ?? [],
      details: open.details ?? null,
      handEmail: open.handEmail ?? null,
      rescues: open.rescues ?? RESCUES,
      postings: [],
      decision: null,
      email: null,
    };
    qc.setQueryData(jobKey('posts', state.job), detail);
  }
  render(
    <PostsView
      tabs={{ indeed: false, posts: true }}
      profiles={open.profiles ?? PROFILES}
      labels={labels}
      now={NOW}
      userId="u1"
      notice={open.notice}
    />,
  );
}

async function listOptions() {
  fireEvent.click(screen.getByRole('combobox', { name: 'List' }));
  return (await screen.findAllByRole('option')).map((o) => o.textContent);
}

// Base UI commits a mouse pick only when the press started on the item.
async function pickList(name: string | RegExp) {
  fireEvent.click(screen.getByRole('combobox', { name: 'List' }));
  const item = await screen.findByRole('option', { name });
  fireEvent.pointerDown(item, { pointerType: 'mouse' });
  fireEvent.click(item);
}

const rowsOf = (name: string) =>
  within(screen.getByRole('list', { name })).getAllByRole('listitem');

/** A promise the test settles. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const J = '99999999-9999-4999-8999-999999999999';
const D = '88888888-8888-4888-8888-888888888888';

describe('PostsView decided post', () => {
  it('a decided post reopened by Back says so and links to Applications, with no decisions', async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === 'group_decision_job'
        ? { data: J, error: null }
        : { data: [], error: null },
    );
    renderView(
      { job: J },
      {
        selected: [
          post({ jobId: J, title: 'Decided role', decisionStatus: 'applied' }),
        ],
        rescues: [],
      },
    );
    expect(screen.getByText('You already decided on this job')).toBeTruthy();
    for (const name of ['Applied', 'Not for me', 'Expired'])
      expect(screen.queryByRole('button', { name })).toBeNull();
    await waitFor(() =>
      expect(
        screen
          .getByRole('link', { name: 'See it in Applications' })
          .getAttribute('href'),
      ).toBe(`/applications?job=${J}`),
    );
  });
});

describe('PostsView on the query layer', () => {
  it('opening a post reads its detail and not the list', async () => {
    const item = { ...items([post({ jobId: J, title: 'Uuid role' })])[0] };
    seedList(params(), [item]);
    qc.setQueryData(countsKey(params()), COUNTS);
    render(
      <PostsView
        tabs={{ indeed: false, posts: true }}
        profiles={PROFILES}
        labels={labels}
        now={NOW}
        userId="u1"
      />,
    );
    fireEvent.click(within(rowsOf('Matches')[0]).getByRole('link'));
    expect(new URLSearchParams(window.location.search).get('job')).toBe(J);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('post_details', { p_job_id: J }),
    );
    expect(rpc).toHaveBeenCalledWith(
      'match_details',
      expect.objectContaining({ p_job_id: J }),
    );
    expect(rpc.mock.calls.map(([fn]) => fn)).not.toContain('match_list_page');
    expect(rpc.mock.calls.map(([fn]) => fn)).not.toContain('match_list_counts');
    expect(push).not.toHaveBeenCalled();
    // Back closes it again, from the URL alone.
    act(() => {
      window.history.replaceState(null, '', '/posts');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() =>
      expect(screen.queryByRole('link', { current: 'true' })).toBeNull(),
    );
    expect(rpc.mock.calls.map(([fn]) => fn)).not.toContain('match_list_page');
  });

  it('switching to Disqualified shows a skeleton then its first page', async () => {
    renderView();
    const page = deferred<unknown>();
    rpc.mockImplementation(async (fn: string) => {
      if (fn === 'match_list_page') return page.promise;
      if (fn === 'match_details')
        return {
          data: [
            post({
              jobId: D,
              title: 'Disqualified role',
              outcome: 'rejected',
              checks: [{ rule: 'stack', outcome: 'fail', reason: 'no stack' }],
            }),
          ],
          error: null,
        };
      return { data: [], error: null };
    });
    await pickList(/Disqualified/);
    await waitFor(() => expect(screen.getByLabelText('Loading')).toBeTruthy());
    expect(new URLSearchParams(window.location.search).get('list')).toBe(
      'disqualified',
    );
    await act(async () =>
      page.resolve({
        data: [
          {
            jobId: D,
            k1: 'a',
            k2: 'b',
            profileIds: [P1],
            rescueOrigin: null,
          },
        ],
        error: null,
      }),
    );
    const [row] = await waitFor(() => rowsOf('Disqualified'));
    expect(within(row).getByText('Disqualified role')).toBeTruthy();
    expect(within(row).getByText('no stack')).toBeTruthy();
    expect(screen.queryByLabelText('Loading')).toBeNull();
    const reads = rpc.mock.calls.filter(([fn]) => fn === 'match_list_page');
    expect(reads).toHaveLength(1);
    expect(reads[0][1]).toMatchObject({
      p_list: 'disqualified',
      p_window: '24h',
      p_profile_id: P1,
    });
  });

  it("a foreign profile in the URL reads the default profile's list", async () => {
    window.history.replaceState(null, '', `/posts?profile=${P2}`);
    render(
      <PostsView
        tabs={{ indeed: false, posts: true }}
        profiles={PROFILES}
        labels={labels}
        now={NOW}
        userId="u1"
      />,
    );
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith(
        'match_list_page',
        expect.objectContaining({ p_profile_id: P1 }),
      ),
    );
    expect(rpc).toHaveBeenCalledWith(
      'match_list_counts',
      expect.objectContaining({ p_profile_id: P1 }),
    );
    for (const [, args] of rpc.mock.calls)
      expect(args?.p_profile_id).not.toBe(P2);
    await waitFor(() =>
      expect(screen.getByText('No matches in the last 24 hours')).toBeTruthy(),
    );
  });

  it('list tab counts show – until counts arrive', async () => {
    const counts = deferred<unknown>();
    rpc.mockImplementation(async (fn: string) =>
      fn === 'match_list_counts' ? counts.promise : { data: [], error: null },
    );
    renderView({}, { unseeded: ['counts'] });
    expect(await listOptions()).toEqual([
      'Matches (–)',
      'Held (–)',
      'Review (–)',
      'Disqualified (–)',
      'Junk (–)',
    ]);
    expect(screen.getByRole('tab', { name: 'Last 24 hours (–)' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: '1–7 days ago (–)' })).toBeTruthy();
    await act(async () =>
      counts.resolve({
        data: [{ list: 'matches', count24h: 2, count7d: 5 }],
        error: null,
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole('combobox', { name: 'List' }).textContent,
      ).toContain('Matches (5)'),
    );
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toContain(
      'Junk (0)',
    );
    expect(screen.getByRole('tab', { name: 'Last 24 hours (2)' })).toBeTruthy();
  });

  it('the email env does not refetch on window focus', async () => {
    vi.mocked(loadEmailEnvAction).mockClear();
    renderView();
    // Older than any staleTime the client sets by default.
    qc.setQueryData(emailEnvKey(), NO_EMAIL_ENV, {
      updatedAt: Date.now() - 3600_000,
    });
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(loadEmailEnvAction).not.toHaveBeenCalled();
    expect(qc.getQueryState(emailEnvKey())?.fetchStatus).toBe('idle');
    // An invalidation still reads it again.
    await act(() => qc.invalidateQueries({ queryKey: emailEnvKey() }));
    await waitFor(() => expect(loadEmailEnvAction).toHaveBeenCalledTimes(1));
    focusManager.setFocused(undefined);
  });

  describe('on a narrow screen', () => {
    let scrollTo: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      // Below md: the page shows the list or the open post, not both.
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
      // The window moves where it is told.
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
      Object.defineProperty(window, 'scrollY', {
        value: 0,
        configurable: true,
      });
      scrollTo.mockRestore();
    });

    it('on a narrow screen opening a post scrolls to the top', () => {
      renderView();
      expect(scrollTo).not.toHaveBeenCalled();
      fireEvent.click(within(rowsOf('Matches')[0]).getByRole('link'));
      expect(new URLSearchParams(window.location.search).get('job')).toBe('q1');
      expect(scrollTo).toHaveBeenCalledTimes(1);
      expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
    });

    it('Back restores the list scroll position', async () => {
      renderView();
      fireEvent.click(within(rowsOf('Matches')[0]).getByRole('link'));
      expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
      fireEvent.click(
        await screen.findByRole('link', { name: /Back to matches/ }),
      );
      expect(new URLSearchParams(window.location.search).get('job')).toBeNull();
      expect(scrollTo).toHaveBeenLastCalledWith(0, 500);
      // The browser's back button from a post restores it too.
      fireEvent.click(within(rowsOf('Matches')[0]).getByRole('link'));
      expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
      act(() => {
        window.history.replaceState(null, '', '/posts');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      expect(scrollTo).toHaveBeenLastCalledWith(0, 500);
    });
  });

  it('on a wide screen opening and closing a post leaves the scroll alone', async () => {
    const scrollTo = vi
      .spyOn(window, 'scrollTo')
      .mockImplementation(() => undefined);
    renderView();
    fireEvent.click(within(rowsOf('Matches')[0]).getByRole('link'));
    fireEvent.click(
      await screen.findByRole('link', { name: /Back to matches/ }),
    );
    expect(scrollTo).not.toHaveBeenCalled();
    scrollTo.mockRestore();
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

describe('PostsView', () => {
  it('renders the notice under the heading', () => {
    renderView({}, { notice: <p>paused-notice</p> });
    expect(screen.getByText('paused-notice')).toBeTruthy();
  });

  it('shows the page switch under the heading', () => {
    renderView();
    const heading = screen.getByRole('heading', { name: 'Social posts' });
    const nav = screen.getByRole('navigation', { name: 'Matches source' });
    expect(
      heading.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(heading.parentElement).not.toBe(nav.parentElement);
  });

  it('hides the heading and the page switch on a phone while a post is open', () => {
    renderView({ job: 'q1' }, { selected: QUALIFIED, details: detailsOf({}) });
    const heading = screen.getByRole('heading', { name: 'Social posts' });
    const nav = screen.getByRole('navigation', { name: 'Matches source' });
    expect(heading.className).toContain('hidden md:block');
    expect(nav.parentElement?.className).toContain('hidden md:block');
  });

  it('shows the five lists with their counts in the List select', async () => {
    renderView();
    expect(await listOptions()).toEqual([
      'Matches (2)',
      'Held (108)',
      'Review (1)',
      'Disqualified (1)',
      'Junk (1)',
    ]);
  });

  it('has no List select for a draft profile', () => {
    renderView({}, { profiles: [{ ...PROFILES[0], state: 'draft' as const }] });
    expect(screen.queryByRole('combobox', { name: 'List' })).toBeNull();
  });

  it('shows Email pending and Rescued on Matches, with how to apply', () => {
    renderView();
    const [q1, r1] = rowsOf('Matches');
    expect(within(q1).getByText('Go engineer')).toBeTruthy();
    expect(within(q1).getByText('Email pending')).toBeTruthy();
    expect(within(q1).getByText('Email')).toBeTruthy();
    expect(within(r1).getByText('Rescued role')).toBeTruthy();
    expect(within(r1).getByText('Rescued')).toBeTruthy();
    expect(within(r1).getByText('DM the author')).toBeTruthy();
    expect(within(r1).queryByText('Email pending')).toBeNull();
  });

  const COPY = {
    id: 'e1',
    jobId: 'c1',
    postJobId: 'cp1',
    kind: 'copy',
    status: 'sent',
    at: '2026-11-10T09:00:00Z',
    title: 'Go engineer',
    address: 'jobs@acme.test',
    authorName: 'Sue',
  };

  it('a covered role on Matches shows Held and the covering line, and no Email pending', () => {
    renderView(
      {},
      {
        extras: {
          ...EXTRAS,
          q1: {
            ...EXTRAS.q1,
            emailPending: false,
            emailReason: 'covered',
            covering: COPY,
          },
        },
      },
    );
    const [q1] = rowsOf('Matches');
    expect(within(q1).getByText('Held')).toBeTruthy();
    expect(
      within(q1).getByText("Same ad as Sue's post, emailed Nov 10"),
    ).toBeTruthy();
    expect(within(q1).queryByText('Email pending')).toBeNull();
    expect(within(q1).queryByText('Already emailed about this ad')).toBeNull();
  });

  describe('Send anyway on a covered role', () => {
    const covered = { emailReason: 'covered', covering: COPY };
    const open = (
      over: Partial<PostDetails>,
      more: Parameters<typeof renderView>[1] = {},
    ) =>
      renderView(
        { list: 'matches', job: 'q1' },
        { selected: QUALIFIED, details: detailsOf(over), ...more },
      );

    it('a covered undecided role offers Send anyway…; a decided one does not', () => {
      open(covered);
      expect(screen.getByRole('button', { name: 'Send anyway…' })).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Email by hand' }),
      ).toBeNull();
      cleanup();
      open(covered, {
        selected: [
          post({
            jobId: 'q1',
            title: 'Go engineer',
            decisionStatus: 'applied',
          }),
        ],
      });
      expect(screen.queryByRole('button', { name: 'Send anyway…' })).toBeNull();
    });

    it('a covered rescued role offers no Send anyway (the rescue dialog emails it)', () => {
      open({ ...covered, rescue: { verdict: { value: 'junk' } } });
      expect(screen.queryByRole('button', { name: 'Send anyway…' })).toBeNull();
    });
  });

  it('says why a held post waits, and why a never-emailed one is not', () => {
    renderView(
      {},
      {
        extras: {
          ...EXTRAS,
          q1: { ...EXTRAS.q1, emailReason: 'daily_cap' },
          r1: { ...EXTRAS.r1, emailPending: false, emailReason: 'too_old' },
        },
      },
    );
    const [q1, r1] = rowsOf('Matches');
    expect(within(q1).getByText('Email pending')).toBeTruthy();
    expect(
      within(q1).getByText('Waiting: Daily email limit reached'),
    ).toBeTruthy();
    expect(within(r1).getByText('Too old to email')).toBeTruthy();
    expect(within(r1).queryByText(/Waiting/)).toBeNull();
  });

  it.each([
    ['failed', true, 'May have been sent, check Gmail'],
    ['failed', false, 'Email failed, not sent'],
    ['skipped', false, 'Not emailed'],
    ['cancelled', false, 'Not emailed'],
  ])(
    'says what became of a settled email (%s, maybe sent %s)',
    (status, maybeSent, text) => {
      renderView(
        {},
        {
          extras: {
            ...EXTRAS,
            q1: {
              ...EXTRAS.q1,
              emailPending: false,
              emailReason: 'email_settled',
            },
          },
          emailEnv: {
            ...NO_EMAIL_ENV,
            settled: [
              { jobId: 'r1', status: 'sent', maybeSent: false },
              { jobId: 'q1', status, maybeSent },
            ],
          },
        },
      );
      const [q1] = rowsOf('Matches');
      expect(within(q1).getByText(text)).toBeTruthy();
    },
  );

  it('shows a held email with its reason and the saved questions as short quotes', () => {
    renderView(
      {},
      {
        extras: {
          ...EXTRAS,
          q1: {
            ...EXTRAS.q1,
            emailPending: false,
            emailReason: 'email_settled',
          },
        },
        emailEnv: {
          ...NO_EMAIL_ENV,
          settled: [
            {
              jobId: 'q1',
              status: 'held',
              maybeSent: false,
              reason: 'needs_answers',
            },
          ],
          questions: [
            { jobId: 'q1', quote: 'Why do you want to join us?' },
            { jobId: 'r1', quote: 'Not this role' },
          ],
        },
      },
    );
    const [q1] = rowsOf('Matches');
    expect(
      within(q1).getByText(
        'Email held: the post asks a question to answer first',
      ),
    ).toBeTruthy();
    expect(
      within(q1).getByText('Why do you want to join us?').getAttribute('title'),
    ).toBe('Why do you want to join us?');
    expect(within(q1).queryByText('Not this role')).toBeNull();
  });

  it('says nothing more for a sent email', () => {
    renderView(
      {},
      {
        extras: {
          ...EXTRAS,
          q1: {
            ...EXTRAS.q1,
            emailPending: false,
            emailReason: 'email_settled',
          },
        },
        emailEnv: {
          ...NO_EMAIL_ENV,
          settled: [{ jobId: 'q1', status: 'sent', maybeSent: false }],
        },
      },
    );
    const [q1] = rowsOf('Matches');
    expect(within(q1).queryByText(/emailed|sent/i)).toBeNull();
  });

  it('shows the Disqualified rows with their failed reason', () => {
    renderView({ list: 'disqualified' });
    const rows = rowsOf('Disqualified');
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByText('Junior role')).toBeTruthy();
    expect(
      within(rows[0]).getByText('job seniority intern is below yours'),
    ).toBeTruthy();
    expect(screen.queryByText('Rescued role')).toBeNull();
  });

  it('shows the verdict and its reason on Junk', () => {
    renderView({ list: 'junk' });
    const [row] = rowsOf('Junk');
    expect(within(row).getByText('Not hiring')).toBeTruthy();
    expect(
      within(row).getByText('the author is looking for a job'),
    ).toBeTruthy();
  });

  it('shows a known reason code as words and an unsure verdict as Not sure on Junk', () => {
    renderView(
      { list: 'junk' },
      {
        junk: [
          {
            ...JUNK[0],
            verdict: 'junk',
            reason: 'many_roles_across_companies',
            confidence: 'unsure',
          },
        ],
      },
    );
    const [row] = rowsOf('Junk');
    expect(within(row).getByText('Junk')).toBeTruthy();
    expect(within(row).getByText('Many roles across companies')).toBeTruthy();
    expect(within(row).getByText('Not sure')).toBeTruthy();
  });

  it('shows the review rows on Review', () => {
    renderView({ list: 'review' });
    const rows = rowsOf('Review');
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByText('Unsure role')).toBeTruthy();
  });

  describe('Held rows', () => {
    const HELD_ROW = post({
      jobId: 'h1',
      title: 'Held role',
      postedAt: hoursAgo(2),
    });
    const heldExtras = (over: Partial<PostExtras>) => ({
      ...EXTRAS,
      h1: {
        ...EXTRAS.q1,
        jobId: 'h1',
        emailPending: false,
        ...over,
      } as PostExtras,
    });
    const held = (
      over: Partial<PostExtras>,
      list: 'held' | 'matches' = 'held',
    ) => {
      renderView(
        { list },
        { list: items([HELD_ROW]), extras: heldExtras(over) },
      );
      return rowsOf(list === 'held' ? 'Held' : 'Matches')[0];
    };

    it('a Held row shows its reason line', () => {
      const row = held({ emailReason: 'too_old' });
      expect(within(row).getByText('Too old to email')).toBeTruthy();
    });

    it('a covered Held row shows the covering line and no Held badge; on Matches the badge stays', () => {
      const covered = { emailReason: 'covered', covering: COPY };
      let row = held(covered);
      expect(
        within(row).getByText("Same ad as Sue's post, emailed Nov 10"),
      ).toBeTruthy();
      expect(within(row).queryByText('Held')).toBeNull();
      cleanup();
      row = held(covered, 'matches');
      expect(within(row).getByText('Held')).toBeTruthy();
    });

    it('a Held row with a live hand email shows Being emailed, not Email pending', () => {
      const row = held({
        handLive: true,
        emailPending: true,
        emailReason: 'daily_cap',
      });
      expect(within(row).getByText('Being emailed')).toBeTruthy();
      expect(within(row).queryByText('Email pending')).toBeNull();
      expect(within(row).queryByText(/Waiting/)).toBeNull();
    });

    it('an unsure hiring post on Held says to email it yourself', () => {
      const row = held({ emailReason: 'not_sure' });
      expect(
        within(row).getByText('Unsure hiring post: email it yourself'),
      ).toBeTruthy();
    });

    it('an unsure hiring post on Matches has no line (a not-hiring post reads not_sure too)', () => {
      const row = held({ emailReason: 'not_sure' }, 'matches');
      expect(within(row).queryByText(/Unsure hiring post/)).toBeNull();
    });

    describe('while its hand email is live', () => {
      const openHeld = (status: string | null) =>
        renderView(
          { list: 'held', job: 'h1' },
          {
            list: items([HELD_ROW]),
            extras: heldExtras({ emailReason: 'not_sure' }),
            selected: [HELD_ROW],
            details: detailsOf({ jobId: 'h1', emailReason: 'not_sure' }),
            rescues: [],
            handEmail: status
              ? { id: 'send-1', status, maybeSent: false, reason: null }
              : null,
          },
        );
      const decideButtons = () =>
        ['Applied', 'Not for me', 'Expired'].map((name) =>
          within(screen.getByRole('article')).queryByRole('button', { name }),
        );

      it.each(['pending', 'sending'])(
        'a %s hand email hides the decide buttons (a decision would cancel it)',
        (status) => {
          openHeld(status);
          expect(decideButtons().every((b) => b === null)).toBe(true);
          expect(screen.getByText('Emailing soon')).toBeTruthy();
        },
      );

      it.each(['sent', 'cancelled'])(
        'a %s hand email leaves the decide buttons',
        (status) => {
          openHeld(status);
          expect(decideButtons().every((b) => b !== null)).toBe(true);
        },
      );
    });

    it('an open Held role has the decide buttons', () => {
      renderView(
        { list: 'held', job: 'h1' },
        {
          list: items([HELD_ROW]),
          extras: heldExtras({ emailReason: 'too_old' }),
          selected: [HELD_ROW],
          rescues: [],
        },
      );
      const article = within(screen.getByRole('article'));
      for (const name of ['Applied', 'Not for me', 'Expired'])
        expect(article.getByRole('button', { name })).toBeTruthy();
    });
  });

  describe('the Review button names where the role goes', () => {
    const openReview = (email: string | null, confidence = 'sure') =>
      renderView(
        { list: 'review', job: 'rv1' },
        {
          list: items(REVIEW),
          selected: REVIEW,
          details: detailsOf({
            jobId: 'rv1',
            howToApply: { kinds: ['email'], email, links: [] },
            verdict: { value: 'hiring', reason: 'hiring', confidence },
          }),
        },
      );

    it('says "Approve, email it" for a sure hiring role with an address', async () => {
      vi.mocked(decideReviewAction).mockResolvedValue({ status: 'saved' });
      openReview('jo@acme.com');
      const article = within(screen.getByRole('article'));
      expect(
        article.queryByRole('button', { name: 'Move to matches' }),
      ).toBeNull();
      fireEvent.click(
        article.getByRole('button', { name: 'Approve, email it' }),
      );
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith('Approved, in Held'),
      );
    });

    it('says "Move to Held" for an unsure hiring role with an address', async () => {
      vi.mocked(decideReviewAction).mockResolvedValue({ status: 'saved' });
      openReview('jo@acme.com', 'unsure');
      fireEvent.click(
        within(screen.getByRole('article')).getByRole('button', {
          name: 'Move to Held',
        }),
      );
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith('Moved to Held'),
      );
    });

    it('keeps "Move to matches" for a not-hiring post with an address', () => {
      renderView(
        { list: 'review', job: 'rv1' },
        {
          list: items(REVIEW),
          selected: REVIEW,
          details: detailsOf({
            jobId: 'rv1',
            emailReason: 'not_sure',
            howToApply: { kinds: ['email'], email: 'jo@acme.com', links: [] },
            verdict: { value: 'not_hiring', reason: 'no', confidence: 'sure' },
          }),
        },
      );
      const article = within(screen.getByRole('article'));
      expect(
        article.getByRole('button', { name: 'Move to matches' }),
      ).toBeTruthy();
      expect(
        article.queryByRole('button', { name: 'Move to Held' }),
      ).toBeNull();
    });

    it('keeps "Move to matches" for a role with no address', async () => {
      vi.mocked(decideReviewAction).mockResolvedValue({ status: 'saved' });
      openReview(null);
      fireEvent.click(
        within(screen.getByRole('article')).getByRole('button', {
          name: 'Move to matches',
        }),
      );
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith('Moved to matches'),
      );
    });
  });

  describe('Blocked addresses on Disqualified', () => {
    const BLOCKED_ROW = post({
      jobId: 'b1',
      title: 'Blocked role',
      postedAt: hoursAgo(2),
    });
    const blockedItem: PostListItem = {
      ...items([BLOCKED_ROW])[0],
      blockedAddress: true,
    };
    // Keyed off blockedAddress: the row's code may be another one.
    const extras = {
      ...EXTRAS,
      b1: {
        ...EXTRAS.q1,
        jobId: 'b1',
        emailPending: false,
        emailReason: 'too_old',
      },
    };

    it('a blocked-address row says Address blocked', () => {
      renderView({ list: 'disqualified' }, { list: [blockedItem], extras });
      const [row] = rowsOf('Disqualified');
      expect(within(row).getByText('Address blocked')).toBeTruthy();
      expect(within(row).queryByText('Too old to email')).toBeNull();
    });

    it('its open detail shows its qualified rows and no Rescue', () => {
      renderView(
        { list: 'disqualified', job: 'b1' },
        {
          list: [blockedItem],
          extras,
          selected: [BLOCKED_ROW],
          details: detailsOf({ jobId: 'b1' }),
          rescues: [],
        },
      );
      const article = within(screen.getByRole('article'));
      expect(article.getByText(/Why it matched/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Rescue' })).toBeNull();
    });

    it('a detail whose email is blocked_address offers no Rescue', () => {
      renderView(
        { list: 'disqualified', job: 'd1' },
        {
          selected: [
            post({ jobId: 'd1', title: 'Junior role', outcome: 'rejected' }),
          ],
          details: detailsOf({ jobId: 'd1', emailReason: 'blocked_address' }),
          rescues: [],
        },
      );
      expect(
        within(screen.getByRole('article')).getByText(/Why it matched/),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Rescue' })).toBeNull();
    });
  });

  it('shows the Held empty states', () => {
    renderView({ list: 'held' });
    expect(screen.getByText('Nothing held in the last 24 hours')).toBeTruthy();
    expect(screen.getByRole('link', { name: '1–7 days ago' })).toBeTruthy();
  });

  it('has a sort select on Matches only', () => {
    renderView({ list: 'matches' });
    expect(
      screen.getByRole('combobox', { name: 'Sort' }).textContent,
    ).toContain('Recent');
    cleanup();
    renderView({ list: 'junk' });
    expect(screen.queryByRole('combobox', { name: 'Sort' })).toBeNull();
  });

  it('shows the Held week empty state', () => {
    renderView({ list: 'held', tab: '7d' });
    expect(screen.getByText('Nothing held from 1–7 days ago')).toBeTruthy();
  });

  it('shows the Junk empty state for a quiet day', () => {
    renderView({ list: 'junk' }, { junk: [] });
    expect(screen.getByText('No junk in the last 24 hours')).toBeTruthy();
  });

  const detailsOf = (over: Partial<PostDetails>): PostDetails =>
    ({
      jobId: 'q1',
      kind: 'post_role',
      postJobId: 'p1',
      postingUrl: 'https://www.linkedin.com/posts/q1',
      postedAt: hoursAgo(50),
      verdict: { value: 'hiring', reason: 'hiring' },
      howToApply: { kinds: ['connect_dm_comment'], email: null, links: [] },
      authorRelation: 'employer',
      sources: [
        {
          author: {
            name: 'Bob',
            profileUrl: 'https://www.linkedin.com/in/bob',
          },
          text: 'We are hiring a Go engineer',
          original: null,
        },
      ],
      emailPending: false,
      rescue: null,
      linked: [],
      ...over,
    }) as PostDetails;

  it("shows the post's section in a matched post's detail", () => {
    renderView({ job: 'q1' }, { selected: QUALIFIED, details: detailsOf({}) });
    const article = within(screen.getByRole('article'));
    expect(article.getByText(/Why it matched/)).toBeTruthy();
    expect(
      article.getByText('DM, comment or connect with the author'),
    ).toBeTruthy();
    expect(article.getByText('We are hiring a Go engineer')).toBeTruthy();
  });

  it('shows a Junk post with its verdict instead of "not in your matches"', () => {
    renderView(
      { list: 'junk', job: 'j1' },
      {
        details: detailsOf({
          jobId: 'j1',
          kind: 'post',
          verdict: {
            value: 'not_hiring',
            reason: 'the author is looking for a job',
          },
          howToApply: null,
        }),
      },
    );
    const article = within(screen.getByRole('article'));
    expect(
      article.getByText('Not hiring · the author is looking for a job'),
    ).toBeTruthy();
    expect(screen.queryByText("This job isn't in your matches")).toBeNull();
    expect(screen.queryByText(/Why it matched/)).toBeNull();
  });

  describe('rescue', () => {
    it('rescues a Junk post with an optional note', async () => {
      vi.mocked(rescuePostAction).mockResolvedValue({ status: 'saved' });
      renderView(
        { list: 'junk', job: 'j1' },
        {
          details: detailsOf({
            jobId: 'j1',
            kind: 'post',
            verdict: { value: 'not_hiring', reason: 'r' },
            howToApply: null,
          }),
        },
      );
      fireEvent.click(screen.getByRole('button', { name: 'Rescue' }));
      fireEvent.change(
        screen.getByLabelText('Why this one is for you (optional)'),
        { target: { value: 'good fit' } },
      );
      const dialog = within(screen.getByRole('dialog'));
      fireEvent.click(dialog.getByRole('button', { name: 'Rescue' }));
      await waitFor(() =>
        expect(rescuePostAction).toHaveBeenCalledWith({
          jobId: 'j1',
          note: 'good fit',
        }),
      );
    });

    const disq = (over: Parameters<typeof post>[0]) => [
      post({
        jobId: 'd1',
        title: 'Junior role',
        outcome: 'rejected',
        ...over,
      }),
    ];

    it('offers Rescue on a Disqualified role', () => {
      renderView(
        { list: 'disqualified', job: 'd1' },
        { selected: disq({}), details: detailsOf({ jobId: 'd1' }) },
      );
      expect(screen.getByRole('button', { name: 'Rescue' })).toBeTruthy();
    });

    it('offers no second Rescue on a role a Junk rescue of its post covers', () => {
      const rescues = [
        {
          ...RESCUES[0],
          jobId: 'post1',
          kind: 'post',
          origin: 'junk',
          coveredJobIds: ['d1'],
        },
      ] as unknown as RescueRow[];
      renderView(
        { list: 'disqualified', job: 'd1' },
        { selected: disq({}), details: detailsOf({ jobId: 'd1' }), rescues },
      );
      expect(screen.queryByRole('button', { name: 'Rescue' })).toBeNull();
    });

    it('offers no Rescue on a role rejected for a blocked author', () => {
      renderView(
        { list: 'disqualified', job: 'd1' },
        {
          selected: disq({
            checks: [
              {
                rule: 'blockedAuthor',
                outcome: 'fail',
                reason: 'you blocked Bob',
              },
            ],
          }),
          details: detailsOf({ jobId: 'd1' }),
        },
      );
      expect(screen.queryByRole('button', { name: 'Rescue' })).toBeNull();
    });

    it('offers Unblock on a blockedAuthor row and calls the action', async () => {
      vi.mocked(unblockAuthorAction).mockResolvedValue({ status: 'saved' });
      renderView(
        { list: 'disqualified', job: 'd1' },
        {
          selected: disq({
            checks: [
              {
                rule: 'blockedAuthor',
                outcome: 'fail',
                jobValue: ['profile:jane'],
                reason: 'you blocked Jane Doe',
              },
            ],
          }),
          details: detailsOf({ jobId: 'd1' }),
        },
      );
      fireEvent.click(screen.getByRole('button', { name: 'Unblock Jane Doe' }));
      await waitFor(() =>
        expect(unblockAuthorAction).toHaveBeenCalledWith('profile:jane'),
      );
    });

    it('offers no Rescue on a role the user moved out of Review', () => {
      renderView(
        { list: 'disqualified', job: 'd1' },
        {
          selected: disq({ reviewChoice: 'rejected' }),
          details: detailsOf({ jobId: 'd1' }),
        },
      );
      expect(screen.queryByRole('button', { name: 'Rescue' })).toBeNull();
    });

    it('decides a Junk rescue, which has no match row, like any match', async () => {
      vi.mocked(decideJobAction).mockResolvedValue({ status: 'saved' });
      const rescues = [
        ...RESCUES,
        {
          jobId: 'jr1',
          kind: 'post',
          origin: 'junk',
          profileIds: [P1],
          title: null,
          companyName: null,
          postingUrl: 'https://www.linkedin.com/posts/jr1',
          postedAt: hoursAgo(3),
          firstSeenAt: hoursAgo(3),
          authorName: 'Jane Doe',
          decisionStatus: null,
        },
      ] as unknown as RescueRow[];
      renderView(
        { list: 'matches', job: 'jr1' },
        {
          selected: [],
          rescues,
          details: detailsOf({
            jobId: 'jr1',
            kind: 'post',
            postJobId: 'jr1',
            howToApply: null,
            rescue: {
              origin: 'junk',
              createdAt: hoursAgo(1),
              note: null,
              verdict: { value: 'junk', reason: 'funnel', confidence: 'sure' },
            },
          }),
        },
      );
      const article = within(screen.getByRole('article'));
      expect(article.getByText('Junk · Sells to job seekers')).toBeTruthy();
      expect(article.getByRole('button', { name: 'Undo rescue' })).toBeTruthy();
      expect(article.getByRole('button', { name: 'Not for me' })).toBeTruthy();
      expect(article.getByRole('button', { name: 'Expired' })).toBeTruthy();
      fireEvent.click(article.getByRole('button', { name: 'Applied' }));
      await waitFor(() =>
        expect(decideJobAction).toHaveBeenCalledWith({
          jobId: 'jr1',
          status: 'applied',
        }),
      );
    });

    it('shows Undo rescue on a rescued post without a decision', async () => {
      vi.mocked(undoRescueAction).mockResolvedValue({ status: 'saved' });
      renderView(
        { list: 'matches', job: 'r1' },
        {
          selected: [
            post({ jobId: 'r1', title: 'Rescued role', outcome: 'rejected' }),
          ],
          details: detailsOf({
            jobId: 'r1',
            rescue: { origin: 'disqualified' },
          }),
        },
      );
      expect(screen.queryByRole('button', { name: 'Rescue' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Undo rescue' }));
      await waitFor(() => expect(undoRescueAction).toHaveBeenCalledWith('r1'));
    });

    describe('Email by hand on a role the send fit holds back', () => {
      const emailByHand = () =>
        screen.queryByRole('button', { name: 'Email by hand' });
      const open = (
        over: Partial<PostDetails>,
        more: Omit<Parameters<typeof renderView>[1], 'details'> = {},
      ) =>
        renderView(
          { list: 'matches', job: 'q1' },
          { selected: QUALIFIED, details: detailsOf(over), ...more },
        );

      it('shows for a role whose location is unconfirmed', () => {
        open({ emailReason: 'location_unconfirmed' });
        expect(emailByHand()).toBeTruthy();
      });

      it('shows for a settled role skipped for its lead technology', () => {
        open(
          { emailReason: 'email_settled' },
          {
            emailEnv: {
              ...NO_EMAIL_ENV,
              settled: [
                {
                  jobId: 'q1',
                  status: 'skipped',
                  maybeSent: false,
                  reason: 'lead_stack_uncovered',
                },
              ],
            },
          },
        );
        expect(emailByHand()).toBeTruthy();
      });

      const settledEnv = (
        row: {
          status: string;
          reason?: string;
          maybeSent?: boolean;
        }[],
      ) => ({
        ...NO_EMAIL_ENV,
        settled: row.map((r) => ({
          jobId: 'q1',
          maybeSent: false,
          ...r,
        })),
      });

      it('a role skipped old_extraction offers Email by hand', () => {
        open(
          { emailReason: 'email_settled' },
          {
            emailEnv: settledEnv([
              { status: 'skipped', reason: 'old_extraction' },
            ]),
          },
        );
        expect(emailByHand()).toBeTruthy();
      });

      it('a role skipped blocked_address offers no Email by hand', () => {
        open(
          { emailReason: 'email_settled' },
          {
            emailEnv: settledEnv([
              { status: 'skipped', reason: 'blocked_address' },
            ]),
          },
        );
        expect(emailByHand()).toBeNull();
      });

      it('a role with a sent row shows no Email by hand', () => {
        open(
          { emailReason: 'email_settled' },
          {
            emailEnv: settledEnv([
              { status: 'skipped', reason: 'old_extraction' },
              { status: 'sent' },
            ]),
          },
        );
        expect(emailByHand()).toBeNull();
      });

      it('names the technologies when opened from Review', async () => {
        const mainUnit = (code: string, covered: boolean) => ({
          unit: code,
          covered,
          mainCovered: covered,
        });
        renderView(
          { list: 'review', job: 'rv1' },
          {
            selected: [
              post({
                jobId: 'rv1',
                profileId: P1,
                checks: [
                  {
                    rule: 'location',
                    outcome: 'pass',
                    detail: {
                      tier: 1,
                      openings: [{ places: [{ kind: 'country', code: 'FR' }] }],
                    },
                  },
                  {
                    rule: 'stack',
                    outcome: 'pass',
                    detail: {
                      mains: [
                        mainUnit('csharp', false),
                        mainUnit('dotnet', false),
                        mainUnit('react', true),
                        mainUnit('typescript', true),
                      ],
                    },
                  },
                ],
              }),
              post({
                jobId: 'rv1',
                profileId: P2,
                outcome: 'review',
                reviewRule: 'location',
              }),
            ],
            details: detailsOf({
              jobId: 'rv1',
              emailReason: 'lead_stack_uncovered',
              howToApply: {
                kinds: ['email'],
                email: 'jobs@acme.test',
                links: [],
              },
            }),
            profiles: [
              { id: P1, label: 'Backend', state: 'published' },
              { id: P2, label: 'Fullstack', state: 'published' },
            ],
          },
        );
        expect(
          await screen.findByText(
            /Not emailed automatically: csharp and dotnet aren't in your/,
          ),
        ).toBeTruthy();
      });

      it('does not show for a role too old to email', () => {
        open({ emailReason: 'too_old' });
        expect(emailByHand()).toBeNull();
      });

      it('does not show for a role with a decision', () => {
        open(
          { emailReason: 'location_unconfirmed' },
          {
            selected: [
              post({
                jobId: 'q1',
                title: 'Go engineer',
                decisionStatus: 'applied',
              }),
            ],
          },
        );
        expect(emailByHand()).toBeNull();
      });

      describe('on Held', () => {
        const openHeld = (over: Partial<PostDetails>) =>
          renderView(
            { list: 'held', job: 'q1' },
            {
              list: items(QUALIFIED),
              selected: QUALIFIED,
              details: detailsOf(over),
              rescues: [],
            },
          );

        it('shows for an approved unsure hiring post, and the dialog asks Send anyway', async () => {
          vi.mocked(loadHandOptionsAction).mockResolvedValue({
            addresses: ['jobs@acme.test'],
            title: 'Go engineer',
            company: null,
            profiles: [
              {
                id: P1,
                label: 'Backend',
                hasResume: true,
                resumeFilename: 'ada-backend.pdf',
                template: { subject: 'Application to {role}', body: 'Hi' },
              },
            ],
            values: { name: 'Ada', linkedin: 'https://linkedin.com/in/ada' },
            sendingOn: true,
            paused: false,
            pausedReason: null,
            missing: [],
            from: 'ada@gmail.com',
          });
          openHeld({ emailReason: 'not_sure' });
          fireEvent.click(emailByHand()!);
          const dialog = await screen.findByRole('dialog');
          expect(
            await within(dialog).findByText(
              "The system isn't sure this post is hiring. Send anyway?",
            ),
          ).toBeTruthy();
        });

        it('shows for a role the send fit holds back, with no unsure warning', async () => {
          vi.mocked(loadHandOptionsAction).mockResolvedValue(null);
          openHeld({ emailReason: 'location_unconfirmed' });
          fireEvent.click(emailByHand()!);
          const dialog = await screen.findByRole('dialog');
          expect(
            within(dialog).queryByText(/isn't sure this post is hiring/),
          ).toBeNull();
        });

        it('shows Send anyway… for a covered role', () => {
          openHeld({ emailReason: 'covered', covering: COPY });
          expect(
            screen.getByRole('button', { name: 'Send anyway…' }),
          ).toBeTruthy();
        });

        it('does not show for a role too old to email', () => {
          openHeld({ emailReason: 'too_old' });
          expect(emailByHand()).toBeNull();
        });
      });

      it('does not show for a not_sure role on Matches (only Held offers it)', () => {
        open({ emailReason: 'not_sure' });
        expect(emailByHand()).toBeNull();
      });

      it('does not show for an unsure hiring post on Review', () => {
        renderView(
          { list: 'review', job: 'q1' },
          {
            selected: QUALIFIED,
            details: detailsOf({ emailReason: 'not_sure' }),
          },
        );
        expect(emailByHand()).toBeNull();
      });

      it('does not show while a hand email is pending', () => {
        open(
          { emailReason: 'location_unconfirmed' },
          {
            handEmail: {
              id: 'send-1',
              status: 'pending',
              maybeSent: false,
              reason: null,
            },
          },
        );
        expect(emailByHand()).toBeNull();
        expect(screen.getByText('Emailing soon')).toBeTruthy();
      });
    });

    describe('a hand Send', () => {
      const offer = {
        addresses: ['jobs@acme.test'],
        title: 'Go engineer',
        company: null,
        profiles: [
          {
            id: P1,
            label: 'Backend',
            hasResume: true,
            resumeFilename: 'ada-backend.pdf',
            template: { subject: 'Application to {role}', body: 'Hi, {name}' },
          },
        ],
        values: {
          name: 'Ada Lovelace',
          linkedin: 'https://linkedin.com/in/ada',
        },
        sendingOn: true,
        paused: false,
        pausedReason: null,
        missing: [],
        from: 'ada@gmail.com',
      };
      // An open dialog hides the page from the accessibility tree.
      const hiddenRows = () =>
        within(
          screen.getByRole('list', { name: 'Matches', hidden: true }),
        ).getAllByRole('listitem', { hidden: true });
      const openJob = () =>
        new URLSearchParams(window.location.search).get('job');
      const matchesOption = () => listOptions().then((o) => o[0]);
      const sendByHand = async (third?: PostListItem) => {
        renderView(
          { list: 'matches', job: 'q1' },
          {
            selected: QUALIFIED,
            details: detailsOf({ emailReason: 'location_unconfirmed' }),
            extras: {
              ...EXTRAS,
              q1: { ...EXTRAS.q1, emailReason: 'location_unconfirmed' },
            },
          },
        );
        // A third row, so the post opened meanwhile is not the next one after q1.
        if (third)
          act(() => {
            seedList(params(), [...MATCHES, third], {
              ...EXTRAS,
              q1: { ...EXTRAS.q1, emailReason: 'location_unconfirmed' },
            });
          });
        fireEvent.click(screen.getByRole('button', { name: 'Email by hand' }));
        const dialog = await screen.findByRole('dialog');
        const send = within(dialog).getByRole('button', { name: 'Send' });
        await waitFor(() => expect(send.hasAttribute('disabled')).toBe(false));
        fireEvent.click(send);
      };
      const undo = () =>
        (
          vi.mocked(toast.success).mock.calls.at(-1)?.[1] as unknown as {
            action: { onClick(): Promise<void> };
          }
        ).action.onClick();
      const sent = () =>
        vi.mocked(handSendAction).mockResolvedValue({
          ok: true,
          id: 'send-1',
          dueAt: '2026-11-30T10:00:30Z',
        });
      beforeEach(() => {
        vi.mocked(toast.success).mockClear();
        vi.mocked(loadHandOptionsAction).mockResolvedValue(offer);
        sent();
        // The lists are read again after a Send, and that read never ends here: the
        // cache edit under test stays on screen (the server's skip is the database's test).
        rpc.mockImplementation(async (fn: string) =>
          fn === 'match_list_page' || fn === 'match_list_counts'
            ? new Promise(() => undefined)
            : { data: [], error: null },
        );
        // A wide screen shows the list beside the open post.
        window.matchMedia = ((query: string) => ({
          matches: true,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        })) as unknown as typeof window.matchMedia;
      });
      afterEach(() => {
        delete (window as Partial<Window>).matchMedia;
      });

      it('the sent role leaves the list and the next post opens', async () => {
        await sendByHand();
        await waitFor(() => expect(openJob()).toBe('r1'));
        await waitFor(() =>
          expect(
            rowsOf('Matches').some((r) => within(r).queryByText('Go engineer')),
          ).toBe(false),
        );
        expect(await matchesOption()).toBe('Matches (1)');
      });

      it('Undo cancels the email and puts the row back', async () => {
        vi.mocked(cancelHandSendAction).mockResolvedValue('cancelled');
        await sendByHand();
        await waitFor(() => expect(openJob()).toBe('r1'));
        await act(async () => {
          await undo();
        });
        await waitFor(() =>
          expect(
            within(rowsOf('Matches')[0]).getByText('Go engineer'),
          ).toBeTruthy(),
        );
      });

      it('Undo too late leaves the row out', async () => {
        vi.mocked(cancelHandSendAction).mockResolvedValue('too_late');
        await sendByHand();
        await waitFor(() => expect(openJob()).toBe('r1'));
        await act(async () => {
          await undo();
        });
        expect(
          rowsOf('Matches').some((r) => within(r).queryByText('Go engineer')),
        ).toBe(false);
      });

      it('a refused Send leaves the list as it was', async () => {
        vi.mocked(handSendAction).mockResolvedValue({
          ok: false,
          reason: 'sending_off',
        });
        await sendByHand();
        await waitFor(() =>
          expect(
            within(screen.getByRole('dialog')).getByText(/sending/i),
          ).toBeTruthy(),
        );
        expect(openJob()).toBe('q1');
        expect(within(hiddenRows()[0]).getByText('Go engineer')).toBeTruthy();
      });

      it('a Send answered after the user opened another post leaves that post open', async () => {
        const answer = deferred<Awaited<ReturnType<typeof handSendAction>>>();
        vi.mocked(handSendAction).mockReturnValue(answer.promise);
        await sendByHand(
          items([
            post({ jobId: 'x1', title: 'Third role', postedAt: hoursAgo(7) }),
          ])[0],
        );
        await waitFor(() => expect(handSendAction).toHaveBeenCalled());
        fireEvent.click(
          within(hiddenRows()[2]).getByRole('link', { hidden: true }),
        );
        await waitFor(() => expect(openJob()).toBe('x1'));
        answer.resolve({
          ok: true,
          id: 'send-1',
          dueAt: '2026-11-30T10:00:30Z',
        });
        await waitFor(() => expect(toast.success).toHaveBeenCalled());
        expect(openJob()).toBe('x1');
        await waitFor(() =>
          expect(
            hiddenRows().some((r) => within(r).queryByText('Go engineer')),
          ).toBe(false),
        );
      });
    });

    describe('a hand Send from Held', () => {
      const heldRow = () =>
        rowsOf('Held').find((r) => within(r).queryByText('Go engineer'));
      const openJob = () =>
        new URLSearchParams(window.location.search).get('job');
      const called = (fn: string) =>
        rpc.mock.calls.some(([name]) => name === fn);
      const undo = () =>
        (
          vi.mocked(toast.success).mock.calls.at(-1)?.[1] as unknown as {
            action: { onClick(): Promise<void> };
          }
        ).action.onClick();
      beforeEach(() => {
        vi.mocked(toast.success).mockClear();
        vi.mocked(loadHandOptionsAction).mockResolvedValue({
          addresses: ['jobs@acme.test'],
          title: 'Go engineer',
          company: null,
          profiles: [
            {
              id: P1,
              label: 'Backend',
              hasResume: true,
              resumeFilename: 'ada-backend.pdf',
              template: { subject: 'Application to {role}', body: 'Hi' },
            },
          ],
          values: { name: 'Ada', linkedin: 'https://linkedin.com/in/ada' },
          sendingOn: true,
          paused: false,
          pausedReason: null,
          missing: [],
          from: 'ada@gmail.com',
        });
        vi.mocked(handSendAction).mockResolvedValue({
          ok: true,
          id: 'send-1',
          dueAt: '2026-11-30T10:00:30Z',
        });
        vi.mocked(cancelHandSendAction).mockResolvedValue('cancelled');
        // The refetches never end here: what stays on screen is the cache as the Send left it.
        rpc.mockImplementation(async (fn: string) =>
          fn === 'match_list_page' || fn === 'match_list_counts'
            ? new Promise(() => undefined)
            : { data: [], error: null },
        );
        window.matchMedia = ((query: string) => ({
          matches: true,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        })) as unknown as typeof window.matchMedia;
      });
      afterEach(() => {
        delete (window as Partial<Window>).matchMedia;
      });

      it('keeps the row in Held and open through Send and Undo, and reads the counts again', async () => {
        renderView(
          { list: 'held', job: 'q1' },
          {
            list: items(QUALIFIED),
            extras: {
              ...EXTRAS,
              q1: { ...EXTRAS.q1, emailReason: 'not_sure' },
            },
            selected: QUALIFIED,
            details: detailsOf({ emailReason: 'not_sure' }),
            rescues: [],
          },
        );
        fireEvent.click(screen.getByRole('button', { name: 'Email by hand' }));
        const dialog = await screen.findByRole('dialog');
        const send = within(dialog).getByRole('button', { name: 'Send' });
        await waitFor(() => expect(send.hasAttribute('disabled')).toBe(false));
        rpc.mockClear();
        fireEvent.click(send);
        await waitFor(() => expect(toast.success).toHaveBeenCalled());
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        // No flicker: the row never left.
        expect(heldRow()).toBeTruthy();
        expect(openJob()).toBe('q1');
        // The detail as its refetch reads it: the email is live, so no decide buttons (a
        // decision would cancel the email); Cancel email is the control.
        const key = jobKey('posts', 'q1');
        // 'q1' is no uuid, so a real refetch reads nothing: the detail is set by hand, and
        // kept fresh so a mount does not read it again.
        const detailWith = (status: string) => {
          qc.setQueryDefaults(key, { staleTime: Infinity });
          act(() => {
            qc.setQueryData(key, {
              rows: QUALIFIED,
              details: detailsOf({ emailReason: 'not_sure' }),
              handEmail: {
                id: 'send-1',
                status,
                maybeSent: false,
                reason: null,
              },
              rescues: [],
              postings: [],
              decision: null,
              email: null,
            });
          });
        };
        await waitFor(() =>
          expect(qc.getQueryState(key)?.fetchStatus).toBe('idle'),
        );
        detailWith('pending');
        const article = () => within(screen.getByRole('article'));
        expect(
          await screen.findByRole('button', { name: 'Cancel email' }),
        ).toBeTruthy();
        expect(article().queryByRole('button', { name: 'Applied' })).toBeNull();
        await waitFor(() => expect(called('match_list_counts')).toBe(true));
        // Nothing was taken off the counts: the refetch alone changes them.
        expect(await listOptions()).toContain('Held (108)');
        fireEvent.keyDown(document.activeElement ?? document.body, {
          key: 'Escape',
        });

        rpc.mockClear();
        await act(async () => {
          await undo();
        });
        expect(cancelHandSendAction).toHaveBeenCalledWith('send-1');
        expect(heldRow()).toBeTruthy();
        expect(openJob()).toBe('q1');
        await waitFor(() => expect(called('match_list_counts')).toBe(true));
        await waitFor(() =>
          expect(qc.getQueryState(key)?.fetchStatus).toBe('idle'),
        );
        detailWith('cancelled');
        expect(
          await screen.findByRole('button', { name: 'Applied' }),
        ).toBeTruthy();
      });
    });

    describe('the hand email of a rescued post', () => {
      const rescued = (
        handEmail: Parameters<typeof renderView>[1] extends infer O
          ? O extends { handEmail?: infer H }
            ? H
            : never
          : never,
      ) =>
        renderView(
          { list: 'matches', job: 'r1' },
          {
            selected: [
              post({ jobId: 'r1', title: 'Rescued role', outcome: 'rejected' }),
            ],
            details: detailsOf({
              jobId: 'r1',
              rescue: { origin: 'disqualified' },
            }),
            handEmail,
          },
        );
      const article = () => within(screen.getByRole('article'));

      const SEND = '55555555-5555-4555-8555-555555555555';
      beforeEach(() => {
        refresh.mockClear();
        vi.mocked(toast.success).mockClear();
        vi.mocked(toast.error).mockClear();
        vi.mocked(cancelHandSendAction).mockClear();
      });
      it.each([
        [
          { id: SEND, status: 'pending', maybeSent: false, reason: null },
          'Emailing soon',
        ],
        [
          { id: SEND, status: 'sent', maybeSent: false, reason: null },
          'Emailed by hand',
        ],
        [
          {
            id: SEND,
            status: 'skipped',
            maybeSent: false,
            reason: 'address_today',
          },
          'Not sent: Address already emailed today',
        ],
        [
          {
            id: SEND,
            status: 'skipped',
            maybeSent: false,
            reason: 'not_rescued',
          },
          'Not sent: the rescue was undone',
        ],
        [
          { id: SEND, status: 'failed', maybeSent: true, reason: null },
          'May have been sent, check Gmail',
        ],
      ])('says %j', (handEmail, text) => {
        rescued(handEmail);
        expect(article().getByText(text)).toBeTruthy();
      });

      it('offers Cancel email only while pending; it cancels and reads the post again', async () => {
        vi.mocked(cancelHandSendAction).mockResolvedValue('cancelled');
        rescued({ id: SEND, status: 'sent', maybeSent: false, reason: null });
        expect(
          article().queryByRole('button', { name: 'Cancel email' }),
        ).toBeNull();
        cleanup();
        rescued({
          id: SEND,
          status: 'pending',
          maybeSent: false,
          reason: null,
        });
        const invalidate = vi.spyOn(qc, 'invalidateQueries');
        fireEvent.click(
          article().getByRole('button', { name: 'Cancel email' }),
        );
        await waitFor(() =>
          expect(cancelHandSendAction).toHaveBeenCalledWith(SEND),
        );
        await waitFor(() =>
          expect(invalidate).toHaveBeenCalledWith({
            predicate: expect.any(Function),
          }),
        );
        expect(invalidate).toHaveBeenCalledWith({ queryKey: ['emailEnv'] });
        // The role is on Matches again: the posts job, lists and counts are read again.
        const reads = invalidate.mock.calls
          .map(
            ([f]) => (f as { predicate?: (q: unknown) => boolean }).predicate,
          )
          .filter((f) => f !== undefined);
        const hit = (queryKey: readonly unknown[]) =>
          reads.some((f) => f({ queryKey }));
        expect(hit(listKey(params()))).toBe(true);
        expect(hit(countsKey(params()))).toBe(true);
        expect(hit(jobKey('posts', 'r1'))).toBe(true);
        expect(hit(listKey(params({ scope: 'board' })))).toBe(false);
        expect(refresh).not.toHaveBeenCalled();
        expect(toast.success).toHaveBeenCalledWith('Email cancelled');
      });

      it.each([
        ['too_late', 'Too late to cancel, the email is sending'],
        ['failed', "Couldn't cancel, try again"],
      ] as const)('Cancel email %s says so', async (result, text) => {
        vi.mocked(cancelHandSendAction).mockResolvedValue(result);
        rescued({
          id: SEND,
          status: 'pending',
          maybeSent: false,
          reason: null,
        });
        fireEvent.click(
          article().getByRole('button', { name: 'Cancel email' }),
        );
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(text));
      });

      it('says nothing for a cancelled or missing email', () => {
        rescued({
          id: SEND,
          status: 'cancelled',
          maybeSent: false,
          reason: null,
        });
        expect(article().queryByText(/Emailing|Emailed|Not sent/)).toBeNull();
        cleanup();
        rescued(null);
        expect(article().queryByText(/Emailing|Emailed|Not sent/)).toBeNull();
      });
    });
  });
});
