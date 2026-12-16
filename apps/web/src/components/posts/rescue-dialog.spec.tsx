import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import {
  cancelHandSendAction,
  handSendAction,
  loadHandOptionsAction,
  rescuePostAction,
  undoRescueAction,
} from '@/app/(app)/actions';
import type { HandOffer } from '@/lib/posts/hand-send';
import type { ListPage } from '@/lib/lists/fetch';
import { countsKey, listKey, type ListParams } from '@/lib/lists/keys';
import { makeQueryClient } from '@/lib/lists/query-client';
import { usePagedList } from '@/lib/lists/use-paged-list';
import type { PostListItem } from '@/lib/posts/load';
import { RescueControls } from './rescue-dialog';

const push = vi.fn();
/** The page's close: it puts the list back in the URL. */
const close = () => push('/posts');
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));
vi.mock('@/app/(app)/actions', () => ({
  rescuePostAction: vi.fn(),
  undoRescueAction: vi.fn(),
  loadHandOptionsAction: vi.fn(),
  handSendAction: vi.fn(),
  cancelHandSendAction: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const fetchListPage = vi.hoisted(() => vi.fn());
vi.mock('@/lib/lists/fetch', () => ({
  fetchListPage: (...a: unknown[]) => fetchListPage(...a),
}));
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({}),
}));

afterEach(cleanup);

const JOB = '22222222-2222-4222-8222-222222222222';
const P1 = '33333333-3333-4333-8333-333333333333';
const P2 = '44444444-4444-4444-8444-444444444444';

const template = (subject: string, body: string) => ({ subject, body });

const options = (over: Partial<HandOffer> = {}): HandOffer => ({
  addresses: ['jobs@acme.com'],
  title: 'Backend Engineer',
  company: null,
  profiles: [
    {
      id: P1,
      label: 'Backend',
      hasResume: true,
      resumeFilename: 'ada-backend.pdf',
      template: template('Application to {role}', 'Hi, {name} ({linkedin})'),
    },
  ],
  values: { name: 'Ada Lovelace', linkedin: 'https://linkedin.com/in/ada' },
  sendingOn: true,
  paused: false,
  pausedReason: null,
  missing: [],
  from: 'ada@gmail.com',
  ...over,
});

let qc: QueryClient;

beforeEach(() => {
  vi.clearAllMocks();
  qc = new QueryClient();
  vi.mocked(rescuePostAction).mockResolvedValue({ status: 'saved' });
  vi.mocked(loadHandOptionsAction).mockResolvedValue(null);
  vi.mocked(handSendAction).mockResolvedValue({
    ok: true,
    id: 'send-1',
    dueAt: '2026-11-30T10:00:30Z',
  });
  vi.mocked(cancelHandSendAction).mockResolvedValue('cancelled');
});

