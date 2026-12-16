import { QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppView } from '@/lib/applications/view-state';
import { appViewHref } from '@/lib/applications/view-state';
import type { EmailRecord } from '@/lib/applications/emails';
import type { DecisionRow } from '@/lib/lists/fetch';
import type { JobPosting } from '@/lib/matches/postings';
import type { MatchRow } from '@/lib/matches/group';
import { makeQueryClient } from '@/lib/lists/query-client';
import {
  NOW,
  P1,
  hoursAgo,
  labels,
  matchRow,
} from '@/components/matches/test-fixtures';
import { ApplicationsView } from './applications-view';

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
// Ages are worded from the server render's time.
vi.mock('@/lib/lists/use-now', () => ({
  useNow: (iso: string) => new Date(iso),
}));
const decideJobAction = vi.hoisted(() => vi.fn());
const clearJobDecisionAction = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/actions', () => ({
  decideJobAction,
  clearJobDecisionAction,
}));
const blockAddress = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/preferences/sending/actions', () => ({ blockAddress }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const markViewed = vi.hoisted(() => vi.fn());
vi.mock('@/lib/matches/mark-viewed', () => ({ markViewed }));

/**
 * The browser client: every read is recorded, and answered from `db` the way the database
 * functions and tables would (one keyset page of a status, the counts, one job's reads).
 */
type Call = {
  fn: string;
  args?: Record<string, unknown>;
  filters: [string, string, unknown][];
  single?: boolean;
};
const calls: Call[] = [];
const db = {
  decisions: [] as DecisionRow[],
  /** The open job's match rows, by job id. */
  matches: {} as Record<string, MatchRow[]>,
  postings: {} as Record<string, JobPosting[]>,
  emails: [] as EmailRecord[],
  /** The user's blocked addresses. */
  blocked: [] as string[],
};
const filter = (c: Call, op: string, col: string) =>
  c.filters.find(([o, k]) => o === op && k === col)?.[2];

function answer(c: Call): unknown[] {
  const byDecided = (a: DecisionRow, b: DecisionRow) =>
    a.decidedAt === b.decidedAt
      ? a.jobId.localeCompare(b.jobId)
      : b.decidedAt.localeCompare(a.decidedAt);
  switch (c.fn) {
    case 'job_decision_page': {
      const a = c.args ?? {};
      const at = a.p_after_at as string | null | undefined;
      const after = a.p_after_job as string | null | undefined;
      const one = filter(c, 'eq', 'jobId');
      return db.decisions
        .filter((d) => d.status === a.p_status)
        .sort(byDecided)
        .filter(
          (d) =>
            !at ||
            d.decidedAt < at ||
            (d.decidedAt === at && d.jobId > (after ?? '')),
        )
        .slice(0, Math.min((a.p_limit as number) ?? 20, 100))
        .filter((d) => !one || d.jobId === one)
        .map((d) => ({ ...d }));
    }
    case 'job_decision_counts':
      return ['applied', 'dismissed', 'expired'].map((status) => ({
        status,
        count: db.decisions.filter((d) => d.status === status).length,
      }));
    case 'job_decisions':
      return db.decisions
        .filter((d) => d.jobId === filter(c, 'eq', 'jobId'))
        .map((d) => ({ status: d.status, decidedAt: d.decidedAt }));
    case 'match_details':
      return db.matches[c.args?.p_job_id as string] ?? [];
    case 'job_postings':
      return db.postings[c.args?.p_job_id as string] ?? [];
    case 'email_sends': {
      const one = filter(c, 'eq', 'jobId');
      const some = filter(c, 'in', 'jobId') as string[] | undefined;
      return db.emails
        .filter((e) => (one ? e.jobId === one : some?.includes(e.jobId)))
        .map((e) => ({
          id: `send-${e.jobId}`,
          jobId: e.jobId,
          source: e.source,
          status: e.maybeSent ? 'failed' : 'sent',
          toAddress: e.toAddress,
          sentAt: e.sentAt,
          claimedAt: e.claimedAt,
          subject: e.subject,
          body: e.body,
          attachmentFilename: e.attachmentFilename,
          gmailThreadId: e.threadId,
          maybeSent: e.maybeSent,
        }));
    }
    case 'blocked_addresses':
      return db.blocked.map((address, i) => ({
        id: `b${i}`,
        address,
        createdAt: NOW,
      }));
    case 'email_questions': {
      const send = filter(c, 'eq', 'emailSendId') as string;
      return db.emails.find((e) => `send-${e.jobId}` === send)?.questions ?? [];
    }
    default:
      return [];
  }
}

