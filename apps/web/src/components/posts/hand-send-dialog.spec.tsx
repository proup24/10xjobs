import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import {
  cancelHandSendAction,
  handSendAction,
  loadHandOptionsAction,
} from '@/app/(app)/actions';
import type { Covering } from '@/lib/posts/email-reason';
import type { HandOffer } from '@/lib/posts/hand-send';
import { emailEnvKey, jobKey } from '@/lib/lists/keys';
import { HandSendControls } from './hand-send-dialog';

vi.mock('@/app/(app)/actions', () => ({
  loadHandOptionsAction: vi.fn(),
  handSendAction: vi.fn(),
  cancelHandSendAction: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(cleanup);

const JOB = '22222222-2222-4222-8222-222222222222';
const P1 = '33333333-3333-4333-8333-333333333333';

const options = (over: Partial<HandOffer> = {}): HandOffer => ({
  addresses: ['jobs@acme.test'],
  title: 'Backend Engineer',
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
  vi.mocked(handSendAction).mockResolvedValue({
    ok: true,
    id: 'send-1',
    dueAt: '2026-11-30T10:00:30Z',
  });
  vi.mocked(cancelHandSendAction).mockResolvedValue('cancelled');
});

const putBack = vi.fn(async () => undefined);
const onSent = vi.fn(async () => putBack);

async function openDialog(
  hand: HandOffer | null,
  covering: Covering | null = null,
) {
  vi.mocked(loadHandOptionsAction).mockResolvedValue(hand);
  render(
    <QueryClientProvider client={qc}>
      <HandSendControls jobId={JOB} onSent={onSent} covering={covering} />
    </QueryClientProvider>,
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: covering ? 'Send anyway…' : 'Email by hand',
    }),
  );
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('Email this role')).toBeTruthy();
  await waitFor(() => expect(loadHandOptionsAction).toHaveBeenCalledWith(JOB));
}

const sendButton = () =>
  within(screen.getByRole('dialog')).getByRole('button', {
    name: /^Send( anyway)?$/,
  });
const disabled = (el: HTMLElement) => el.hasAttribute('disabled');