async function openDialog(hand: HandOffer | null) {
  vi.mocked(loadHandOptionsAction).mockResolvedValue(hand);
  render(
    <QueryClientProvider client={qc}>
      <RescueControls jobId={JOB} mode="rescue" onClose={close} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Rescue' }));
  await screen.findByRole('dialog');
  await waitFor(() => expect(loadHandOptionsAction).toHaveBeenCalledWith(JOB));
}

const checked = (el: HTMLElement) => el.getAttribute('aria-checked') === 'true';
const alsoEmail = () => screen.queryByRole('checkbox', { name: /Also email/ });
const confirmButton = () =>
  within(screen.getByRole('dialog')).getByRole('button', {
    name: /^Rescue( and email( anyway)?)?$/,
  });
const confirm = () => fireEvent.click(confirmButton());

describe('the Also email option', () => {
  it('is hidden when the user has no address or Gmail (no options)', async () => {
    await openDialog(null);
    expect(alsoEmail()).toBeNull();
  });

  it('is hidden when the post has no address', async () => {
    await openDialog(options({ addresses: [] }));
    expect(alsoEmail()).toBeNull();
  });

  it('is offered, unchecked, with one address named', async () => {
    await openDialog(options());
    const box = await screen.findByRole('checkbox', {
      name: /Also email jobs@acme\.com/,
    });
    expect(checked(box)).toBe(false);
    expect(screen.queryByLabelText('Role title')).toBeNull();
  });

  it('with two addresses the user must pick one', async () => {
    await openDialog(options({ addresses: ['a@acme.com', 'b@acme.com'] }));
    fireEvent.click(
      await screen.findByRole('checkbox', { name: /Also email/ }),
    );
    const a = screen.getByRole('radio', { name: 'a@acme.com' });
    expect(checked(a)).toBe(false);
    expect(checked(screen.getByRole('radio', { name: 'b@acme.com' }))).toBe(
      false,
    );
    confirm();
    expect(await screen.findByText('Pick the address to email')).toBeTruthy();
    expect(rescuePostAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: 'b@acme.com' }));
    confirm();
    await waitFor(() =>
      expect(handSendAction).toHaveBeenCalledWith(
        expect.objectContaining({ address: 'b@acme.com' }),
      ),
    );
  });

  it('prefills Extract’s title and keeps it read-only', async () => {
    await openDialog(options());
    fireEvent.click(
      await screen.findByRole('checkbox', { name: /Also email/ }),
    );
    const title = screen.getByLabelText('Role title') as HTMLInputElement;
    expect(title.value).toBe('Backend Engineer');
    expect(title.readOnly).toBe(true);
  });

  it('lets the user type the title when Extract has none, and asks for it', async () => {
    await openDialog(options({ title: null }));
    fireEvent.click(
      await screen.findByRole('checkbox', { name: /Also email/ }),
    );
    const title = screen.getByLabelText('Role title') as HTMLInputElement;
    expect(title.readOnly).toBe(false);
    confirm();
    expect(
      await screen.findByText('Add a role title (up to 200 characters)'),
    ).toBeTruthy();
    expect(rescuePostAction).not.toHaveBeenCalled();
    fireEvent.change(title, { target: { value: 'Platform Engineer' } });
    confirm();
    await waitFor(() =>
      expect(handSendAction).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Platform Engineer' }),
      ),
    );
  });

  it('shows the profile picker only with several profiles', async () => {
    await openDialog(options());
    fireEvent.click(
      await screen.findByRole('checkbox', { name: /Also email/ }),
    );
    expect(screen.queryByRole('radio', { name: /Backend/ })).toBeNull();
    cleanup();
    await openDialog(
      options({
        profiles: [
          ...options().profiles,
          {
            id: P2,
            label: 'Platform',
            hasResume: true,
            resumeFilename: 'ada-platform.pdf',
            template: template('Own subject {role}', 'Own body'),
          },
        ],
      }),
    );
    fireEvent.click(
      await screen.findByRole('checkbox', { name: /Also email/ }),
    );
    expect(checked(screen.getByRole('radio', { name: 'Backend' }))).toBe(true);
    expect(checked(screen.getByRole('radio', { name: 'Platform' }))).toBe(
      false,
    );
  });

  it('previews the chosen profile’s template, filled in', async () => {
    await openDialog(
      options({
        profiles: [
          ...options().profiles,
          {
            id: P2,
            label: 'Platform',
            hasResume: true,
            resumeFilename: 'ada-platform.pdf',
            template: template('Own subject for {role}', 'Own body, {name}'),
          },
        ],
      }),
    );
    fireEvent.click(
      await screen.findByRole('checkbox', { name: /Also email/ }),
    );
    expect(screen.getByText('Application to Backend Engineer')).toBeTruthy();
    expect(
      screen.getByText('Hi, Ada Lovelace (https://linkedin.com/in/ada)'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Platform' }));
    expect(screen.getByText('Own subject for Backend Engineer')).toBeTruthy();
    expect(screen.getByText('Own body, Ada Lovelace')).toBeTruthy();
    expect(screen.getByText('Attached: ada-platform.pdf')).toBeTruthy();
  });

  it('the preview fills {company} from the role job, and drops its optional part without one', async () => {
    const profiles = [
      {
        ...options().profiles[0],
        template: template('{role}[[ at {company}]]', 'Hello'),
      },
    ];
    await openDialog(options({ profiles, company: 'Acme' }));
    fireEvent.click(
      await screen.findByRole('checkbox', { name: /Also email/ }),
    );
    expect(screen.getByText('Backend Engineer at Acme')).toBeTruthy();
    cleanup();
    await openDialog(options({ profiles, company: null }));
    fireEvent.click(
      await screen.findByRole('checkbox', { name: /Also email/ }),
    );
    expect(screen.getByText('Backend Engineer')).toBeTruthy();
  });

  it('the preview shows From (the Gmail), To (the chosen address) and the attachment', async () => {
    await openDialog(options());
    fireEvent.click(
      await screen.findByRole('checkbox', { name: /Also email/ }),
    );
    expect(screen.getByText('From: ada@gmail.com')).toBeTruthy();
    expect(screen.getByText('To: jobs@acme.com')).toBeTruthy();
    expect(screen.getByText('Attached: ada-backend.pdf')).toBeTruthy();
  });

  it('the label names the role, and Confirm reads Rescue and email while ticked', async () => {
    await openDialog(options());
    const box = await screen.findByRole('checkbox', {
      name: 'Also email jobs@acme.com about Backend Engineer from my Gmail',
    });
    expect(confirmButton().textContent).toBe('Rescue');
    fireEvent.click(box);
    expect(confirmButton().textContent).toBe('Rescue and email');
    fireEvent.click(box);
    expect(confirmButton().textContent).toBe('Rescue');
  });

  it.each([
    [{ sendingOn: false }, 'Sending is off for everyone'],
    [{ paused: true, pausedReason: 'user' as const }, 'Sending paused'],
    [{ paused: true, pausedReason: 'burst' as const }, 'Sending paused'],
  ])(
    'with %j the option is off with its reason, and Confirm only rescues',
    async (over, text) => {
      await openDialog(options(over));
      const box = await screen.findByRole('checkbox', { name: /Also email/ });
      expect(
        box.hasAttribute('disabled') ||
          box.getAttribute('data-disabled') !== null,
      ).toBe(true);
      expect(screen.getByText(text)).toBeTruthy();
      fireEvent.click(box);
      expect(confirmButton().textContent).toBe('Rescue');
      confirm();
      await waitFor(() => expect(push).toHaveBeenCalledWith('/posts'));
      expect(rescuePostAction).toHaveBeenCalledTimes(1);
      expect(handSendAction).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      { name: null, linkedin: 'https://linkedin.com/in/ada' },
      [],
      'Add your name',
    ],
    [{ name: 'Ada', linkedin: null }, [], 'Add your LinkedIn link'],
    [
      { name: 'Ada', linkedin: 'https://linkedin.com/in/ada' },
      ['linkedin' as const],
      'Add your LinkedIn link',
    ],
  ])(
    'a value the template uses and the user lacks blocks Confirm before rescuing (%j)',
    async (values, missing, text) => {
      await openDialog(options({ values, missing }));
      fireEvent.click(
        await screen.findByRole('checkbox', { name: /Also email/ }),
      );
      confirm();
      expect(await screen.findByText(text)).toBeTruthy();
      expect(rescuePostAction).not.toHaveBeenCalled();
    },
  );

  it('a missing value the template does not use blocks nothing', async () => {
    await openDialog(
      options({
        profiles: [
          { ...options().profiles[0], template: template('{role}', 'Hello') },
        ],
        values: { name: null, linkedin: null },
      }),
    );
    fireEvent.click(
      await screen.findByRole('checkbox', { name: /Also email/ }),
    );
    confirm();
    await waitFor(() => expect(handSendAction).toHaveBeenCalled());
  });

  it('closing drops the loaded options: a reopen waits for fresh ones', async () => {
    await openDialog(options());
    await screen.findByRole('checkbox', { name: /Also email/ });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    vi.mocked(loadHandOptionsAction).mockReturnValue(
      new Promise(() => undefined),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Rescue' }));
    await screen.findByRole('dialog');
    expect(alsoEmail()).toBeNull();
  });

  it('a reopen starts with the email unticked', async () => {
    await openDialog(options());
    fireEvent.click(
      await screen.findByRole('checkbox', { name: /Also email/ }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Rescue' }));
    const box = await screen.findByRole('checkbox', { name: /Also email/ });
    expect(checked(box)).toBe(false);
    expect(confirmButton().textContent).toBe('Rescue');
  });

  it('refuses a chosen profile with no resume before rescuing', async () => {
    await openDialog(
      options({
        profiles: [{ ...options().profiles[0], hasResume: false }],
      }),
    );
    fireEvent.click(
      await screen.findByRole('checkbox', { name: /Also email/ }),
    );
    confirm();
    expect(await screen.findByText('Backend has no resume')).toBeTruthy();
    expect(rescuePostAction).not.toHaveBeenCalled();
  });
});

/** Presses Undo on the "Emailing ..." toast. */
const undoClick = async () => {
  const call = vi
    .mocked(toast.success)
    .mock.calls.find(([m]) => String(m).startsWith('Emailing'))!;
  const action = (
    call[1] as unknown as { action: { onClick(): Promise<void> } }
  ).action;
  await action.onClick();
};

describe('Confirm', () => {
  const choose = async () => {
    await openDialog(options());
    fireEvent.click(
      await screen.findByRole('checkbox', { name: /Also email/ }),
    );
  };

  it('without the option only rescues', async () => {
    await openDialog(options());
    confirm();
    await waitFor(() => expect(push).toHaveBeenCalledWith('/posts'));
    expect(handSendAction).not.toHaveBeenCalled();
  });

  it('a saved rescue invalidates the posts lists instead of refreshing', async () => {
    const keys = [
      ['list', 'posts', 'junk', '7d', 'all', 'all'],
      ['list', 'posts', 'matches', '24h', 'all', 'all'],
      ['counts', 'posts', 'all', 'all'],
      ['job', 'posts', JOB],
    ];
    for (const k of keys)
      qc.setQueryData(k, k[0] === 'list' ? { pages: [], pageParams: [] } : 1);
    await openDialog(options());
    confirm();
    await waitFor(() => expect(push).toHaveBeenCalledWith('/posts'));
    await waitFor(() =>
      expect(keys.every((k) => qc.getQueryState(k)?.isInvalidated)).toBe(true),
    );
    expect(refresh).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Moved to Matches');
  });

  it('rescues first, then queues the email, and the toast offers Undo', async () => {
    await choose();
    confirm();
    await waitFor(() =>
      expect(handSendAction).toHaveBeenCalledWith({
        jobId: JOB,
        address: 'jobs@acme.com',
        title: 'Backend Engineer',
        profileId: P1,
        confirm: [],
      }),
    );
    expect(rescuePostAction).toHaveBeenCalledBefore(vi.mocked(handSendAction));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Emailing jobs@acme.com in 30s',
        expect.objectContaining({
          action: expect.objectContaining({ label: 'Undo' }),
        }),
      ),
    );
    expect(push).toHaveBeenCalledWith('/posts');
    // The emailed role lands in Held, being emailed, not in Matches.
    expect(toast.success).toHaveBeenCalledWith('In Held, being emailed');
    expect(toast.success).not.toHaveBeenCalledWith('Moved to Matches');
  });

  it('a hand send reads the email env again, and so does its Undo', async () => {
    qc.setQueryData(['emailEnv'], 1);
    await choose();
    confirm();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect(qc.getQueryState(['emailEnv'])?.isInvalidated).toBe(true);
    qc.setQueryData(['emailEnv'], 2);
    expect(qc.getQueryState(['emailEnv'])?.isInvalidated).toBe(false);
    await undoClick();
    expect(cancelHandSendAction).toHaveBeenCalledWith('send-1');
    expect(qc.getQueryState(['emailEnv'])?.isInvalidated).toBe(true);
  });

  it('Undo of the email reads the posts lists again, so the role can come back', async () => {
    const keys = [
      ['list', 'posts', 'matches', '24h', 'all', 'all'],
      ['counts', 'posts', 'all', 'all'],
    ];
    await choose();
    confirm();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    for (const k of keys)
      qc.setQueryData(k, k[0] === 'list' ? { pages: [], pageParams: [] } : 1);
    await undoClick();
    expect(keys.every((k) => qc.getQueryState(k)?.isInvalidated)).toBe(true);
  });

  it('a refused hand send leaves the email env as it is', async () => {
    vi.mocked(handSendAction).mockResolvedValue({
      ok: false,
      reason: 'failed',
    });
    qc.setQueryData(['emailEnv'], 1);
    await choose();
    confirm();
    await screen.findByText(/Rescued, but not emailed/);
    expect(qc.getQueryState(['emailEnv'])?.isInvalidated).toBe(false);
  });

  it('Undo cancels the email and says so', async () => {
    await choose();
    confirm();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    await undoClick();
    expect(cancelHandSendAction).toHaveBeenCalledWith('send-1');
    expect(toast.success).toHaveBeenLastCalledWith('Email cancelled');
  });

  it('Undo that fails asks to try again', async () => {
    vi.mocked(cancelHandSendAction).mockResolvedValue('failed');
    await choose();
    confirm();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    await undoClick();
    expect(toast.error).toHaveBeenCalledWith("Couldn't cancel, try again");
  });

  it('Undo too late says the email is sending', async () => {
    vi.mocked(cancelHandSendAction).mockResolvedValue('too_late');
    await choose();
    confirm();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    await undoClick();
    expect(toast.error).toHaveBeenCalledWith(
      'Too late to cancel, the email is sending',
    );
  });

  it('a refusal shows its text in the dialog and queues nothing; the rescue stays', async () => {
    vi.mocked(handSendAction).mockResolvedValue({
      ok: false,
      reason: 'address_today',
    });
    await choose();
    confirm();
    expect(
      await screen.findByText(/Address already emailed today/),
    ).toBeTruthy();
    expect(rescuePostAction).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(
      vi
        .mocked(toast.success)
        .mock.calls.some(([m]) => String(m).startsWith('Emailing')),
    ).toBe(false);
  });

  it('an unknown refusal never shows the raw code', async () => {
    vi.mocked(handSendAction).mockResolvedValue({
      ok: false,
      reason: 'zzz_code',
    });
    await choose();
    confirm();
    expect(await screen.findByText(/Couldn't email this post/)).toBeTruthy();
    expect(screen.queryByText(/zzz_code/)).toBeNull();
  });

  it('closing after a refusal leaves for the list, as a rescue does', async () => {
    vi.mocked(handSendAction).mockResolvedValue({
      ok: false,
      reason: 'paused',
    });
    await choose();
    confirm();
    await screen.findByText(/Sending paused/);
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/posts'));
  });

  it('a warning after the rescue: the second submit sends confirmed and does not rescue again', async () => {
    vi.mocked(handSendAction).mockResolvedValueOnce({
      ok: false,
      reason: 'same_role',
      warnings: [
        { code: 'same_role', at: '2026-11-08T10:00:00Z' },
        { code: 'address_week' },
      ],
    });
    await choose();
    confirm();
    expect(
      await screen.findByText(
        'You emailed this address about the same role on Nov 8.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText('You emailed this address 5 times this week.'),
    ).toBeTruthy();
    expect(screen.queryByText(/Rescued, but not emailed/)).toBeNull();
    expect(confirmButton().textContent).toBe('Rescue and email anyway');
    expect(push).not.toHaveBeenCalled();
    confirm();
    await waitFor(() => expect(handSendAction).toHaveBeenCalledTimes(2));
    expect(vi.mocked(handSendAction).mock.calls[0][0]).toMatchObject({
      confirm: [],
    });
    expect(vi.mocked(handSendAction).mock.calls[1][0]).toMatchObject({
      confirm: ['same_role', 'address_week'],
    });
    expect(rescuePostAction).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(push).toHaveBeenCalledWith('/posts'));
    expect(toast.success).toHaveBeenCalledWith(
      'Emailing jobs@acme.com in 30s',
      expect.anything(),
    );
  });

  it('closing after a warning leaves for the list, as a refused email does today', async () => {
    vi.mocked(handSendAction).mockResolvedValueOnce({
      ok: false,
      reason: 'address_today',
      warnings: [{ code: 'address_today' }],
    });
    await choose();
    confirm();
    await screen.findByText('You already emailed this address today.');
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/posts'));
    expect(handSendAction).toHaveBeenCalledTimes(1);
  });

  it('unticking the email after a warning only leaves once', async () => {
    vi.mocked(handSendAction).mockResolvedValueOnce({
      ok: false,
      reason: 'address_today',
      warnings: [{ code: 'address_today' }],
    });
    await choose();
    confirm();
    await screen.findByText('You already emailed this address today.');
    fireEvent.click(screen.getByRole('checkbox', { name: /Also email/ }));
    confirm();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(push).toHaveBeenCalledTimes(1);
    expect(
      vi
        .mocked(toast.success)
        .mock.calls.filter(([m]) => m === 'Moved to Matches'),
    ).toHaveLength(1);
    expect(rescuePostAction).toHaveBeenCalledTimes(1);
    expect(handSendAction).toHaveBeenCalledTimes(1);
  });

  it('a warning answer with no warnings left is a refusal: its words, and no anyway', async () => {
    vi.mocked(handSendAction).mockResolvedValueOnce({
      ok: false,
      reason: 'covered',
      warnings: [],
    });
    await choose();
    confirm();
    expect(
      await screen.findByText(
        'Rescued, but not emailed: Another email about this ad was sent or is on its way',
      ),
    ).toBeTruthy();
    expect(document.querySelector('[data-slot="alert"]')).toBeNull();
    expect(confirmButton().textContent).toBe('Rescue and email');
  });

  it('does not send when the rescue fails', async () => {
    vi.mocked(rescuePostAction).mockResolvedValue({ status: 'failed' });
    await choose();
    confirm();
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(handSendAction).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });
});

describe('a move between lists, on any loaded page', () => {
  const at = new Date(Date.now() - 3600_000);
  const item = (jobId: string) =>
    ({ jobId, postedAt: at, firstSeenAt: at }) as PostListItem;
  const cursor = (jobId: string) => ({ tier: 9, k1: 'a', k2: 'b', jobId });
  const page = (ids: string[], next: string | null): ListPage => ({
    items: ids.map(item),
    jobs: [],
    extras: {},
    failedReasons: {},
    next: next ? cursor(next) : null,
  });
  const params = (list: ListParams['list']): ListParams => ({
    scope: 'posts',
    list,
    window: '7d',
    profile: P1,
    source: 'all',
    sort: 'recent',
  });

  /** The list as the page shows it, read through the real paged hook. */
  function Listed({ p }: { p: ListParams }) {
    const { items } = usePagedList(p);
    return (
      <ul aria-label="listed">
        {items.map((i) => (
          <li key={i.jobId}>{i.jobId}</li>
        ))}
      </ul>
    );
  }

  /** Loads `pages` of the list with JOB on the last one, and renders it with the controls. */
  function setup(p: ListParams, pages: ListPage[], mode: 'rescue' | 'undo') {
    const client = makeQueryClient();
    client.setDefaultOptions({
      queries: { ...client.getDefaultOptions().queries, retry: false },
    });
    qc = client;
    client.setQueryData(listKey(p), {
      pages,
      pageParams: [null, ...pages.slice(0, -1).map((pg) => pg.next)],
    });
    client.setQueryData(countsKey(p), {
      matches: { '24h': 4, '7d': 4 },
      review: { '24h': 0, '7d': 0 },
      disqualified: { '24h': 6, '7d': 6 },
      junk: { '24h': 6, '7d': 6 },
    });
    // The invalidation reads page one again; nothing came in, so its cursor is the same.
    fetchListPage.mockReset();
    fetchListPage.mockResolvedValue(pages[0]);
    render(
      <QueryClientProvider client={client}>
        <Suspense fallback={null}>
          <Listed p={p} />
        </Suspense>
        <RescueControls jobId={JOB} mode={mode} onClose={close} />
      </QueryClientProvider>,
    );
    expect(screen.getByText(JOB)).toBeTruthy();
    return client;
  }

  const listed = () =>
    within(screen.getByRole('list', { name: 'listed' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent);

  it.each(['disqualified', 'junk'] as const)(
    'a rescue takes a job on page 3 of %s out, and a page-one refetch keeps it out',
    async (list) => {
      const p = params(list);
      const client = setup(
        p,
        [page(['A', 'B'], 'B'), page(['C', 'D'], 'D'), page(['E', JOB], null)],
        'rescue',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Rescue' }));
      await screen.findByRole('dialog');
      confirm();
      await waitFor(() => expect(screen.queryByText(JOB)).toBeNull());
      // The invalidation's refetch of page one keeps the edited later pages.
      await waitFor(() => expect(fetchListPage).toHaveBeenCalledTimes(1));
      expect(fetchListPage.mock.calls[0][2]).toBeNull();
      await waitFor(() => expect(listed()).toEqual(['A', 'B', 'C', 'D', 'E']));
      expect(
        client.getQueryData<Record<string, { '7d': number }>>(countsKey(p))?.[
          list
        ]['7d'],
      ).toBe(5);
    },
  );

  it('an undo takes a job on page 2 of Matches out, and a page-one refetch keeps it out', async () => {
    vi.mocked(undoRescueAction).mockResolvedValue({ status: 'saved' });
    const p = params('matches');
    setup(p, [page(['A', 'B'], 'B'), page(['C', JOB], null)], 'undo');
    fireEvent.click(screen.getByRole('button', { name: 'Undo rescue' }));
    await waitFor(() => expect(undoRescueAction).toHaveBeenCalledWith(JOB));
    await waitFor(() => expect(screen.queryByText(JOB)).toBeNull());
    await waitFor(() => expect(fetchListPage).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(listed()).toEqual(['A', 'B', 'C']));
  });

  it('a rescue leaves Matches alone, and an undo leaves Disqualified alone', async () => {
    const p = params('matches');
    setup(p, [page(['A', JOB], null)], 'rescue');
    fireEvent.click(screen.getByRole('button', { name: 'Rescue' }));
    await screen.findByRole('dialog');
    confirm();
    await waitFor(() => expect(push).toHaveBeenCalledWith('/posts'));
    expect(listed()).toEqual(['A', JOB]);
    cleanup();
    vi.mocked(undoRescueAction).mockResolvedValue({ status: 'saved' });
    setup(params('disqualified'), [page(['A', JOB], null)], 'undo');
    fireEvent.click(screen.getByRole('button', { name: 'Undo rescue' }));
    await waitFor(() => expect(undoRescueAction).toHaveBeenCalledWith(JOB));
    expect(listed()).toEqual(['A', JOB]);
  });
});