function builder(c: Call) {
  const b = {
    select: () => b,
    or: () => b,
    order: () => b,
    limit: () => b,
    upsert: () => b,
    eq: (col: string, v: unknown) => {
      c.filters.push(['eq', col, v]);
      return b;
    },
    in: (col: string, v: unknown) => {
      c.filters.push(['in', col, v]);
      return b;
    },
    maybeSingle: () => {
      c.single = true;
      return b;
    },
    then: (
      ok: (v: { data: unknown; error: null }) => unknown,
      fail?: (e: unknown) => unknown,
    ) =>
      Promise.resolve()
        .then(() => {
          calls.push(c);
          const data = answer(c);
          return { data: c.single ? (data[0] ?? null) : data, error: null };
        })
        .then(ok, fail),
  };
  return b;
}
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({
    rpc: (fn: string, args?: Record<string, unknown>) =>
      builder({ fn, args, filters: [] }),
    from: (fn: string) => builder({ fn, filters: [] }),
  }),
}));

/** IntersectionObserver stand-in: `scrollToEnd` brings every sentinel into view. */
let observers: ((e: { isIntersecting: boolean }[]) => void)[] = [];
const scrollToEnd = () =>
  act(() => {
    for (const cb of observers) cb([{ isIntersecting: true }]);
  });

let qc = makeQueryClient();
beforeEach(() => {
  qc = makeQueryClient();
  qc.setDefaultOptions({
    queries: { ...qc.getDefaultOptions().queries, retry: false },
  });
  calls.length = 0;
  db.decisions = DECISIONS.map((d) => ({ ...d }));
  db.matches = {};
  db.postings = {};
  db.emails = [];
  db.blocked = [];
  observers = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      cb: (e: { isIntersecting: boolean }[]) => void;
      constructor(cb: (e: { isIntersecting: boolean }[]) => void) {
        this.cb = cb;
        observers.push(cb);
      }
      observe() {
        // The sentinel is reported in view only by `scrollToEnd`.
      }
      disconnect() {
        observers = observers.filter((o) => o !== this.cb);
      }
    },
  );
  markViewed.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockClear();
  refresh.mockClear();
  decideJobAction.mockReset();
  clearJobDecisionAction.mockReset();
  blockAddress.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  markViewed.mockReset();
});

// The generated row type says non-null; the columns are nullable in Postgres.
type Over = { [K in keyof DecisionRow]?: DecisionRow[K] | null };

const A1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const A2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const D1 = 'dddddddd-0000-4000-8000-000000000001';
const X1 = 'eeeeeeee-0000-4000-8000-000000000001';

const decision = (over: Over = {}): DecisionRow =>
  ({
    jobId: A1,
    status: 'applied',
    reason: null,
    note: null,
    decidedAt: hoursAgo(48),
    kind: 'job',
    title: 'Senior Full-stack Engineer',
    companyName: 'Acme',
    location: 'Paris, France',
    publishedAt: null,
    postedAt: hoursAgo(100),
    closed: false,
    postingUrl: 'https://www.linkedin.com/jobs/view/1',
    applyUrl: null,
    channels: ['LINKEDIN_JOB_BOARD'],
    hasMatch: true,
    ...over,
  }) as DecisionRow;

const DECISIONS: DecisionRow[] = [
  decision({ jobId: A1, title: 'Applied one', decidedAt: hoursAgo(5) }),
  decision({
    jobId: A2,
    title: 'Applied two',
    companyName: 'Globex',
    location: 'Berlin, Germany',
    decidedAt: hoursAgo(48),
  }),
  decision({
    jobId: D1,
    title: 'Dismissed one',
    status: 'dismissed',
    reason: 'seniority',
    note: 'Wants a lead',
    decidedAt: hoursAgo(72),
  }),
  decision({
    jobId: X1,
    title: 'Expired one',
    status: 'expired',
    decidedAt: hoursAgo(48),
  }),
];

const render = (ui: React.ReactElement) =>
  rtlRender(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    ),
  });

function renderView(
  opts: {
    decisions?: DecisionRow[];
    initial?: Partial<AppView>;
    selected?: MatchRow[];
    postings?: JobPosting[];
    emails?: EmailRecord[];
    blockedAddresses?: string[];
    gmailFrom?: string | null | Promise<string | null>;
  } = {},
) {
  if (opts.decisions) db.decisions = opts.decisions;
  const initial: AppView = { status: 'applied', job: null, ...opts.initial };
  if (initial.job && opts.selected) db.matches[initial.job] = opts.selected;
  if (initial.job && opts.postings) db.postings[initial.job] = opts.postings;
  if (opts.emails) db.emails = opts.emails;
  if (opts.blockedAddresses) db.blocked = opts.blockedAddresses;
  window.history.replaceState(null, '', appViewHref(initial));
  render(
    <ApplicationsView
      now={NOW}
      userId="u1"
      labels={labels}
      profileLabels={{ [P1]: 'Full-stack engineer' }}
      gmailFrom={
        opts.gmailFrom instanceof Promise
          ? opts.gmailFrom
          : Promise.resolve(
              opts.gmailFrom === undefined ? 'me@gmail.com' : opts.gmailFrom,
            )
      }
    />,
  );
}

