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

async function openDialog(hand: HandOffer | null) {
  vi.mocked(loadHandOptionsAction).mockResolvedValue(hand);
  render(
    <QueryClientProvider client={qc}>
      <HandSendControls jobId={JOB} onSent={onSent} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Email by hand' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('Email this role')).toBeTruthy();
  await waitFor(() => expect(loadHandOptionsAction).toHaveBeenCalledWith(JOB));
}

const sendButton = () =>
  within(screen.getByRole('dialog')).getByRole('button', { name: 'Send' });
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

  it('shows the fields with no Also email checkbox', async () => {
    await openDialog(options());
    expect(await screen.findByLabelText('Role title')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText(/Also email/)).toBeNull();
  });
});