describe('Email by hand', () => {
  it('describes the dialog and says the email goes 30 seconds after Send', async () => {
    await openDialog(options());
    await waitFor(() => expect(disabled(sendButton())).toBe(false));
    expect(
      screen.getByText('It goes from your Gmail, with your resume attached.'),
    ).toBeTruthy();
    expect(screen.getByText(/30 seconds after you press Send/)).toBeTruthy();
    expect(screen.queryByText(/after you confirm/)).toBeNull();
  });

  it('sends to the only address, toasts with Undo, and Undo cancels', async () => {
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    await openDialog(options());
    await waitFor(() => expect(disabled(sendButton())).toBe(false));
    expect(screen.getByText('To: jobs@acme.test')).toBeTruthy();
    fireEvent.click(sendButton());
    await waitFor(() =>
      expect(handSendAction).toHaveBeenCalledWith({
        jobId: JOB,
        address: 'jobs@acme.test',
        title: 'Backend Engineer',
        profileId: P1,
        confirm: [],
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onSent).toHaveBeenCalledWith(JOB);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: emailEnvKey() });
    expect(toast.success).toHaveBeenCalledWith(
      'Emailing jobs@acme.test in 30s',
      expect.objectContaining({
        action: expect.objectContaining({ label: 'Undo' }),
      }),
    );
    const opts = vi.mocked(toast.success).mock.calls[0][1] as unknown as {
      action: { onClick(): Promise<void> };
    };
    await opts.action.onClick();
    expect(cancelHandSendAction).toHaveBeenCalledWith('send-1');
    expect(putBack).toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: emailEnvKey() });
    // putBack reads the job again: the dialog does not.
    expect(invalidate).not.toHaveBeenCalledWith({
      queryKey: jobKey('posts', JOB),
    });
  });

  it('a not_rescued refusal says the role is no longer a match, and stays open', async () => {
    vi.mocked(handSendAction).mockResolvedValue({
      ok: false,
      reason: 'not_rescued',
    });
    await openDialog(options());
    await waitFor(() => expect(disabled(sendButton())).toBe(false));
    fireEvent.click(sendButton());
    expect(
      await screen.findByText('This role is no longer a match'),
    ).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('with no options it says so and Send stays disabled', async () => {
    await openDialog(null);
    expect(
      await screen.findByText("This role can't be emailed by hand now"),
    ).toBeTruthy();
    expect(disabled(sendButton())).toBe(true);
  });

  it('while sending is off it says why and Send stays disabled', async () => {
    await openDialog(options({ sendingOn: false }));
    expect(await screen.findByText('Sending is off for everyone')).toBeTruthy();
    expect(disabled(sendButton())).toBe(true);
  });

  it('for an unsure hiring post it asks Send anyway above Send', async () => {
    vi.mocked(loadHandOptionsAction).mockResolvedValue(options());
    render(
      <QueryClientProvider client={qc}>
        <HandSendControls jobId={JOB} onSent={onSent} unsure />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Email by hand' }));
    await screen.findByRole('dialog');
    await waitFor(() => expect(disabled(sendButton())).toBe(false));
    const warning = screen.getByText(
      "The system isn't sure this post is hiring. Send anyway?",
    );
    // Above Send: the warning comes first in the dialog.
    expect(
      warning.compareDocumentPosition(sendButton()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(sendButton());
    await waitFor(() =>
      expect(handSendAction).toHaveBeenCalledWith(
        expect.objectContaining({ jobId: JOB, confirm: [] }),
      ),
    );
  });

  it('a sure post has no unsure warning', async () => {
    await openDialog(options());
    await waitFor(() => expect(disabled(sendButton())).toBe(false));
    expect(screen.queryByText(/isn't sure this post is hiring/)).toBeNull();
  });

  it('shows the fields with no Also email checkbox', async () => {
    await openDialog(options());
    expect(await screen.findByLabelText('Role title')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText(/Also email/)).toBeNull();
  });
});

const COVERING: Covering = {
  id: 'e1',
  jobId: '55555555-5555-4555-8555-555555555555',
  postJobId: '66666666-6666-4666-8666-666666666666',
  kind: 'sibling',
  status: 'sent',
  at: '2026-11-09T10:00:00Z',
  title: 'Platform Engineer',
  address: 'jobs@acme.test',
  authorName: 'Grace',
};
/** The warnings' Alert (a FieldError is an alert too). */
const warningBox = () =>
  document.querySelector<HTMLElement>('[data-slot="alert"]');
const COVERED_SENT =
  'You emailed jobs@acme.test about Platform Engineer on Nov 9. Send another email anyway?';

describe('Send anyway', () => {
  it('opened with a covering email, it shows the covered warning and Send sends confirm [covered]', async () => {
    await openDialog(options(), COVERING);
    await waitFor(() => expect(disabled(sendButton())).toBe(false));
    const alert = warningBox();
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toBe(COVERED_SENT);
    expect(sendButton().textContent).toBe('Send anyway');
    fireEvent.click(sendButton());
    await waitFor(() =>
      expect(handSendAction).toHaveBeenCalledWith(
        expect.objectContaining({ confirm: ['covered'] }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onSent).toHaveBeenCalledWith(JOB);
  });

  it('a warning answer shows the warnings, the button reads Send anyway, and the next Send confirms them', async () => {
    vi.mocked(handSendAction).mockResolvedValueOnce({
      ok: false,
      reason: 'covered',
      warnings: [
        { code: 'covered', covering: { ...COVERING, status: 'queued' } },
        { code: 'address_today' },
      ],
    });
    await openDialog(options());
    await waitFor(() => expect(disabled(sendButton())).toBe(false));
    expect(sendButton().textContent).toBe('Send');
    fireEvent.click(sendButton());
    expect(
      await screen.findByText(
        'An email to jobs@acme.test about Platform Engineer is on its way. Send another email anyway?',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText('You already emailed this address today.'),
    ).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(sendButton().textContent).toBe('Send anyway');
    expect(toast.success).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();
    fireEvent.click(sendButton());
    await waitFor(() => expect(handSendAction).toHaveBeenCalledTimes(2));
    expect(vi.mocked(handSendAction).mock.calls[0][0]).toMatchObject({
      confirm: [],
    });
    expect(vi.mocked(handSendAction).mock.calls[1][0]).toMatchObject({
      confirm: ['covered', 'address_today'],
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a new warning after a confirmed one keeps both confirmed on the next Send', async () => {
    vi.mocked(handSendAction).mockResolvedValueOnce({
      ok: false,
      reason: 'same_role',
      warnings: [{ code: 'same_role', at: '2026-11-08T10:00:00Z' }],
    });
    await openDialog(options(), COVERING);
    await waitFor(() => expect(disabled(sendButton())).toBe(false));
    fireEvent.click(sendButton());
    expect(
      await screen.findByText(
        'You emailed this address about the same role on Nov 8.',
      ),
    ).toBeTruthy();
    expect(screen.getByText(COVERED_SENT)).toBeTruthy();
    fireEvent.click(sendButton());
    await waitFor(() => expect(handSendAction).toHaveBeenCalledTimes(2));
    expect(vi.mocked(handSendAction).mock.calls[1][0]).toMatchObject({
      confirm: ['covered', 'same_role'],
    });
  });

  it('editing the address after a warning clears it and sends with nothing confirmed', async () => {
    vi.mocked(handSendAction).mockResolvedValueOnce({
      ok: false,
      reason: 'address_today',
      warnings: [{ code: 'address_today' }],
    });
    await openDialog(options({ addresses: ['a@acme.test', 'b@acme.test'] }));
    fireEvent.click(await screen.findByRole('radio', { name: 'a@acme.test' }));
    fireEvent.click(sendButton());
    expect(
      await screen.findByText('You already emailed this address today.'),
    ).toBeTruthy();
    expect(sendButton().textContent).toBe('Send anyway');
    fireEvent.click(screen.getByRole('radio', { name: 'b@acme.test' }));
    await waitFor(() => expect(warningBox()).toBeNull());
    expect(sendButton().textContent).toBe('Send');
    fireEvent.click(sendButton());
    await waitFor(() => expect(handSendAction).toHaveBeenCalledTimes(2));
    expect(vi.mocked(handSendAction).mock.calls[1][0]).toMatchObject({
      address: 'b@acme.test',
      confirm: [],
    });
  });

  it('editing the title after a warning clears it and sends with nothing confirmed', async () => {
    vi.mocked(handSendAction).mockResolvedValueOnce({
      ok: false,
      reason: 'same_role',
      warnings: [{ code: 'same_role' }],
    });
    await openDialog(options({ title: null }));
    const title = await screen.findByLabelText('Role title');
    fireEvent.change(title, { target: { value: 'Backend Engineer' } });
    fireEvent.click(sendButton());
    expect(
      await screen.findByText(
        'You emailed this address about the same role recently.',
      ),
    ).toBeTruthy();
    expect(sendButton().textContent).toBe('Send anyway');
    fireEvent.change(title, { target: { value: 'Platform Engineer' } });
    await waitFor(() => expect(warningBox()).toBeNull());
    expect(sendButton().textContent).toBe('Send');
    fireEvent.click(sendButton());
    await waitFor(() => expect(handSendAction).toHaveBeenCalledTimes(2));
    expect(vi.mocked(handSendAction).mock.calls[1][0]).toMatchObject({
      title: 'Platform Engineer',
      confirm: [],
    });
  });

  it('editing the profile after a warning clears it and sends with nothing confirmed', async () => {
    const P2 = '44444444-4444-4444-8444-444444444444';
    const base = options();
    vi.mocked(handSendAction).mockResolvedValueOnce({
      ok: false,
      reason: 'address_today',
      warnings: [{ code: 'address_today' }],
    });
    await openDialog(
      options({
        profiles: [
          ...base.profiles,
          { ...base.profiles[0], id: P2, label: 'Platform' },
        ],
      }),
    );
    await waitFor(() => expect(disabled(sendButton())).toBe(false));
    fireEvent.click(sendButton());
    expect(
      await screen.findByText('You already emailed this address today.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Platform' }));
    await waitFor(() => expect(warningBox()).toBeNull());
    expect(sendButton().textContent).toBe('Send');
    fireEvent.click(sendButton());
    await waitFor(() => expect(handSendAction).toHaveBeenCalledTimes(2));
    expect(vi.mocked(handSendAction).mock.calls[1][0]).toMatchObject({
      profileId: P2,
      confirm: [],
    });
  });

  it('opened with a covering email, a not_rescued answer gets neutral words, not "no longer a match"', async () => {
    vi.mocked(handSendAction).mockResolvedValue({
      ok: false,
      reason: 'not_rescued',
    });
    await openDialog(options(), COVERING);
    await waitFor(() => expect(disabled(sendButton())).toBe(false));
    fireEvent.click(sendButton());
    expect(
      await screen.findByText('This post can no longer be emailed from here'),
    ).toBeTruthy();
    expect(screen.queryByText('This role is no longer a match')).toBeNull();
  });

  it('a hard refusal still shows its words', async () => {
    vi.mocked(handSendAction).mockResolvedValue({
      ok: false,
      reason: 'role_emailed',
    });
    await openDialog(options(), COVERING);
    await waitFor(() => expect(disabled(sendButton())).toBe(false));
    fireEvent.click(sendButton());
    expect(
      await screen.findByText(
        'This role already has an email, sent, on its way or held',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a covered warning with no covering email still asks a question', async () => {
    vi.mocked(handSendAction).mockResolvedValueOnce({
      ok: false,
      reason: 'covered',
      warnings: [{ code: 'covered' }],
    });
    await openDialog(options());
    await waitFor(() => expect(disabled(sendButton())).toBe(false));
    fireEvent.click(sendButton());
    expect(
      await screen.findByText(
        'Another email about this ad was sent or is on its way. Send another email anyway?',
      ),
    ).toBeTruthy();
    expect(sendButton().textContent).toBe('Send anyway');
  });

  it('a warning answer with no warnings left is a refusal: its words, and no Send anyway', async () => {
    vi.mocked(handSendAction).mockResolvedValueOnce({
      ok: false,
      reason: 'covered',
      warnings: [],
    });
    await openDialog(options());
    await waitFor(() => expect(disabled(sendButton())).toBe(false));
    fireEvent.click(sendButton());
    expect(
      await screen.findByText(
        'Another email about this ad was sent or is on its way',
      ),
    ).toBeTruthy();
    expect(warningBox()).toBeNull();
    expect(sendButton().textContent).toBe('Send');
  });
});