// Hidden included: an open dialog hides the page from role queries until the save answers.
const list = (name: string) =>
  screen.findByRole('list', { name, hidden: true });
const tab = (name: string) => screen.getByRole('tab', { name, hidden: true });
const rows = async (name: string) =>
  within(await list(name))
    .getAllByRole('link', { hidden: true })
    .map((l) => l.querySelector('h3')?.textContent);
/** The database's decision row of a job. */
const dbRow = (jobId: string) => {
  const row = db.decisions.find((d) => d.jobId === jobId);
  if (!row) throw new Error(`no decision ${jobId}`);
  return row;
};
const reads = (fn: string) => calls.filter((c) => c.fn === fn);
const article = () => screen.findByRole('article');
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

describe('ApplicationsView list', () => {
  it('lists applied jobs by default with counts on the three switches', async () => {
    renderView();
    const tabs = within(screen.getByRole('tablist', { name: 'Status' }));
    expect(await tabs.findByRole('tab', { name: 'Applied (2)' })).toBeTruthy();
    expect(tabs.getByRole('tab', { name: 'Not for me (1)' })).toBeTruthy();
    expect(tabs.getByRole('tab', { name: 'Expired (1)' })).toBeTruthy();
    const links = within(await list('Applied')).getAllByRole('link');
    expect(links.map((l) => l.querySelector('h3')?.textContent)).toEqual([
      'Applied one',
      'Applied two',
    ]);
    expect(links[0].textContent).toContain('Acme · Paris, France');
    expect(links[0].textContent).toContain('LinkedIn');
    expect(links[0].textContent).toContain('Applied 5 h ago');
    expect(links[1].textContent).toContain('Applied 2 days ago');
    expect(links[0].getAttribute('href')).toBe(`/applications?job=${A1}`);
  });

  it('reads only the shown status, 20 decisions first', async () => {
    renderView();
    await list('Applied');
    expect(reads('job_decision_page')).toHaveLength(1);
    expect(reads('job_decision_page')[0].args).toMatchObject({
      p_status: 'applied',
      p_limit: 20,
    });
    expect(reads('job_decision_list')).toHaveLength(0);
  });

  it('shows a dash for a count not read yet', () => {
    renderView();
    expect(screen.getByRole('tab', { name: 'Applied (–)' })).toBeTruthy();
  });

  it('scrolling loads 10 more decisions', async () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      decision({
        jobId: `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`,
        title: `Applied ${i}`,
        // Every second pair shares its decision time: a page may end inside a tie.
        decidedAt: hoursAgo(1 + Math.floor(i / 2)),
      }),
    );
    renderView({ decisions: many });
    expect(await rows('Applied')).toHaveLength(20);
    await scrollToEnd();
    await waitFor(async () => expect(await rows('Applied')).toHaveLength(25));
    expect(await rows('Applied')).toEqual(many.map((d) => d.title));
    const pages = reads('job_decision_page');
    expect(pages).toHaveLength(2);
    expect(pages[1].args).toMatchObject({
      p_status: 'applied',
      p_after_at: many[19].decidedAt,
      p_after_job: many[19].jobId,
      p_limit: 10,
    });
    // A page shorter than its limit ends the list.
    await scrollToEnd();
    expect(reads('job_decision_page')).toHaveLength(2);
  });

  it('switches to Not for me in the URL, closing the open job', async () => {
    renderView({ initial: { job: A1 } });
    await article();
    fireEvent.click(screen.getByRole('tab', { name: /Not for me/ }));
    expect(window.location.search).toBe('?status=dismissed');
    expect(await rows('Not for me')).toEqual(['Dismissed one']);
    expect(push).not.toHaveBeenCalled();
  });

  it('switches to Expired in the URL, closing the open job', async () => {
    renderView({ initial: { job: A1 } });
    await article();
    fireEvent.click(screen.getByRole('tab', { name: /Expired/ }));
    expect(window.location.search).toBe('?status=expired');
    expect(await rows('Expired')).toEqual(['Expired one']);
  });

  it('opens a job in place, reading only its detail', async () => {
    renderView();
    const [first] = within(await list('Applied')).getAllByRole('link');
    const before = calls.length;
    fireEvent.click(first);
    expect(window.location.search).toBe(`?job=${A1}`);
    expect(
      await screen.findByRole('heading', { name: 'Applied one', level: 2 }),
    ).toBeTruthy();
    const after = calls.slice(before).map((c) => c.fn);
    expect(after).not.toContain('job_decision_counts');
    expect(
      calls
        .slice(before)
        .filter((c) => c.fn === 'job_decision_page' && !c.filters.length),
    ).toHaveLength(0);
    expect(push).not.toHaveBeenCalled();
  });

  it('shows "Marked expired" on an expired row', async () => {
    renderView({ initial: { status: 'expired' } });
    const [row] = within(await list('Expired')).getAllByRole('link');
    expect(row.textContent).toContain('Expired one');
    expect(row.textContent).toContain('Marked expired 2 days ago');
    expect(row.getAttribute('href')).toBe(
      `/applications?status=expired&job=${X1}`,
    );
  });

  it('opens a job under its own status when the link names the other', async () => {
    renderView({ initial: { status: 'applied', job: D1 } });
    expect(await screen.findByText('Wants a lead')).toBeTruthy();
    expect(
      screen
        .getByRole('tab', { name: /Not for me/ })
        .getAttribute('aria-selected'),
    ).toBe('true');
    expect(
      within(await list('Not for me')).getByText('Dismissed one'),
    ).toBeTruthy();
  });

  it('shows the reason on a not-for-me row', async () => {
    renderView({ initial: { status: 'dismissed' } });
    const [row] = within(await list('Not for me')).getAllByRole('link');
    expect(row.textContent).toContain('Dismissed one');
    expect(row.textContent).toContain(
      'Not for me · Wrong seniority · 3 days ago',
    );
    expect(row.getAttribute('href')).toBe(
      `/applications?status=dismissed&job=${D1}`,
    );
  });

  it('a decision the block wrote reads "Not for me · You blocked this author"', async () => {
    renderView({
      initial: { status: 'dismissed', job: D1 },
      decisions: [
        decision({
          jobId: D1,
          title: 'Blocked one',
          status: 'dismissed',
          reason: 'blocked_author',
          decidedAt: hoursAgo(72),
        }),
      ],
    });
    const [row] = within(await list('Not for me')).getAllByRole('link');
    expect(row.textContent).toContain(
      'Not for me · You blocked this author · 3 days ago',
    );
    // The open job's Reason line (the row's text also holds the date, so it is not this element).
    expect(await screen.findByText('You blocked this author')).toBeTruthy();
    expect(screen.queryByText('No reason')).toBeNull();
  });

  it('marks a post role as a social post', async () => {
    renderView({
      decisions: [
        decision({
          jobId: A1,
          title: 'Post role',
          kind: 'post_role',
          decidedAt: hoursAgo(1),
        }),
        decision({ jobId: A2, title: 'Listing' }),
      ],
    });
    const [post, listing] = within(await list('Applied')).getAllByRole('link');
    expect(within(post).getByText('Social post')).toBeTruthy();
    expect(within(listing).queryByText('Social post')).toBeNull();
  });

  it('names a rescued Junk post, which has no title, and marks it a social post', async () => {
    renderView({
      decisions: [
        decision({
          jobId: A1,
          title: null,
          companyName: null,
          location: null,
          kind: 'post',
          channels: ['LINKEDIN_POSTS'],
          postingUrl: 'https://www.linkedin.com/posts/jp1',
          hasMatch: false,
        }),
      ],
      initial: { job: A1 },
    });
    const [row] = within(await list('Applied')).getAllByRole('link');
    expect(
      within(row).getByRole('heading', { name: 'LinkedIn post', level: 3 }),
    ).toBeTruthy();
    expect(within(row).getByText('Social post')).toBeTruthy();
    expect(
      await screen.findByRole('heading', { name: 'LinkedIn post', level: 2 }),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Open post' }).getAttribute('href'),
    ).toBe('https://www.linkedin.com/posts/jp1');
  });

  it('shows Closed on a closed job', async () => {
    renderView({
      decisions: [
        decision({
          jobId: A1,
          title: 'Closed one',
          closed: true,
          decidedAt: hoursAgo(1),
        }),
        decision({ jobId: A2, title: 'Open one' }),
      ],
    });
    const [closed, open] = within(await list('Applied')).getAllByRole('link');
    expect(within(closed).getByText('Closed')).toBeTruthy();
    expect(within(open).queryByText('Closed')).toBeNull();
  });

  it('shows the empty state for each status', async () => {
    renderView({ decisions: [] });
    expect(
      await screen.findByText('Jobs you mark applied show here'),
    ).toBeTruthy();
    cleanup();
    renderView({ decisions: [], initial: { status: 'dismissed' } });
    expect(
      await screen.findByText('Jobs you mark not for me show here'),
    ).toBeTruthy();
    cleanup();
    renderView({ decisions: [], initial: { status: 'expired' } });
    expect(
      await screen.findByText('Jobs you mark expired show here'),
    ).toBeTruthy();
  });
});

