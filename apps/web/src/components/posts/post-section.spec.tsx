import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  render as rtlRender,
  screen,
  within,
} from '@testing-library/react';
import { fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { blockAuthorAction } from '@/app/(app)/preferences/actions';
import { NO_EMAIL_ENV } from '@/lib/posts/email-reason';
import type { PostDetails } from '@/lib/posts/load';
import { NOW, hoursAgo } from '@/components/matches/test-fixtures';
import { PostDetail } from './post-detail';
import { PostSection } from './post-section';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('@/app/(app)/preferences/actions', () => ({
  blockAuthorAction: vi.fn(),
  unblockAuthorAction: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(cleanup);

/** The (app) layout's query client, fresh per test. */
let qc = new QueryClient();
beforeEach(() => {
  qc = new QueryClient();
});
const render = (ui: ReactElement) =>
  rtlRender(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    ),
  });

const person = (name: string, id: string) => ({
  key: `profile:${id}`,
  name,
  profileUrl: `https://www.linkedin.com/in/${id}`,
  headline: null,
  type: 'person',
});

const shareSource = {
  id: '7390001',
  url: 'https://www.linkedin.com/feed/update/urn:li:activity:7390001',
  author: person('Sam Sharer', 'sam'),
  text: 'Great team, have a look',
  truncated: false,
  attachedUrls: [],
  postedAt: hoursAgo(30),
  original: {
    id: '7390000',
    url: 'https://www.linkedin.com/feed/update/urn:li:activity:7390000',
    author: person('Olga Original', 'olga'),
    text: 'We are hiring a Go engineer. Write to jobs@acme.test',
    truncated: false,
    attachedUrls: [],
    postedAt: hoursAgo(50),
  },
  links: [],
};

const details = (over: Partial<PostDetails> = {}): PostDetails =>
  ({
    jobId: 'R1',
    kind: 'post_role',
    postJobId: 'P1',
    postingUrl: shareSource.url,
    postedAt: hoursAgo(50),
    verdict: {
      value: 'hiring',
      reason: 'hiring',
      confidence: 'sure',
      quote: '',
    },
    howToApply: {
      kinds: ['email', 'external_link', 'connect_dm_comment'],
      email: 'jobs@acme.test',
      emailQuote: 'Write to jobs@acme.test',
      links: ['https://acme.test/careers/go'],
      quote: '',
    },
    authorRelation: 'employer',
    sources: [shareSource],
    emailPending: true,
    rescue: null,
    linked: [
      { jobId: 'L1', kind: 'job', title: 'Go engineer', authorName: null },
      {
        jobId: 'R2',
        kind: 'post_role',
        title: 'Go engineer',
        authorName: 'Paul Poster',
      },
    ],
    ...over,
  }) as PostDetails;

const follows = (a: Node, b: Node) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('PostSection', () => {
  it("shows a share's sharer text before the original's", () => {
    render(<PostSection details={details()} now={new Date(NOW)} />);
    const sharer = screen.getByText('Great team, have a look');
    const original = screen.getByText(/We are hiring a Go engineer/);
    expect(follows(sharer, original)).toBe(true);
  });

  it('shows when it was posted and how to apply', () => {
    render(<PostSection details={details()} now={new Date(NOW)} />);
    expect(screen.getByText('Posted 2 days ago')).toBeTruthy();
    const email = screen.getByText('jobs@acme.test');
    expect(email).toBeTruthy();
    expect(screen.getByText('Email pending')).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: 'https://acme.test/careers/go' })
        .getAttribute('href'),
    ).toBe('https://acme.test/careers/go');
    expect(
      screen.getByText('DM, comment or connect with the author'),
    ).toBeTruthy();
  });

  it('shows no Email pending once the email is settled', () => {
    render(
      <PostSection
        details={details({ emailPending: false })}
        now={new Date(NOW)}
      />,
    );
    expect(screen.getByText('jobs@acme.test')).toBeTruthy();
    expect(screen.queryByText('Email pending')).toBeNull();
  });

  it('the detail links a sent covering role to Applications, and a queued one to Posts', () => {
    const covering = (status: string) => ({
      id: 'e1',
      jobId: 'C1',
      postJobId: 'CP1',
      kind: 'copy',
      status,
      at: '2026-11-10T09:00:00Z',
      title: 'Go engineer',
      address: 'jobs@acme.test',
      authorName: 'Sue',
    });
    const state = {
      list: 'matches' as const,
      tab: '24h' as const,
      profile: 'all' as const,
      job: 'R1',
      sort: 'recent' as const,
    };
    const { rerender } = render(
      <PostSection
        details={details({
          emailPending: false,
          emailReason: 'covered',
          covering: covering('sent'),
        })}
        now={new Date(NOW)}
        state={state}
      />,
    );
    expect(screen.getByText('Held')).toBeTruthy();
    const sent = screen.getByRole('link', {
      name: "Same ad as Sue's post, emailed Nov 10 →",
    });
    expect(sent.getAttribute('href')).toBe('/applications?job=C1');
    rerender(
      <PostSection
        details={details({
          emailPending: false,
          emailReason: 'covered',
          covering: covering('queued'),
        })}
        now={new Date(NOW)}
        state={state}
      />,
    );
    const queued = screen.getByRole('link', {
      name: "Same ad as Sue's post, being emailed →",
    });
    // A queued or held covering role is in Held.
    expect(queued.getAttribute('href')).toBe('/posts?list=held&job=C1');
  });

  it('the detail of a covered role on Held keeps the covering link and drops the Held badge', () => {
    render(
      <PostSection
        details={details({
          emailPending: false,
          emailReason: 'covered',
          covering: {
            id: 'e1',
            jobId: 'C1',
            postJobId: 'CP1',
            kind: 'copy',
            status: 'sent',
            at: '2026-11-10T09:00:00Z',
            title: 'Go engineer',
            address: 'jobs@acme.test',
            authorName: 'Sue',
          },
        })}
        now={new Date(NOW)}
        state={{
          list: 'held',
          tab: '24h',
          profile: 'all',
          job: 'R1',
          sort: 'recent',
        }}
      />,
    );
    expect(
      screen.getByRole('link', {
        name: "Same ad as Sue's post, emailed Nov 10 →",
      }),
    ).toBeTruthy();
    expect(screen.queryByText('Held')).toBeNull();
  });

  it('on Held, says an unsure hiring post is for you to email', () => {
    render(
      <PostSection
        details={details({ emailPending: false, emailReason: 'not_sure' })}
        now={new Date(NOW)}
        state={{
          list: 'held',
          tab: '24h',
          profile: 'all',
          job: 'R1',
          sort: 'recent',
        }}
      />,
    );
    expect(
      screen.getByText('Unsure hiring post: email it yourself'),
    ).toBeTruthy();
  });

  it.each(['matches', 'review'] as const)(
    'on %s, a not_sure role has no unsure line (it may be a not-hiring post)',
    (list) => {
      render(
        <PostSection
          details={details({ emailPending: false, emailReason: 'not_sure' })}
          now={new Date(NOW)}
          state={{
            list,
            tab: '24h',
            profile: 'all',
            job: 'R1',
            sort: 'recent',
          }}
        />,
      );
      expect(screen.queryByText(/Unsure hiring post/)).toBeNull();
    },
  );

  it('says why the email waits or was not sent', () => {
    const { rerender } = render(
      <PostSection
        details={details({ emailReason: 'paused' })}
        now={new Date(NOW)}
      />,
    );
    expect(screen.getByText('Email pending')).toBeTruthy();
    expect(screen.getByText('Waiting: Sending paused')).toBeTruthy();
    rerender(
      <PostSection
        details={details({ emailPending: false, emailReason: 'too_old' })}
        now={new Date(NOW)}
      />,
    );
    expect(screen.getByText('Too old to email')).toBeTruthy();
    expect(screen.queryByText(/Waiting/)).toBeNull();
  });

  it.each([
    ['failed', true, 'May have been sent, check Gmail'],
    ['failed', false, 'Email failed, not sent'],
    ['skipped', false, 'Not emailed'],
    ['cancelled', false, 'Not emailed'],
  ])(
    "words the role's own settled email (%s, maybe sent %s)",
    (status, maybeSent, text) => {
      render(
        <PostSection
          details={details({
            emailPending: false,
            emailReason: 'email_settled',
          })}
          now={new Date(NOW)}
          emailEnv={{
            ...NO_EMAIL_ENV,
            settled: [
              { jobId: 'OTHER', status: 'sent', maybeSent: false },
              { jobId: 'R1', status, maybeSent },
            ],
          }}
        />,
      );
      expect(screen.getByText(text)).toBeTruthy();
    },
  );

  it('says nothing more for a sent own email', () => {
    render(
      <PostSection
        details={details({ emailPending: false, emailReason: 'email_settled' })}
        now={new Date(NOW)}
        emailEnv={{
          ...NO_EMAIL_ENV,
          settled: [{ jobId: 'R1', status: 'sent', maybeSent: false }],
        }}
      />,
    );
    expect(screen.queryByText(/Not emailed|not sent|May have/)).toBeNull();
  });

  it('links the author and the sharer to their profiles', () => {
    render(<PostSection details={details()} now={new Date(NOW)} />);
    expect(
      screen.getByRole('link', { name: 'Olga Original' }).getAttribute('href'),
    ).toBe('https://www.linkedin.com/in/olga');
    expect(
      screen.getByRole('link', { name: 'Sam Sharer' }).getAttribute('href'),
    ).toBe('https://www.linkedin.com/in/sam');
  });

  it('links its copies on the job board and in other posts', () => {
    render(<PostSection details={details()} now={new Date(NOW)} />);
    expect(
      screen
        .getByRole('link', { name: /Also on the job board/ })
        .getAttribute('href'),
    ).toBe('/?job=L1');
    expect(
      screen
        .getByRole('link', { name: /Also posted by Paul Poster/ })
        .getAttribute('href'),
    ).toBe('/posts?job=R2');
  });

  it('renders the post text as text, never as HTML', () => {
    const src = { ...shareSource, original: null, text: '<b>bold</b> claim' };
    const { container } = render(
      <PostSection
        details={details({ sources: [src], linked: [] })}
        now={new Date(NOW)}
      />,
    );
    expect(screen.getByText('<b>bold</b> claim')).toBeTruthy();
    expect(container.querySelector('b')).toBeNull();
  });
});

