import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  type InfiniteData,
} from '@tanstack/react-query';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearJobDecisionAction,
  decideJobAction,
  decideReviewAction,
} from '@/app/(app)/actions';
import type { ListPage } from '@/lib/lists/fetch';
import {
  countsKey,
  jobKey,
  listKey,
  type Cursor,
  type ListName,
  type ListParams,
} from '@/lib/lists/keys';
import { useListDecisions } from '@/lib/lists/use-list-decisions';
import { usePagedList } from '@/lib/lists/use-paged-list';
import { notCheckedText } from '@/lib/matches/checks';
import { groupByJob } from '@/lib/matches/group';
import { MatchDetail } from './match-detail';
import { sendFitText } from '@/lib/posts/email-reason';
import type { MatchRow } from '@/lib/matches/group';
import { MatchRowLink } from './match-row';
import {
  NOW,
  P1,
  P2,
  checks,
  hoursAgo,
  facts,
  labels,
  matchRow,
} from './test-fixtures';

const refresh = vi.hoisted(() => vi.fn());
const markViewed = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({}),
}));
vi.mock('@/lib/matches/mark-viewed', () => ({ markViewed }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const fetchListPage = vi.hoisted(() => vi.fn());
vi.mock('@/lib/lists/fetch', () => ({
  fetchListPage: (...a: unknown[]) => fetchListPage(...a),
}));
vi.mock('@/app/(app)/actions', () => ({
  decideJobAction: vi.fn(),
  decideReviewAction: vi.fn(),
  clearJobDecisionAction: vi.fn(),
}));

afterEach(() => {
  cleanup();
  refresh.mockReset();
  markViewed.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  fetchListPage.mockReset();
});

const PROFILE_LABELS = {
  [P1]: 'Full-stack engineer',
  [P2]: 'Backend engineer',
};

const renderDetail = (
  rows = [matchRow()],
  onDecide?: (d: {
    matchId: string;
    choice: 'qualified' | 'rejected';
  }) => Promise<{ status: 'saved' } | { status: 'failed' }>,
) =>
  render(
    <MatchDetail
      scope="board"
      rows={rows}
      labels={labels}
      profileLabels={PROFILE_LABELS}
      now={new Date(NOW)}
      userId="u1"
      backHref="/"
      onDecide={onDecide}
    />,
  );

/** A row the matcher sent to review: seniority failed on an unsure value. */
const reviewRow = () =>
  matchRow({
    matchId: 'm-review',
    outcome: 'review',
    reviewRule: 'seniority',
    reviewField: 'seniority',
    unverified: false,
    checks: [
      ...checks,
      {
        rule: 'seniority',
        outcome: 'fail',
        jobValue: 'staff',
        profileValue: ['senior'],
        reason: 'job seniority staff is not in your seniorities [senior]',
        unsure: true,
        unsureField: 'seniority',
      },
    ],
    facts: {
      ...facts,
      seniority: {
        code: 'staff',
        label: 'Staff',
        source: 'description',
        quote: 'You will lead as a staff-level engineer',
      },
    },
    conflicts: [{ field: 'seniority', listingValue: 'Mid-Senior level' }],
  });

const renderWithJobDecision = (
  row: MatchRow,
  onDecideJob = vi.fn().mockResolvedValue(true),
) => {
  render(
    <MatchDetail
      scope="board"
      rows={[row]}
      labels={labels}
      profileLabels={PROFILE_LABELS}
      now={new Date(NOW)}
      userId="u1"
      backHref="/"
      onDecideJob={onDecideJob}
    />,
  );
  return onDecideJob;
};

describe('MatchDetail job decisions', () => {
  it('shows Applied and Not for me on a match', () => {
    renderWithJobDecision(matchRow());
    expect(screen.getByRole('button', { name: 'Applied' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Not for me' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Expired' })).toBeTruthy();
  });

  it('hides them on a review row', () => {
    renderWithJobDecision(reviewRow());
    expect(screen.queryByRole('button', { name: 'Applied' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Not for me' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Expired' })).toBeNull();
  });

  it('Expired decides at once', async () => {
    const onDecideJob = renderWithJobDecision(matchRow());
    fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
    await waitFor(() => expect(onDecideJob).toHaveBeenCalledWith('expired'));
    expect(screen.queryByRole('dialog')).toBeNull();
    const btn = screen.getByRole('button', { name: 'Expired' });
    await waitFor(() => expect(btn.getAttribute('aria-busy')).toBeNull());
  });

  it('while one of Applied and Expired saves, both are disabled and only the clicked one loads', async () => {
    let resolve!: (ok: boolean) => void;
    const pending = new Promise<boolean>((r) => {
      resolve = r;
    });
    renderWithJobDecision(matchRow(), vi.fn().mockReturnValue(pending));
    const applied = screen.getByRole('button', { name: 'Applied' });
    const expired = screen.getByRole('button', { name: 'Expired' });
    fireEvent.click(expired);
    await waitFor(() => expect(expired.getAttribute('aria-busy')).toBe('true'));
    expect((applied as HTMLButtonElement).disabled).toBe(true);
    expect((expired as HTMLButtonElement).disabled).toBe(true);
    expect(applied.getAttribute('aria-busy')).toBeNull();
    resolve(true);
    await waitFor(() => expect(expired.getAttribute('aria-busy')).toBeNull());
    expect((applied as HTMLButtonElement).disabled).toBe(false);
    expect((expired as HTMLButtonElement).disabled).toBe(false);
  });

  it("Applied calls onDecide('applied')", async () => {
    const onDecideJob = renderWithJobDecision(matchRow());
    fireEvent.click(screen.getByRole('button', { name: 'Applied' }));
    await waitFor(() => expect(onDecideJob).toHaveBeenCalledWith('applied'));
    const btn = screen.getByRole('button', { name: 'Applied' });
    await waitFor(() => expect(btn.getAttribute('aria-busy')).toBeNull());
  });

  it('Not for me opens the dialog', async () => {
    const onDecideJob = renderWithJobDecision(matchRow());
    fireEvent.click(screen.getByRole('button', { name: 'Not for me' }));
    const dialog = await screen.findByRole('dialog');
    expect(onDecideJob).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Not for me' }));
    await vi.waitFor(() =>
      expect(onDecideJob).toHaveBeenCalledWith('dismissed', {}),
    );
  });
});

describe('MatchDetail', () => {
  it('offers one "Report a mismatch" under the facts only with a report handler', () => {
    const { unmount } = renderDetail();
    expect(
      screen.queryByRole('button', { name: /report a mismatch/i }),
    ).toBeNull();
    unmount();
    render(
      <MatchDetail
        scope="board"
        rows={[matchRow()]}
        labels={labels}
        profileLabels={PROFILE_LABELS}
        now={new Date(NOW)}
        userId="u1"
        backHref="/"
        onReport={vi.fn()}
      />,
    );
    const links = screen.getAllByRole('button', {
      name: /report a mismatch/i,
    });
    expect(links).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Report a mismatch' })).toBe(
      links[0],
    );
  });

  it('reports a fact from the single link', async () => {
    const onReport = vi.fn().mockResolvedValue({ status: 'saved' });
    render(
      <MatchDetail
        scope="board"
        rows={[matchRow()]}
        labels={labels}
        profileLabels={PROFILE_LABELS}
        now={new Date(NOW)}
        userId="u1"
        backHref="/"
        onReport={onReport}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Report a mismatch' }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Field' }));
    const item = await screen.findByRole('option', { name: 'Salary' });
    fireEvent.pointerDown(item, { pointerType: 'mouse' });
    fireEvent.click(item);
    fireEvent.change(screen.getByLabelText(/what it should say/i), {
      target: { value: '€80k' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    await waitFor(() =>
      expect(onReport).toHaveBeenCalledWith({
        jobId: matchRow().jobId,
        field: 'salary',
        proposedValue: '€80k',
      }),
    );
  });

  it('marks the job viewed when "Open post" or "Apply" is clicked, never refreshing', async () => {
    markViewed.mockResolvedValue(undefined);
    renderDetail([
      matchRow({ jobId: 'j9', applyUrl: 'https://acme.test/apply' }),
    ]);
    fireEvent.click(screen.getByRole('link', { name: 'Open post' }));
    await vi.waitFor(() => expect(markViewed).toHaveBeenCalledTimes(1));
    expect(markViewed).toHaveBeenLastCalledWith(expect.anything(), 'u1', 'j9');
    fireEvent.click(screen.getByRole('link', { name: 'Apply' }));
    await vi.waitFor(() => expect(markViewed).toHaveBeenCalledTimes(2));
    expect(markViewed).toHaveBeenLastCalledWith(expect.anything(), 'u1', 'j9');
    await Promise.resolve();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('with a list scope, marks the job viewed in the cache instead of refreshing', async () => {
    markViewed.mockResolvedValue(undefined);
    const qc = new QueryClient();
    const key = ['list', 'posts', 'matches', '7d', 'all', 'all'];
    qc.setQueryData(key, {
      pages: [
        {
          items: [],
          jobs: [{ jobId: 'j9', viewed: false }],
          extras: {},
          failedReasons: {},
          next: null,
        },
      ],
      pageParams: [null],
    });
    render(
      <QueryClientProvider client={qc}>
        <MatchDetail
          rows={[matchRow({ jobId: 'j9' })]}
          labels={labels}
          profileLabels={PROFILE_LABELS}
          now={new Date(NOW)}
          userId="u1"
          backHref="/"
          scope="posts"
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('link', { name: 'Open post' }));
    await vi.waitFor(() =>
      expect(
        qc.getQueryData<InfiniteData<ListPage>>(key)?.pages[0].jobs[0].viewed,
      ).toBe(true),
    );
    expect(refresh).not.toHaveBeenCalled();
  });

  it('opens the post in a new tab', () => {
    renderDetail();
    const open = screen.getByRole('link', { name: 'Open post' });
    expect(open.getAttribute('href')).toBe(
      'https://www.linkedin.com/jobs/view/1',
    );
    expect(open.getAttribute('target')).toBe('_blank');
    expect(open.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('has no "Apply" for an apply URL that is not http(s); "Open post" stays', () => {
    renderDetail([matchRow({ applyUrl: 'javascript:alert(1)' })]);
    expect(screen.queryByRole('link', { name: 'Apply' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open post' })).toBeTruthy();
  });

  it('has no "Apply" without an apply URL, and one with it', () => {
    renderDetail();
    expect(screen.queryByRole('link', { name: 'Apply' })).toBeNull();
    cleanup();
    renderDetail([matchRow({ applyUrl: 'https://acme.test/apply' })]);
    const apply = screen.getByRole('link', { name: 'Apply' });
    expect(apply.getAttribute('href')).toBe('https://acme.test/apply');
    expect(apply.getAttribute('target')).toBe('_blank');
  });

  it('reads the title, company, place and posted time', () => {
    renderDetail([matchRow({ companyUrl: 'https://acme.test' })]);
    expect(
      screen.getByRole('heading', { name: 'Senior Full-stack Engineer' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Acme' }).getAttribute('href'),
    ).toBe('https://acme.test');
    expect(screen.getByText('posted ~3 hours ago on LinkedIn')).toBeTruthy();
  });

  it('shows a badge per LinkedIn actor that saw the job, harvestapi first', () => {
    renderDetail([
      matchRow({
        channels: ['LINKEDIN_JOB_BOARD_CHEAP', 'LINKEDIN_JOB_BOARD'],
      }),
    ]);
    const header = screen.getByRole('banner');
    const text = header.textContent ?? '';
    expect(within(header).getByText('LinkedIn · harvestapi')).toBeTruthy();
    expect(within(header).getByText('LinkedIn · cheap_scraper')).toBeTruthy();
    expect(text.indexOf('LinkedIn · harvestapi')).toBeLessThan(
      text.indexOf('LinkedIn · cheap_scraper'),
    );
  });

  it("reads the list row's time when given (a job timed by the place that fits)", () => {
    render(
      <MatchDetail
        scope="board"
        rows={[matchRow({ postedAt: hoursAgo(72) })]}
        labels={labels}
        profileLabels={PROFILE_LABELS}
        now={new Date(NOW)}
        userId="u1"
        backHref="/"
        listed={{ postedAt: new Date(hoursAgo(2)), postedExact: true }}
      />,
    );
    expect(screen.getByText('posted ~2 hours ago on LinkedIn')).toBeTruthy();
  });

  it('words a date-only post by its date', () => {
    renderDetail([matchRow({ postedAt: null, publishedAt: '2026-11-09' })]);
    expect(screen.getByText('posted Nov 9 on LinkedIn')).toBeTruthy();
  });

  it('lists the facts, with "Not stated" for what the job does not say', () => {
    renderDetail();
    expect(screen.getByText('Full-stack engineer')).toBeTruthy();
    expect(screen.getByText('Senior · 5+ years')).toBeTruthy();
    expect(screen.getByText('Remote')).toBeTruthy();
    expect(screen.getByText('Europe (CET)')).toBeTruthy();
    const salary = screen.getByText('Salary').nextElementSibling;
    expect(salary?.textContent).toBe('Not stated');
    const contract = screen.getByText('Contract type').nextElementSibling;
    expect(contract?.textContent).toBe('Not stated');
  });

  it('shows "From the listing" next to a listing fact only', () => {
    renderDetail([
      matchRow({
        facts: {
          ...facts,
          arrangement: { ...facts.arrangement, source: 'linkedin' },
        },
      }),
    ]);
    expect(screen.getAllByText('From the listing')).toHaveLength(1);
    const arrangement = screen.getByText('Arrangement').parentElement;
    expect(arrangement?.textContent).toContain('From the listing');
    const role = screen.getByText('Role').parentElement;
    expect(role?.textContent).not.toContain('From the listing');
  });

  it('shows "From the listing" on places only when only the places came from the listing', () => {
    renderDetail([
      matchRow({
        facts: {
          ...facts,
          openings: facts.openings.map((o) => ({
            ...o,
            placesSource: 'linkedin',
          })),
        },
      }),
    ]);
    expect(screen.getAllByText('From the listing')).toHaveLength(1);
    const places = screen.getByText('Europe (CET)').parentElement;
    expect(places?.textContent).toContain('From the listing');
    const arrangement = screen.getByText('Arrangement').parentElement;
    expect(arrangement?.textContent).not.toContain('From the listing');
  });

  it('lists a conflict under its fact', () => {
    renderDetail([
      matchRow({
        conflicts: [
          {
            field: 'arrangement',
            listingValue: 'onsite',
            descriptionValue: ['remote'],
            winner: 'description',
          },
        ],
      }),
    ]);
    const arrangement = screen.getByText('Arrangement').parentElement;
    expect(arrangement?.textContent).toContain('The listing says onsite');
    expect(screen.getAllByText('The listing says onsite')).toHaveLength(1);
  });

  it('renders a row without job facts', () => {
    renderDetail([matchRow({ facts: null, conflicts: null })]);
    expect(screen.getByText('Role').nextElementSibling?.textContent).toBe(
      'Not stated',
    );
    expect(screen.queryByText('From the listing')).toBeNull();
  });

  it('shows the stated salary', () => {
    renderDetail([matchRow({ salaryText: '€70k–90k a year' })]);
    expect(screen.getByText('Salary').nextElementSibling?.textContent).toBe(
      '€70k–90k a year',
    );
  });

  it('lists what the job is built on, what is missing and the nice to have, with labels', () => {
    renderDetail();
    expect(screen.queryByText(/Coverage/)).toBeNull();
    for (const t of ['Built on', 'Missing', 'Nice to have'])
      expect(screen.getByText(t)).toBeTruthy();
    const list = (title: string) =>
      screen.getByText(title).nextElementSibling?.textContent;
    expect(list('Built on')).toBe('TypeScript');
    expect(list('Missing')).toBe('GoKubernetes');
    expect(list('Nice to have')).toBe('Docker');
  });

  it('shows no stack lists for a stack check decided before mains', () => {
    renderDetail([
      matchRow({
        stackMissing: null,
        checks: [
          {
            rule: 'stack',
            outcome: 'pass',
            reason: 'job stack covered at 0.5: react',
            detail: { covered: ['react'], uncovered: [], score: 0.5 },
          },
        ],
      }),
    ]);
    expect(screen.queryByText('Built on')).toBeNull();
    expect(screen.queryByText('Missing')).toBeNull();
    expect(screen.queryByText(/Coverage/)).toBeNull();
  });

  it('says why it matched and what was not checked', () => {
    renderDetail();
    expect(
      screen.getByText('Why it matched · Full-stack engineer'),
    ).toBeTruthy();
    expect(
      screen.getByText('Job role Full-stack engineer matches your position'),
    ).toBeTruthy();
    expect(screen.getByText(notCheckedText())).toBeTruthy();
    expect(
      screen.getByText('Not checked yet: engagement. Check it in the post.'),
    ).toBeTruthy();
  });

  it('lists the newer rules under why it matched, with their labels', () => {
    renderDetail([
      matchRow({
        checks: [
          ...checks,
          {
            rule: 'salary',
            outcome: 'pass',
            reason:
              'job pays about 95000, at or above your minimum 90000 USD per year',
          },
          {
            rule: 'workAuthorization',
            outcome: 'pass',
            reason: 'job states no work authorization requirement',
          },
        ],
      }),
    ]);
    const why = screen
      .getByText('Why it matched · Full-stack engineer')
      .closest('section');
    if (!why) throw new Error('no section');
    expect(within(why).getByText('Work authorization')).toBeTruthy();
    expect(
      within(why).getByText(
        'Job pays about 95000, at or above your minimum 90000 USD per year',
      ),
    ).toBeTruthy();
    expect(
      within(why).getByText('Job states no work authorization requirement'),
    ).toBeTruthy();
  });

  it('shows profile tabs only when several profiles matched', () => {
    renderDetail();
    expect(screen.queryByRole('tablist')).toBeNull();
    cleanup();
    renderDetail([
      matchRow({ profileId: P1 }),
      matchRow({
        profileId: P2,
        stackMissing: 1,
        checks: [
          {
            ...checks[0],
            reason: 'job role fullstack_engineer is close to your position',
          },
        ],
      }),
    ]);
    expect(screen.getByRole('tablist')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Backend engineer' }));
    expect(screen.getByText('Why it matched · Backend engineer')).toBeTruthy();
    expect(
      screen.getByText(
        'Job role Full-stack engineer is close to your position',
      ),
    ).toBeTruthy();
  });

  it('keeps the description line breaks', () => {
    renderDetail();
    const desc = screen.getByText(/Line one/);
    expect(desc.className).toContain('whitespace-pre-line');
    expect(desc.textContent).toBe('Line one\nLine two');
  });

  it('has a back link to the list', () => {
    renderDetail([matchRow({ postedAt: hoursAgo(1) })]);
    expect(
      screen
        .getByRole('link', { name: 'Back to matches' })
        .getAttribute('href'),
    ).toBe('/');
  });
  it("MatchDetail on a review row shows the rule, the unsure fact's quote and the listing value", () => {
    renderDetail([reviewRow()], vi.fn());
    const why = screen.getByText("Why it's in review").closest('section');
    if (!why) throw new Error('no section');
    const w = within(why);
    expect(w.getByText('Would be rejected by')).toBeTruthy();
    expect(w.getAllByText('Seniority').length).toBeGreaterThan(0);
    expect(w.getByText('Unsure about')).toBeTruthy();
    expect(
      w.getByText('“You will lead as a staff-level engineer”'),
    ).toBeTruthy();
    expect(w.getByText('The listing says Mid-Senior level')).toBeTruthy();
    // A review row did not match: its checks are not "why it matched".
    expect(screen.queryByText(/Why it matched/)).toBeNull();
    expect(screen.getByText('Checks · Full-stack engineer')).toBeTruthy();
  });

  it('names the location fact and its listing places on an openings review', () => {
    const row = reviewRow();
    renderDetail(
      [
        {
          ...row,
          reviewRule: 'location',
          reviewField: 'openings',
          facts: {
            ...facts,
            openings: [{ ...facts.openings[0], quote: 'Remote in Europe' }],
          },
          conflicts: [
            {
              field: 'places',
              listingValue: [{ kind: 'country', label: 'France' }],
            },
          ],
        },
      ],
      vi.fn(),
    );
    const why = screen.getByText("Why it's in review").closest('section');
    if (!why) throw new Error('no section');
    expect(within(why).getByText('Location')).toBeTruthy();
    expect(within(why).getByText('Where and how you work')).toBeTruthy();
    expect(within(why).getByText('“Remote in Europe”')).toBeTruthy();
    expect(within(why).getByText('The listing says France')).toBeTruthy();
  });

  describe('the location check shows the remote scope quote', () => {
    const withScope = (kind: string, quote: string) =>
      matchRow({
        checks: [
          {
            rule: 'location',
            outcome: 'pass',
            reason: 'Likely United States',
            detail: { tier: 3, openings: [] },
          },
        ],
        facts: {
          ...facts,
          openings: [
            {
              ...facts.openings[0],
              scope: { kind, places: [], quote },
            },
          ],
        },
      });

    it('quotes a hinted scope under the location line', () => {
      renderDetail([withScope('hinted', 'Offers a 401(k) plan')]);
      const loc = screen.getByText('Location').closest('li') as HTMLElement;
      expect(within(loc).getByText('Likely United States')).toBeTruthy();
      expect(within(loc).getByText('“Offers a 401(k) plan”')).toBeTruthy();
    });

    it('quotes a stated scope', () => {
      renderDetail([withScope('stated', 'Remote (US only)')]);
      expect(screen.getByText('“Remote (US only)”')).toBeTruthy();
    });

    it('shows no quote for a scope open anywhere', () => {
      renderDetail([withScope('anywhere', 'work from anywhere')]);
      expect(screen.queryByText('“work from anywhere”')).toBeNull();
    });
  });

  it('shows no decision buttons on a qualified row', () => {
    renderDetail([matchRow()], vi.fn());
    expect(
      screen.queryByRole('button', { name: 'Move to matches' }),
    ).toBeNull();
    expect(screen.queryByText("Why it's in review")).toBeNull();
  });

  it('clicking Move to matches calls onDecide with qualified', async () => {
    const onDecide = vi.fn().mockResolvedValue({ status: 'saved' });
    renderDetail([reviewRow()], onDecide);
    fireEvent.click(screen.getByRole('button', { name: 'Move to matches' }));
    await vi.waitFor(() =>
      expect(onDecide).toHaveBeenCalledWith({
        matchId: 'm-review',
        choice: 'qualified',
      }),
    );
    await vi.waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Moved to matches'),
    );
  });

  it('Reject calls onDecide with rejected and shows a toast', async () => {
    const onDecide = vi.fn().mockResolvedValue({ status: 'saved' });
    renderDetail([reviewRow()], onDecide);
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(
      within(dialog).getByText(
        'Reject this job? It will leave your review list.',
      ),
    ).toBeTruthy();
    expect(onDecide).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await vi.waitFor(() =>
      expect(onDecide).toHaveBeenCalledWith({
        matchId: 'm-review',
        choice: 'rejected',
      }),
    );
    await vi.waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Rejected'),
    );
  });

  it('reports a failed decision with an error toast', async () => {
    const onDecide = vi.fn().mockResolvedValue({ status: 'failed' });
    renderDetail([reviewRow()], onDecide);
    fireEvent.click(screen.getByRole('button', { name: 'Move to matches' }));
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('marks a check that passes on an unsure value, so the unverified state has its reason', () => {
    renderDetail([
      matchRow({
        unverified: true,
        checks: [
          {
            rule: 'seniority',
            outcome: 'pass',
            reason: 'job seniority senior is in your seniorities [senior]',
            unsure: true,
            unsureField: 'seniority',
          },
        ],
      }),
    ]);
    const why = screen
      .getByText('Why it matched · Full-stack engineer')
      .closest('section');
    if (!why) throw new Error('no section');
    expect(within(why).getByText('(unsure)')).toBeTruthy();
  });
  it('shows a job the user moved from review as a match, with the review check muted', () => {
    renderDetail([{ ...reviewRow(), reviewChoice: 'qualified' }], vi.fn());
    expect(screen.queryByText("Why it's in review")).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Move to matches' }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
    const why = screen
      .getByText('Why it matched · Full-stack engineer')
      .closest('section');
    if (!why) throw new Error('no section');
    expect(within(why).getByText('You moved this from review.')).toBeTruthy();
    expect(within(why).queryByLabelText('Fail')).toBeNull();
    const mark = within(why).getByLabelText('Sent to review');
    expect(mark.getAttribute('class')).toContain('text-muted-foreground');
    expect(mark.getAttribute('class')).not.toContain('text-destructive');
  });

  it('says nothing about review on a plain match', () => {
    renderDetail([matchRow({ reviewChoice: null })]);
    expect(screen.queryByText('You moved this from review.')).toBeNull();
  });
  // R67a: the fact a review rests on can be reported where it matters, including the ones
  // the fact list does not show (tech stack, languages, work authorization).
  const renderReview = (
    row: ReturnType<typeof reviewRow>,
    onReport = vi.fn().mockResolvedValue({ status: 'saved' }),
  ) => {
    render(
      <MatchDetail
        scope="board"
        rows={[row]}
        labels={labels}
        profileLabels={PROFILE_LABELS}
        now={new Date(NOW)}
        userId="u1"
        backHref="/"
        onDecide={vi.fn()}
        onReport={onReport}
      />,
    );
    const why = screen.getByText("Why it's in review").closest('section');
    if (!why) throw new Error('no section');
    return { why: within(why), onReport };
  };

  it('a review row has the facts link and the review link', () => {
    renderReview({
      ...reviewRow(),
      reviewRule: 'rule',
      reviewField: 'seniority',
    });
    const names = screen
      .getAllByRole('button', { name: /report a mismatch/i })
      .map((b) => b.textContent);
    expect(names).toHaveLength(2);
    expect(
      screen.getByRole('button', { name: 'Report a mismatch' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Report a mismatch on Seniority' }),
    ).toBeTruthy();
  });

  it.each([
    ['techStack', 'Tech stack', 'techStack'],
    ['requiredLanguages', 'Required languages', 'requiredLanguages'],
    ['workAuthorization', 'Work authorization', 'workAuthorization'],
    ['seniority', 'Seniority', 'seniority'],
    ['yearsRequired', 'Years of experience required', 'yearsRequired'],
    ['openings', 'Where and how you work', 'places'],
  ])(
    'offers "Report a mismatch" on the %s fact a review rests on',
    async (reviewField, label, field) => {
      const { why, onReport } = renderReview({
        ...reviewRow(),
        reviewRule: 'rule',
        reviewField,
      });
      fireEvent.click(
        why.getByRole('button', { name: `Report a mismatch on ${label}` }),
      );
      fireEvent.change(screen.getByLabelText(/what it should say/i), {
        target: { value: 'Not required' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
      await waitFor(() =>
        expect(onReport).toHaveBeenCalledWith({
          jobId: reviewRow().jobId,
          field,
          proposedValue: 'Not required',
        }),
      );
    },
  );

  it('offers no review report without a report handler', () => {
    renderDetail([reviewRow()], vi.fn());
    const why = screen.getByText("Why it's in review").closest('section');
    if (!why) throw new Error('no section');
    expect(
      within(why).queryByRole('button', { name: /report a mismatch/i }),
    ).toBeNull();
  });

  // R65: match_details returns unverified = true for a review row the user moved to Matches.
  it('keeps the detail line for a job moved from review, with no Unverified badge on its row', () => {
    const accepted = {
      ...reviewRow(),
      reviewChoice: 'qualified',
      unverified: true,
    };
    render(
      <MatchRowLink
        job={groupByJob([accepted])[0]}
        href="/"
        now={new Date(NOW)}
        profileLabels={PROFILE_LABELS}
        selected={false}
        showProfiles={false}
      />,
    );
    expect(screen.queryByText('Unverified')).toBeNull();
    cleanup();
    renderDetail([accepted], vi.fn());
    expect(screen.getByText('You moved this from review.')).toBeTruthy();
  });
});

describe('MatchDetail with useListDecisions (the list cache)', () => {
  type Pages = InfiniteData<ListPage, Cursor | null>;
  type Counts = Record<ListName, { '24h': number; '7d': number }>;
  const params: ListParams = {
    scope: 'board',
    list: 'matches',
    window: '24h',
    profile: 'all',
    source: 'all',
    sort: 'recent',
  };
  // Posted 2 h ago: every job of the list counts in 24h.
  const job = (jobId: string) =>
    ({
      jobId,
      viewed: false,
      postedAt: new Date(Date.now() - 2 * 3600_000),
    }) as never;
  const page = (ids: string[], next: Cursor | null): ListPage => ({
    items: [],
    jobs: ids.map(job),
    extras: {},
    failedReasons: {},
    next,
  });
  const cursor: Cursor = { tier: 9, k1: 'a', k2: 'b', jobId: 'j2' };
  const counts: Counts = {
    matches: { '24h': 3, '7d': 4 },
    held: { '24h': 0, '7d': 0 },
    review: { '24h': 0, '7d': 1 },
    disqualified: { '24h': 0, '7d': 0 },
    junk: { '24h': 0, '7d': 0 },
  };

  /** The detail of j2 (posted 2 h ago), in a list j1, j2 | j3, j4. */
  /**
   * The detail of each row (one MatchDetail per row) over a list j1, j2 | `page2`.
   * `paged`: the list is also shown (usePagedList), so an invalidation refetches page one.
   */
  function harness(
    row: MatchRow | MatchRow[] = matchRow({ jobId: 'j2' }),
    paged = false,
    page2 = ['j3', 'j4'],
  ) {
    const rows = Array.isArray(row) ? row : [row];
    const qc = new QueryClient();
    const pages: Pages = {
      pages: [page(['j1', 'j2'], cursor), page(page2, null)],
      pageParams: [null, cursor],
    };
    qc.setQueryData(listKey(params), pages);
    qc.setQueryData(countsKey(params), counts);
    const openJob = vi.fn();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    function Harness({ row }: { row: MatchRow }) {
      // The view still shows the decided job when the answer comes.
      const { decide, decideJob } = useListDecisions(
        row.jobId,
        params,
        openJob,
        () => ({ params, job: row.jobId }),
      );
      return (
        <MatchDetail
          scope="board"
          rows={[row]}
          labels={labels}
          profileLabels={PROFILE_LABELS}
          now={new Date(NOW)}
          userId="u1"
          backHref="/"
          onDecide={decide}
          onDecideJob={decideJob(['j1', 'j2', ...page2])}
        />
      );
    }
    function List() {
      usePagedList(params);
      return null;
    }
    render(
      <QueryClientProvider client={qc}>
        {rows.map((r) => (
          <Harness key={r.jobId} row={r} />
        ))}
        {paged && (
          <Suspense fallback={null}>
            <List />
          </Suspense>
        )}
      </QueryClientProvider>,
    );
    const ids = () =>
      qc
        .getQueryData<Pages>(listKey(params))
        ?.pages.map((p) => p.jobs.map((j) => j.jobId));
    const matches = () => qc.getQueryData<Counts>(countsKey(params))?.matches;
    return { qc, pages, openJob, invalidate, ids, matches };
  }

  it('a refused decision puts the job back where it was and restores the counts', async () => {
    let answer!: (r: { status: 'failed' }) => void;
    vi.mocked(decideJobAction).mockReturnValue(
      new Promise((r) => (answer = r)),
    );
    const h = harness();
    // What the cache holds when the invalidation starts.
    let atInvalidation: unknown;
    h.invalidate.mockImplementation(() => {
      atInvalidation = { ids: h.ids(), matches: h.matches() };
      return Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
    // The job leaves the list at once, before the save answers.
    await waitFor(() => expect(h.ids()).toEqual([['j1'], ['j3', 'j4']]));
    expect(h.matches()).toEqual({ '24h': 2, '7d': 3 });
    answer({ status: 'failed' });
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't save. Try again."),
    );
    expect(h.ids()).toEqual([
      ['j1', 'j2'],
      ['j3', 'j4'],
    ]);
    expect(h.qc.getQueryData(listKey(params))).toEqual(h.pages);
    expect(h.matches()).toEqual({ '24h': 3, '7d': 4 });
    expect(h.openJob).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    // A refused save also reads the lists again, once, after the job is back.
    expect(h.invalidate).toHaveBeenCalledTimes(1);
    expect(atInvalidation).toEqual({
      ids: [
        ['j1', 'j2'],
        ['j3', 'j4'],
      ],
      matches: { '24h': 3, '7d': 4 },
    });
  });

  const indeedParams: ListParams = { ...params, scope: 'indeed' };
  const indeedIds = (qc: QueryClient) =>
    qc
      .getQueryData<Pages>(listKey(indeedParams))
      ?.pages.map((p) => p.jobs.map((j) => j.jobId));
  const seedIndeed = (qc: QueryClient) => {
    qc.setQueryData(listKey(indeedParams), {
      pages: [page(['j1', 'j2'], null)],
      pageParams: [null],
    });
    qc.setQueryData(['job', 'indeed', 'j2'], { jobId: 'j2' });
  };

  it('a decision on / drops the job from a cached Indeed list and its detail', async () => {
    vi.mocked(decideJobAction).mockResolvedValue({ status: 'saved' });
    const h = harness();
    seedIndeed(h.qc);
    fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
    await waitFor(() => expect(h.invalidate).toHaveBeenCalledTimes(1));
    expect(indeedIds(h.qc)).toEqual([['j1']]);
    expect(h.qc.getQueryData(['job', 'indeed', 'j2'])).toBeUndefined();
  });

  it('Undo restores both', async () => {
    vi.mocked(decideJobAction).mockResolvedValue({ status: 'saved' });
    vi.mocked(clearJobDecisionAction).mockResolvedValue({ status: 'saved' });
    const h = harness();
    seedIndeed(h.qc);
    fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
    await waitFor(() => expect(h.invalidate).toHaveBeenCalledTimes(1));
    const undo = vi.mocked(toast.success).mock.calls[0][1] as {
      action: { onClick: () => Promise<void> };
    };
    h.invalidate.mockResolvedValue(undefined);
    await undo.action.onClick();
    expect(h.ids()?.[0]).toEqual(['j1', 'j2']);
    expect(indeedIds(h.qc)).toEqual([['j1', 'j2']]);
  });

  it('a refused decision restores the Indeed list too', async () => {
    vi.mocked(decideJobAction).mockResolvedValue({ status: 'failed' });
    const h = harness();
    seedIndeed(h.qc);
    fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(indeedIds(h.qc)).toEqual([['j1', 'j2']]);
  });

  it('a saved decision opens the next job and invalidates once', async () => {
    vi.mocked(decideJobAction).mockResolvedValue({ status: 'saved' });
    const h = harness();
    fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
    await waitFor(() => expect(h.openJob).toHaveBeenCalledWith('j3'));
    await waitFor(() => expect(h.invalidate).toHaveBeenCalledTimes(1));
    expect(h.ids()).toEqual([['j1'], ['j3', 'j4']]);
    expect(toast.success).toHaveBeenCalledWith(
      'Moved to Applications',
      expect.objectContaining({
        action: expect.objectContaining({ label: 'Undo' }),
      }),
    );
    expect(refresh).not.toHaveBeenCalled();
  });

  it('Undo puts a job from page 2 back in its place, after the refetch of page one', async () => {
    vi.mocked(decideJobAction).mockResolvedValue({ status: 'saved' });
    vi.mocked(clearJobDecisionAction).mockResolvedValue({ status: 'saved' });
    // Page one comes back unchanged (same next cursor): the later pages stay from the cache.
    fetchListPage.mockResolvedValue(page(['j1', 'j2'], cursor));
    const h = harness(matchRow({ jobId: 'j3' }), true);
    fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
    await waitFor(() => expect(h.openJob).toHaveBeenCalledWith('j4'));
    await waitFor(() => expect(h.ids()).toEqual([['j1', 'j2'], ['j4']]));
    const undo = vi.mocked(toast.success).mock.calls[0][1] as {
      action: { onClick: () => Promise<void> };
    };
    fetchListPage.mockClear();
    await undo.action.onClick();
    expect(clearJobDecisionAction).toHaveBeenCalledWith('j3');
    await waitFor(() => expect(fetchListPage).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(h.qc.getQueryState(listKey(params))?.fetchStatus).toBe('idle'),
    );
    expect(h.ids()).toEqual([
      ['j1', 'j2'],
      ['j3', 'j4'],
    ]);
    expect(h.matches()).toEqual({ '24h': 3, '7d': 4 });
  });

  it('an Undo that fails says so and leaves the job out', async () => {
    vi.mocked(decideJobAction).mockResolvedValue({ status: 'saved' });
    vi.mocked(clearJobDecisionAction).mockResolvedValue({ status: 'failed' });
    const h = harness(matchRow({ jobId: 'j3' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
    await waitFor(() => expect(h.invalidate).toHaveBeenCalledTimes(1));
    const undo = vi.mocked(toast.success).mock.calls[0][1] as {
      action: { onClick: () => Promise<void> };
    };
    await undo.action.onClick();
    expect(toast.error).toHaveBeenCalledWith("Couldn't save. Try again.");
    expect(h.ids()).toEqual([['j1', 'j2'], ['j4']]);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
  });

  it('decide j3 then j5, Undo j3: j3 is back, j5 stays out', async () => {
    vi.mocked(decideJobAction).mockResolvedValue({ status: 'saved' });
    vi.mocked(clearJobDecisionAction).mockResolvedValue({ status: 'saved' });
    // Page one comes back unchanged: page 2 stays from the cache after each refetch.
    fetchListPage.mockResolvedValue(page(['j1', 'j2'], cursor));
    const h = harness(
      [matchRow({ jobId: 'j3' }), matchRow({ jobId: 'j5' })],
      true,
      ['j3', 'j4', 'j5'],
    );
    const [expiredJ3, expiredJ5] = screen.getAllByRole('button', {
      name: 'Expired',
    });
    fireEvent.click(expiredJ3);
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    fireEvent.click(expiredJ5);
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect(h.ids()).toEqual([['j1', 'j2'], ['j4']]);
    expect(h.matches()).toEqual({ '24h': 1, '7d': 2 });
    const undoJ3 = vi.mocked(toast.success).mock.calls[0][1] as {
      action: { onClick: () => Promise<void> };
    };
    await undoJ3.action.onClick();
    expect(clearJobDecisionAction).toHaveBeenCalledWith('j3');
    await waitFor(() =>
      expect(h.qc.getQueryState(listKey(params))?.fetchStatus).toBe('idle'),
    );
    expect(h.ids()).toEqual([
      ['j1', 'j2'],
      ['j3', 'j4'],
    ]);
    expect(h.matches()).toEqual({ '24h': 2, '7d': 3 });
  });

  /** j2 also cached in profile P2's Matches (both windows), Review and Disqualified lists. */
  function otherLists(qc: QueryClient) {
    const other = (list: ListName, window: '24h' | '7d'): ListParams => ({
      ...params,
      list,
      window,
      profile: P2,
    });
    const keys = [
      other('matches', '7d'),
      other('matches', '24h'),
      other('review', '7d'),
      other('disqualified', '7d'),
    ];
    for (const p of keys)
      qc.setQueryData<Pages>(listKey(p), {
        pages: [page(['j0'], cursor), page(['j2', 'j9'], null)],
        pageParams: [null, cursor],
      });
    const ids = (p: ListParams) =>
      qc
        .getQueryData<Pages>(listKey(p))
        ?.pages.map((pg) => pg.jobs.map((j) => j.jobId));
    return { keys, ids };
  }

  it("a decision removes the job from another profile's cached list", async () => {
    vi.mocked(decideJobAction).mockResolvedValue({ status: 'saved' });
    const h = harness();
    const o = otherLists(h.qc);
    fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
    await waitFor(() => expect(h.invalidate).toHaveBeenCalledTimes(1));
    expect(h.ids()).toEqual([['j1'], ['j3', 'j4']]);
    // Matches (both windows) and Review of the other profile lose it, from page 2 too.
    for (const p of o.keys.slice(0, 3))
      expect(o.ids(p)).toEqual([['j0'], ['j9']]);
    // Disqualified keeps decided jobs.
    expect(o.ids(o.keys[3])).toEqual([['j0'], ['j2', 'j9']]);
  });

  it('Undo restores it in both', async () => {
    vi.mocked(decideJobAction).mockResolvedValue({ status: 'saved' });
    vi.mocked(clearJobDecisionAction).mockResolvedValue({ status: 'saved' });
    const h = harness();
    const o = otherLists(h.qc);
    fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(o.ids(o.keys[0])).toEqual([['j0'], ['j9']]);
    const undo = vi.mocked(toast.success).mock.calls[0][1] as {
      action: { onClick: () => Promise<void> };
    };
    await undo.action.onClick();
    expect(clearJobDecisionAction).toHaveBeenCalledWith('j2');
    expect(h.ids()).toEqual([
      ['j1', 'j2'],
      ['j3', 'j4'],
    ]);
    expect(h.matches()).toEqual({ '24h': 3, '7d': 4 });
    for (const p of o.keys) expect(o.ids(p)).toEqual([['j0'], ['j2', 'j9']]);
  });

  it('a refused decision puts the job back in every list it left', async () => {
    vi.mocked(decideJobAction).mockResolvedValue({ status: 'failed' });
    const h = harness();
    const o = otherLists(h.qc);
    fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(h.ids()).toEqual([
      ['j1', 'j2'],
      ['j3', 'j4'],
    ]);
    for (const p of o.keys) expect(o.ids(p)).toEqual([['j0'], ['j2', 'j9']]);
  });

  it("a review choice leaves only this profile's list", async () => {
    vi.mocked(decideReviewAction).mockResolvedValue({ status: 'saved' });
    const h = harness({ ...reviewRow(), jobId: 'j2' });
    const o = otherLists(h.qc);
    fireEvent.click(screen.getByRole('button', { name: 'Move to matches' }));
    await waitFor(() => expect(h.openJob).toHaveBeenCalledWith(null));
    expect(h.ids()).toEqual([['j1'], ['j3', 'j4']]);
    for (const p of o.keys) expect(o.ids(p)).toEqual([['j0'], ['j2', 'j9']]);
  });

  it("a saved decision drops the decided job's detail instead of reading it again", async () => {
    vi.mocked(decideJobAction).mockResolvedValue({ status: 'saved' });
    const h = harness();
    h.qc.setQueryData(jobKey('board', 'j2'), { rows: [] });
    h.qc.setQueryData(jobKey('board', 'j1'), { rows: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
    await waitFor(() => expect(h.invalidate).toHaveBeenCalledTimes(1));
    expect(h.qc.getQueryState(jobKey('board', 'j2'))).toBeUndefined();
    expect(h.qc.getQueryState(jobKey('board', 'j1'))?.isInvalidated).toBe(
      false,
    );
  });

  it("a refused decision reads the job's detail again", async () => {
    vi.mocked(decideJobAction).mockResolvedValue({ status: 'failed' });
    const h = harness();
    h.qc.setQueryData(jobKey('board', 'j2'), { rows: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
    await waitFor(() => expect(h.invalidate).toHaveBeenCalledTimes(1));
    expect(h.qc.getQueryState(jobKey('board', 'j2'))?.isInvalidated).toBe(true);
  });

  it('a refused review choice puts the job back and invalidates once', async () => {
    vi.mocked(decideReviewAction).mockResolvedValue({ status: 'failed' });
    const h = harness({ ...reviewRow(), jobId: 'j2' });
    fireEvent.click(screen.getByRole('button', { name: 'Move to matches' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(h.ids()).toEqual([
      ['j1', 'j2'],
      ['j3', 'j4'],
    ]);
    expect(h.matches()).toEqual({ '24h': 3, '7d': 4 });
    expect(h.invalidate).toHaveBeenCalledTimes(1);
    expect(h.openJob).not.toHaveBeenCalled();
  });

  it('a saved review choice closes the job and invalidates once', async () => {
    vi.mocked(decideReviewAction).mockResolvedValue({ status: 'saved' });
    const h = harness(reviewRow());
    fireEvent.click(screen.getByRole('button', { name: 'Move to matches' }));
    await waitFor(() => expect(h.openJob).toHaveBeenCalledWith(null));
    await waitFor(() => expect(h.invalidate).toHaveBeenCalledTimes(1));
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('MatchDetail sendHeld', () => {
  const unit = (code: string, covered: boolean) => ({
    unit: code,
    covered,
    mainCovered: covered,
  });
  const BHG = [
    unit('csharp', false),
    unit('dotnet', false),
    unit('react', true),
    unit('typescript', true),
  ];
  const loc = (outcome: string) => ({
    rule: 'location',
    outcome,
    reason: outcome === 'pass' ? 'job place is in France' : 'unknown place',
    unsure: outcome === 'pass',
    detail: {
      tier: 1,
      openings: [{ places: [{ kind: 'country', code: 'FR' }] }],
    },
  });
  const stack = (mains = BHG) => ({
    rule: 'stack',
    outcome: 'pass',
    reason: 'job stack covered at 0.5: react',
    detail: { mains, missing: [], missingLanguages: [] },
  });
  const held = (rows: MatchRow[], sendHeld = true) =>
    render(
      <MatchDetail
        scope="posts"
        rows={rows}
        labels={labels}
        profileLabels={PROFILE_LABELS}
        now={new Date(NOW)}
        userId="u1"
        backHref="/"
        sendHeld={sendHeld}
      />,
    );
  const line = (label: string) =>
    screen.getByText(label).closest('li') as HTMLElement;
  const text = sendFitText(
    { code: 'lead_stack_uncovered', missing: ['csharp', 'dotnet'] },
    (c) => ({ csharp: 'csharp', dotnet: 'dotnet' })[c] ?? c,
  );

  it('marks the stack line and names the missing technologies', () => {
    held([matchRow({ checks: [loc('pass'), stack()] })]);
    const stackLine = line('Stack');
    expect(
      within(stackLine).getByLabelText('Held the email').getAttribute('class'),
    ).toContain('text-warning');
    expect(
      within(stackLine).getByLabelText('Held the email').querySelector('title')
        ?.textContent,
    ).toBe('Held the email');
    expect(stackLine.textContent).toContain(text);
    const location = line('Location');
    expect(within(location).getByLabelText('Pass')).toBeTruthy();
    expect(location.textContent).toContain('(unsure)');
  });

  it('moves the mark with the profile shown', () => {
    held([
      matchRow({ profileId: P1, checks: [loc('unknown'), stack()] }),
      matchRow({ profileId: P2, checks: [loc('pass'), stack()] }),
    ]);
    expect(
      within(line('Location')).getByLabelText('Held the email'),
    ).toBeTruthy();
    expect(within(line('Stack')).queryByLabelText('Held the email')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Backend engineer' }));
    expect(within(line('Stack')).getByLabelText('Held the email')).toBeTruthy();
    expect(
      within(line('Location')).queryByLabelText('Held the email'),
    ).toBeNull();
  });

  it('does not mark a check the user accepted from review', () => {
    held([
      matchRow({
        outcome: 'review',
        reviewChoice: 'qualified',
        reviewRule: 'stack',
        checks: [loc('pass'), stack()],
      }),
    ]);
    expect(screen.queryByLabelText('Held the email')).toBeNull();
  });

  it('shows normal marks on an undecided review row', () => {
    held([
      matchRow({
        outcome: 'review',
        reviewChoice: null,
        reviewRule: 'location',
        checks: [loc('review'), stack()],
      }),
    ]);
    expect(screen.queryByLabelText('Held the email')).toBeNull();
    expect(within(line('Stack')).getByLabelText('Pass')).toBeTruthy();
  });

  it('shows normal marks on a rejected row', () => {
    held([
      matchRow({
        outcome: 'rejected',
        checks: [loc('fail'), stack()],
      }),
    ]);
    expect(screen.queryByLabelText('Held the email')).toBeNull();
    expect(within(line('Location')).getByLabelText('Fail')).toBeTruthy();
  });

  it('renders as before without sendHeld', () => {
    held([matchRow({ checks: [loc('pass'), stack()] })], false);
    expect(screen.queryByLabelText('Held the email')).toBeNull();
    expect(within(line('Stack')).getByLabelText('Pass')).toBeTruthy();
  });
});