describe('ApplicationsView detail', () => {
  it('shows why it matched when the match is still there', async () => {
    renderView({
      initial: { job: A1 },
      selected: [matchRow({ jobId: A1, title: 'Applied one' })],
    });
    expect(
      await screen.findByRole('heading', { name: 'Applied one', level: 2 }),
    );
    expect(screen.getByText(/Why it matched/)).toBeTruthy();
    // The matches page's own actions are not offered here.
    expect(screen.queryByRole('button', { name: 'Applied' })).toBeNull();
  });

  it('reads the open job with every outcome and kind, seen or not', async () => {
    renderView({ initial: { job: A1 } });
    await article();
    expect(reads('match_details')[0].args).toMatchObject({
      p_job_id: A1,
      p_seen_only: false,
      p_outcome: null,
      p_kind: null,
    });
  });

  it('puts the actions under the post links, before the description', async () => {
    renderView({
      initial: { job: A1 },
      selected: [
        matchRow({
          jobId: A1,
          title: 'Applied one',
          descriptionText: 'The job description',
        }),
      ],
    });
    const description = await screen.findByText('The job description');
    const open = screen.getByRole('link', { name: 'Open post' });
    const move = screen.getByRole('button', { name: 'Move to Not for me' });
    const follows = (a: Node, b: Node) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(open, move)).toBe(true);
    expect(follows(move, description)).toBe(true);
  });

  it('shows the job without Why it matched when its match is gone', async () => {
    renderView({ initial: { job: A1 } });
    expect(
      await screen.findByRole('heading', { name: 'Applied one', level: 2 }),
    ).toBeTruthy();
    expect(
      within(await article()).getByText(/Acme/, { selector: 'p' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Open post' }).getAttribute('href'),
    ).toBe('https://www.linkedin.com/jobs/view/1');
    expect(screen.queryByText(/Why it matched/)).toBeNull();
    // The actions sit right under the links, inside the job's article.
    const move = within(await article()).getByRole('button', {
      name: 'Move to Not for me',
    });
    expect(
      screen
        .getByRole('link', { name: 'Open post' })
        .compareDocumentPosition(move) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('marks the job viewed in the cache, never refreshing', async () => {
    renderView({ initial: { job: A1 } });
    fireEvent.click(await screen.findByRole('link', { name: 'Open post' }));
    await waitFor(() => expect(markViewed).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('shows the merged postings of a decided job whose match is gone', async () => {
    const posting = (rawItemId: string, title: string, shown: boolean) => ({
      rawItemId,
      channel: 'linkedin-job-board',
      title,
      location: 'Berlin',
      postedAt: '2026-11-17T09:00:00Z',
      postingUrl: `https://www.linkedin.com/jobs/view/${rawItemId}`,
      shown,
      titleDiffers: !shown,
      placeDiffers: false,
      descriptionDiffers: false,
      applyUrl: null,
      closed: false,
      fits: false,
    });
    renderView({
      initial: { job: A1 },
      postings: [
        posting('1', 'Applied one', true),
        posting('2', 'Other', false),
      ],
    });
    const a = await article();
    expect(within(a).getByText('Merged · 2 postings')).toBeTruthy();
    expect(
      within(a).getByText('2 postings share this apply link'),
    ).toBeTruthy();
  });

  it('shows no merged postings for a decided job with one posting', async () => {
    renderView({ initial: { job: A1 } });
    await article();
    expect(screen.queryByText(/Merged ·/)).toBeNull();
    expect(screen.queryByText(/share this apply link/)).toBeNull();
  });

  it('shows a closed job that still has its match', async () => {
    renderView({
      decisions: [decision({ jobId: A1, title: 'Applied one', closed: true })],
      initial: { job: A1 },
      selected: [matchRow({ jobId: A1, title: 'Applied one', closed: true })],
    });
    expect(
      await screen.findByRole('heading', { name: 'Applied one', level: 2 }),
    ).toBeTruthy();
    expect(screen.getByText(/Why it matched/)).toBeTruthy();
  });

  it('says so when the job is not in Applications', async () => {
    renderView({ initial: { job: 'ffffffff-0000-4000-8000-000000000000' } });
    expect(
      await screen.findByText("This job isn't in your applications"),
    ).toBeTruthy();
  });

  it('Move back to Matches asks first, then clears', async () => {
    clearJobDecisionAction.mockImplementation(async () => {
      db.decisions = db.decisions.filter((d) => d.jobId !== A1);
      return { status: 'saved' };
    });
    renderView({ initial: { job: A1 } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Move back to Matches' }),
    );
    expect(
      await screen.findByText(
        'Move back to Matches? It shows there again only if it still matches and was seen in the last 7 days.',
      ),
    ).toBeTruthy();
    expect(clearJobDecisionAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Move back' }));
    await waitFor(() =>
      expect(clearJobDecisionAction).toHaveBeenCalledWith(A1),
    );
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(await rows('Applied')).toEqual(['Applied two']);
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Applied (1)' })).toBeTruthy(),
    );
    expect(toast.success).toHaveBeenCalledWith('Moved back to Matches');
    expect(refresh).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('moving a job to Not for me takes it out of Applied at once and opens it under Not for me', async () => {
    const save = deferred<{ status: 'saved' }>();
    decideJobAction.mockReturnValue(save.promise);
    renderView({ initial: { job: A1 } });
    expect(await rows('Applied')).toEqual(['Applied one', 'Applied two']);
    await screen.findByRole('tab', { name: 'Applied (2)' });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Move to Not for me' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Not for me' }));
    await waitFor(() =>
      expect(decideJobAction).toHaveBeenCalledWith({
        jobId: A1,
        status: 'dismissed',
      }),
    );
    // Before the save answers: out of Applied, the counts moved.
    await waitFor(async () =>
      expect(await rows('Applied')).toEqual(['Applied two']),
    );
    expect(tab('Applied (1)')).toBeTruthy();
    expect(tab('Not for me (2)')).toBeTruthy();

    const a1 = dbRow(A1);
    a1.status = 'dismissed';
    a1.decidedAt = hoursAgo(0);
    await act(async () => save.resolve({ status: 'saved' }));
    await waitFor(() =>
      expect(window.location.search).toBe(`?status=dismissed&job=${A1}`),
    );
    expect(
      screen
        .getByRole('tab', { name: /Not for me/ })
        .getAttribute('aria-selected'),
    ).toBe('true');
    expect(await rows('Not for me')).toEqual(['Applied one', 'Dismissed one']);
    expect(
      await screen.findByRole('heading', { name: /^Not for me ·/ }),
    ).toBeTruthy();
    expect(toast.success).toHaveBeenCalledWith('Moved to Not for me');
  });

  it('a move never refreshes the router', async () => {
    decideJobAction.mockResolvedValue({ status: 'saved' });
    renderView({ initial: { status: 'dismissed', job: D1 } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Mark applied' }),
    );
    await waitFor(() => expect(window.location.search).toBe(`?job=${D1}`));
    expect(refresh).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('a refused move puts it back', async () => {
    const save = deferred<{ status: 'failed' }>();
    decideJobAction.mockReturnValue(save.promise);
    renderView({ initial: { job: A1 } });
    await screen.findByRole('tab', { name: 'Applied (2)' });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Move to Not for me' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Not for me' }));
    await waitFor(async () =>
      expect(await rows('Applied')).toEqual(['Applied two']),
    );
    await act(async () => save.resolve({ status: 'failed' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't save. Try again."),
    );
    expect(await rows('Applied')).toEqual(['Applied one', 'Applied two']);
    expect(tab('Applied (2)')).toBeTruthy();
    expect(tab('Not for me (1)')).toBeTruthy();
    expect(window.location.search).toBe(`?job=${A1}`);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a move toast offers no Undo', async () => {
    decideJobAction.mockResolvedValue({ status: 'saved' });
    renderView({ initial: { status: 'dismissed', job: D1 } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Mark applied' }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Moved to Applied'),
    );
    expect(toast.success.mock.calls[0]).toHaveLength(1);
  });

  it('shows the reason and note, and Mark applied moves it to Applied', async () => {
    decideJobAction.mockResolvedValue({ status: 'saved' });
    renderView({ initial: { status: 'dismissed', job: D1 } });
    expect(await screen.findByText('Wrong seniority')).toBeTruthy();
    expect(screen.getByText('Wants a lead')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mark applied' }));
    await waitFor(() =>
      expect(decideJobAction).toHaveBeenCalledWith({
        jobId: D1,
        status: 'applied',
      }),
    );
    await waitFor(() => expect(window.location.search).toBe(`?job=${D1}`));
  });

  it('Edit reason saves the new reason', async () => {
    decideJobAction.mockImplementation(
      async (d: { jobId: string; reason?: string; note?: string }) => {
        const row = dbRow(d.jobId);
        row.reason = d.reason as string;
        return { status: 'saved' };
      },
    );
    renderView({ initial: { status: 'dismissed', job: D1 } });
    fireEvent.click(await screen.findByRole('button', { name: 'Edit reason' }));
    const select = await screen.findByRole('combobox');
    expect(select.textContent).toContain('Wrong seniority');
    expect((screen.getByLabelText(/note/i) as HTMLTextAreaElement).value).toBe(
      'Wants a lead',
    );
    fireEvent.click(select);
    const option = await screen.findByRole('option', { name: 'Salary' });
    fireEvent.pointerDown(option);
    fireEvent.pointerUp(option);
    fireEvent.mouseUp(option);
    fireEvent.click(option);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(decideJobAction).toHaveBeenCalledWith({
        jobId: D1,
        status: 'dismissed',
        reason: 'salary',
        note: 'Wants a lead',
      }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Reason saved'),
    );
    const [row] = within(await list('Not for me')).getAllByRole('link');
    expect(row.textContent).toContain('Not for me · Salary');
    expect(window.location.search).toBe(`?status=dismissed&job=${D1}`);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('an expired job offers Mark applied, Move to Not for me and Move back', async () => {
    renderView({ initial: { status: 'expired', job: X1 } });
    expect(
      await screen.findByRole('heading', { name: 'Marked expired 2 days ago' }),
    ).toBeTruthy();
    expect(screen.queryByText('Reason')).toBeNull();
    expect(screen.getByRole('button', { name: 'Mark applied' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Move to Not for me' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Move back to Matches' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit reason' })).toBeNull();
  });

  it('Mark applied on an expired job moves it to Applied', async () => {
    decideJobAction.mockResolvedValue({ status: 'saved' });
    renderView({ initial: { status: 'expired', job: X1 } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Mark applied' }),
    );
    await waitFor(() =>
      expect(decideJobAction).toHaveBeenCalledWith({
        jobId: X1,
        status: 'applied',
      }),
    );
    await waitFor(() => expect(window.location.search).toBe(`?job=${X1}`));
    expect(toast.success).toHaveBeenCalledWith('Moved to Applied');
  });

  it('Move to Not for me on an expired job saves a dismissal', async () => {
    decideJobAction.mockResolvedValue({ status: 'saved' });
    renderView({ initial: { status: 'expired', job: X1 } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Move to Not for me' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Not for me' }));
    await waitFor(() =>
      expect(decideJobAction).toHaveBeenCalledWith({
        jobId: X1,
        status: 'dismissed',
      }),
    );
    await waitFor(() =>
      expect(window.location.search).toBe(`?status=dismissed&job=${X1}`),
    );
  });

  it('reports a refused save with a toast', async () => {
    decideJobAction.mockResolvedValue({ status: 'failed' });
    renderView({ initial: { status: 'dismissed', job: D1 } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Mark applied' }),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't save. Try again."),
    );
    expect(window.location.search).toBe(`?status=dismissed&job=${D1}`);
  });
});

const email = (over: Partial<EmailRecord> = {}): EmailRecord => ({
  jobId: A1,
  source: 'auto',
  toAddress: 'Jobs@Acme.com',
  sentAt: hoursAgo(5),
  claimedAt: hoursAgo(5),
  subject: 'Full-stack role',
  body: 'Hello,\nI saw your post.',
  attachmentFilename: 'cv.pdf',
  threadId: '18c2f0a9',
  maybeSent: false,
  questions: [],
  ...over,
});

describe('ApplicationsView emails', () => {
  const open = (opts: Parameters<typeof renderView>[0] = {}) =>
    renderView({ initial: { job: A1 }, ...opts });

  it("opening a job reads its email with the server's Gmail address", async () => {
    renderView({ emails: [email()], gmailFrom: 'owner@gmail.com' });
    const [first] = within(await list('Applied')).getAllByRole('link');
    fireEvent.click(first);
    expect(
      (await screen.findByRole('link', { name: 'Open in Gmail' })).getAttribute(
        'href',
      ),
    ).toBe(
      'https://mail.google.com/mail/?authuser=owner%40gmail.com#all/18c2f0a9',
    );
    expect(
      reads('email_sends').some((c) => filter(c, 'eq', 'jobId') === A1),
    ).toBe(true);
  });

  it('the list renders while the Gmail address is still loading', async () => {
    const never = new Promise<string | null>(() => undefined);
    renderView({ initial: { job: A1 }, emails: [email()], gmailFrom: never });
    expect(await rows('Applied')).toEqual(['Applied one', 'Applied two']);
    // The email shows meanwhile, without the link that needs the address.
    expect(
      await screen.findByRole('heading', { name: 'Emailed' }),
    ).toBeTruthy();
    expect(screen.getByText('Full-stack role')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Open in Gmail' })).toBeNull();
  });

  it('shows a sent email with its address, subject, body and Gmail link', async () => {
    open({ emails: [email()] });
    expect(
      await screen.findByRole('heading', { name: 'Emailed' }),
    ).toBeTruthy();
    expect(screen.getByText('Jobs@Acme.com')).toBeTruthy();
    expect(screen.getByText('Full-stack role')).toBeTruthy();
    const body = screen.getByText(/I saw your post/);
    expect(body.textContent).toBe('Hello,\nI saw your post.');
    expect(body.className).toContain('whitespace-pre-wrap');
    expect(
      (await screen.findByRole('link', { name: 'Open in Gmail' })).getAttribute(
        'href',
      ),
    ).toBe(
      'https://mail.google.com/mail/?authuser=me%40gmail.com#all/18c2f0a9',
    );
  });

  it("shows the post's questions, marking the required ones", async () => {
    open({
      emails: [
        email({
          questions: [
            { quote: 'Include your salary expectations', required: 'yes' },
            { quote: 'Tell us about a side project', required: 'no' },
            { quote: 'Share your notice period', required: 'unsure' },
          ],
        }),
      ],
    });
    expect(await screen.findByText('Questions in the post')).toBeTruthy();
    const items = screen.getAllByRole('listitem');
    const q = items.filter((i) =>
      /salary|side project|notice/.test(i.textContent ?? ''),
    );
    expect(q).toHaveLength(3);
    expect(q[0].textContent).toContain('required');
    expect(q[1].textContent).not.toContain('required');
    expect(q[2].textContent).not.toContain('required');
  });

  it('shows no questions heading when the post had none', async () => {
    open({ emails: [email()] });
    await screen.findByRole('heading', { name: 'Emailed' });
    expect(screen.queryByText('Questions in the post')).toBeNull();
  });

  it('says Sent by hand for a hand send', async () => {
    open({ emails: [email({ source: 'hand' })] });
    expect(
      await screen.findByRole('heading', { name: 'Sent by hand' }),
    ).toBeTruthy();
  });

  it('shows no email section for a job without one', async () => {
    open({});
    await article();
    expect(screen.queryByRole('heading', { name: 'Emailed' })).toBeNull();
  });

  it('shows a maybe-sent email without a link or body', async () => {
    open({
      emails: [
        email({
          maybeSent: true,
          sentAt: null,
          subject: null,
          body: null,
          threadId: null,
        }),
      ],
    });
    expect(
      await screen.findByRole('heading', {
        name: 'May have been sent, check Gmail',
      }),
    ).toBeTruthy();
    expect(screen.getByText('Jobs@Acme.com')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Open in Gmail' })).toBeNull();
  });

  it('blocks the address and then shows Blocked', async () => {
    blockAddress.mockImplementation(async (address: string) => {
      db.blocked.push(address.toLowerCase());
      return { status: 'saved' };
    });
    open({ emails: [email()] });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Never email this address' }),
    );
    await waitFor(() => expect(screen.getByText('Blocked')).toBeTruthy());
    expect(blockAddress).toHaveBeenCalledWith('Jobs@Acme.com');
    expect(
      screen.queryByRole('button', { name: 'Never email this address' }),
    ).toBeNull();
  });

  it('keeps the button and toasts when blocking fails', async () => {
    blockAddress.mockResolvedValue({ status: 'failed' });
    open({ emails: [email()] });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Never email this address' }),
    );
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.queryByText('Blocked')).toBeNull();
  });

  it('after blocking, another job to the same address shows Blocked', async () => {
    blockAddress.mockImplementation(async (address: string) => {
      db.blocked.push(address.toLowerCase());
      return { status: 'saved' };
    });
    open({ emails: [email(), email({ jobId: A2, subject: 'Second' })] });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Never email this address' }),
    );
    await waitFor(() => expect(screen.getByText('Blocked')).toBeTruthy());
    const [, second] = within(await list('Applied')).getAllByRole('link', {
      hidden: true,
    });
    fireEvent.click(second);
    expect(await screen.findByText('Second')).toBeTruthy();
    expect(screen.getByText('Blocked')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Never email this address' }),
    ).toBeNull();
  });

  it('shows Blocked from the start for an already blocked address', async () => {
    open({ emails: [email()], blockedAddresses: ['jobs@acme.com'] });
    expect(await screen.findByText('Blocked')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Never email this address' }),
    ).toBeNull();
  });

  it('marks an emailed job in the list, reading the marks of the page only', async () => {
    renderView({ emails: [email()] });
    const links = within(await list('Applied')).getAllByRole('link');
    await waitFor(() => expect(links[0].textContent).toContain('Emailed'));
    expect(links[1].textContent).not.toContain('Emailed');
    expect(
      reads('email_sends').every(
        (c) =>
          JSON.stringify(filter(c, 'in', 'jobId')) === JSON.stringify([A1, A2]),
      ),
    ).toBe(true);
  });

  it('marks a maybe-sent job as May have been sent in the list', async () => {
    renderView({ emails: [email({ maybeSent: true })] });
    const links = within(await list('Applied')).getAllByRole('link');
    await waitFor(() =>
      expect(links[0].textContent).toContain('May have been sent'),
    );
    expect(links[0].textContent).not.toContain('Emailed');
  });

  it('leaves out the Gmail link for a thread id that is not hex', async () => {
    open({ emails: [email({ threadId: 'thr1/../x' })] });
    expect(
      await screen.findByRole('heading', { name: 'Emailed' }),
    ).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Open in Gmail' })).toBeNull();
  });
});