describe('PostSection send fit words', () => {
  const unit = (code: string, covered: boolean) => ({
    unit: code,
    covered,
    mainCovered: covered,
  });
  const stack = (mains: unknown[]) => ({
    rule: 'stack',
    outcome: 'pass',
    detail: { mains, missing: [], missingLanguages: [] },
  });
  const loc = (detail: unknown) => ({
    rule: 'location',
    outcome: 'pass',
    detail,
  });
  const bhg = [
    loc({
      tier: 1,
      openings: [{ places: [{ kind: 'country', code: 'FR' }] }],
    }),
    stack([
      unit('csharp', false),
      unit('dotnet', false),
      unit('react', true),
      unit('typescript', true),
    ]),
  ];
  const label = (c: string) => ({ csharp: 'C#', dotnet: '.NET' })[c] ?? c;
  const base = () => ({
    ...details(),
    emailPending: false,
    howToApply: { kinds: ['email'], email: 'jobs@acme.test', links: [] },
  });
  it('names the skills the stack held back', () => {
    render(
      <PostSection
        details={{ ...base(), emailReason: 'lead_stack_uncovered' }}
        now={new Date(NOW)}
        emailChecks={{ checks: bhg, reviewedRule: null }}
        techLabel={label}
      />,
    );
    expect(
      screen.getByText(
        "Not emailed automatically: C# and .NET aren't in your skills",
      ),
    ).toBeTruthy();
  });
  it('says the post has no place for a settled skipped location row', () => {
    render(
      <PostSection
        details={{ ...base(), emailReason: 'email_settled' }}
        now={new Date(NOW)}
        emailEnv={{
          ...NO_EMAIL_ENV,
          settled: [
            {
              jobId: base().jobId,
              status: 'skipped',
              maybeSent: false,
              reason: 'location_unconfirmed',
            },
          ],
        }}
        emailChecks={{
          checks: [
            { rule: 'location', outcome: 'unknown', detail: [{ places: [] }] },
            bhg[1],
          ],
          reviewedRule: null,
        }}
        techLabel={label}
      />,
    );
    expect(
      screen.getByText(
        "Not emailed automatically: the post doesn't say where the job is",
      ),
    ).toBeTruthy();
  });
  it('keeps the code words when the checks give another code', () => {
    render(
      <PostSection
        details={{ ...base(), emailReason: 'location_unconfirmed' }}
        now={new Date(NOW)}
        emailChecks={{ checks: bhg, reviewedRule: null }}
        techLabel={label}
      />,
    );
    expect(
      screen.getByText(
        "Not emailed automatically: the location isn't confirmed for you",
      ),
    ).toBeTruthy();
  });
  it('still shows the covering link for a covered role', () => {
    render(
      <PostSection
        details={{
          ...base(),
          emailReason: 'covered',
          covering: {
            id: 'e1',
            jobId: 'C1',
            postJobId: 'CP1',
            kind: 'copy',
            status: 'sent',
            at: '2026-11-10T09:00:00Z',
            title: 'Go engineer',
            address: 'jobs@acme.test',
            authorName: 'Sue',
          },
        }}
        now={new Date(NOW)}
        emailChecks={{ checks: bhg, reviewedRule: null }}
        techLabel={label}
      />,
    );
    expect(screen.getByText(/Same ad as Sue's post/)).toBeTruthy();
    expect(screen.queryByText(/isn't in your skills/)).toBeNull();
  });
  it('keeps the code words without emailChecks', () => {
    render(
      <PostSection
        details={{ ...base(), emailReason: 'lead_stack_uncovered' }}
        now={new Date(NOW)}
      />,
    );
    expect(
      screen.getByText(
        "Not emailed automatically: its main technology isn't in your skills",
      ),
    ).toBeTruthy();
  });
});

describe('Block author', () => {
  it('shows a Block button for the author and one for the sharer', () => {
    render(<PostSection details={details()} now={new Date(NOW)} />);
    expect(
      screen.getByRole('button', { name: 'Block Olga Original' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Block Sam Sharer' }),
    ).toBeTruthy();
  });

  it('confirms, then blocks the sharer by key and toasts', async () => {
    vi.mocked(blockAuthorAction).mockResolvedValue({ status: 'saved' });
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    render(<PostSection details={details()} now={new Date(NOW)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Block Sam Sharer' }));
    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.getByText('Block Sam Sharer?')).toBeTruthy();
    expect(
      dialog.getByText(
        'Their posts are marked Not for me and move to Disqualified within a few minutes. They are never emailed.',
      ),
    ).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Block' }));
    await waitFor(() =>
      expect(blockAuthorAction).toHaveBeenCalledWith({
        authorKey: 'profile:sam',
        name: 'Sam Sharer',
        profileUrl: 'https://www.linkedin.com/in/sam',
      }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Blocked Sam Sharer'),
    );
    // The block also dismisses matches: the Applications lists and counts read again.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['apps'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['appCounts'] });
  });

  it('links only http(s) URLs: a javascript: link or profile is plain text', () => {
    const src = {
      ...shareSource,
      original: null,
      author: {
        ...person('Eve Evil', 'eve'),
        profileUrl: 'javascript:alert(1)',
      },
    };
    render(
      <PostSection
        details={details({
          sources: [src],
          linked: [],
          howToApply: {
            kinds: ['external_link'],
            email: null,
            links: ['javascript:alert(2)', 'https://acme.test/careers/go'],
          },
        })}
        now={new Date(NOW)}
      />,
    );
    expect(screen.queryByRole('link', { name: 'Eve Evil' })).toBeNull();
    expect(screen.getByText('Eve Evil')).toBeTruthy();
    expect(
      screen.queryByRole('link', { name: 'javascript:alert(2)' }),
    ).toBeNull();
    expect(screen.getByText('javascript:alert(2)')).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: 'https://acme.test/careers/go' })
        .getAttribute('href'),
    ).toBe('https://acme.test/careers/go');
  });

  it('blocks a nameless author with no name, not the placeholder', async () => {
    vi.mocked(blockAuthorAction).mockResolvedValue({ status: 'saved' });
    const src = {
      ...shareSource,
      original: null,
      author: { ...person('x', 'nameless'), name: null },
    };
    render(
      <PostSection
        details={details({ sources: [src], linked: [] })}
        now={new Date(NOW)}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Block LinkedIn member' }),
    );
    const dialog = within(screen.getByRole('alertdialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Block' }));
    await waitFor(() => expect(blockAuthorAction).toHaveBeenCalled());
    const [input] = vi.mocked(blockAuthorAction).mock.calls.at(-1) ?? [];
    expect(input).toMatchObject({ authorKey: 'profile:nameless' });
    expect((input as { name?: unknown }).name ?? null).toBeNull();
  });

  it('offers no Block for an author without a key', () => {
    const src = {
      ...shareSource,
      original: null,
      author: { ...person('Keyless', 'k'), key: null },
    };
    render(
      <PostSection
        details={details({ sources: [src], linked: [] })}
        now={new Date(NOW)}
      />,
    );
    expect(screen.queryByRole('button', { name: /^Block/ })).toBeNull();
  });
});

describe('PostDetail', () => {
  const junk = details({
    jobId: 'J1',
    kind: 'post',
    postJobId: 'J1',
    verdict: {
      value: 'junk',
      reason: 'course_or_event',
      confidence: 'sure',
      quote: '',
    },
    howToApply: null,
    authorRelation: null,
    emailPending: false,
    linked: [],
  } as unknown as Partial<PostDetails>);

  it('shows a junk post with its verdict and the post, without facts or checks', () => {
    render(
      <PostDetail
        scope="posts"
        details={junk}
        now={new Date(NOW)}
        userId="u1"
        backHref="/posts?list=junk"
      />,
    );
    const article = within(screen.getByRole('article'));
    expect(article.getByText('Junk · course_or_event')).toBeTruthy();
    expect(article.queryByText('Not sure')).toBeNull();
    expect(article.getByText('Great team, have a look')).toBeTruthy();
    expect(
      article.getByRole('link', { name: 'Open post' }).getAttribute('href'),
    ).toBe(shareSource.url);
    expect(screen.queryByText(/Why it matched/)).toBeNull();
    expect(screen.queryByText('Seniority')).toBeNull();
  });

  it('shows a not-hiring verdict', () => {
    render(
      <PostDetail
        scope="posts"
        details={details({
          kind: 'post',
          verdict: {
            value: 'not_hiring',
            reason: 'job_seeker',
            confidence: 'sure',
            quote: '',
          },
        })}
        now={new Date(NOW)}
        userId="u1"
        backHref="/posts?list=junk"
      />,
    );
    expect(screen.getByText('Not hiring · job_seeker')).toBeTruthy();
  });

  it('shows a known reason code as words, and an unsure verdict as Not sure', () => {
    render(
      <PostDetail
        scope="posts"
        details={details({
          kind: 'post',
          verdict: {
            value: 'junk',
            reason: 'many_roles_across_companies',
            confidence: 'unsure',
            quote: '',
          },
        })}
        now={new Date(NOW)}
        userId="u1"
        backHref="/posts?list=junk"
      />,
    );
    expect(screen.getByText('Junk · Many roles across companies')).toBeTruthy();
    expect(screen.getByText('Not sure')).toBeTruthy();
  });

  it('shows a rescued Junk post with the verdict it was rescued from', () => {
    render(
      <PostDetail
        scope="posts"
        details={details({
          kind: 'post',
          verdict: { value: 'hiring', reason: 'hiring', confidence: 'sure' },
          rescue: {
            origin: 'junk',
            createdAt: hoursAgo(1),
            note: null,
            verdict: { value: 'junk', reason: 'funnel', confidence: 'sure' },
          },
        })}
        now={new Date(NOW)}
        userId="u1"
        backHref="/posts"
      />,
    );
    expect(screen.getByText('Junk · Sells to job seekers')).toBeTruthy();
  });
});
