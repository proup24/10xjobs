import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GmailStatusView } from '@xjobs/engine-client';
import { GmailCard, GmailNotice } from './gmail-card';

const actions = vi.hoisted(() => ({
  connectGmail: vi.fn(),
  disconnectGmail: vi.fn(),
}));
vi.mock('@/app/(app)/preferences/sending/actions', () => actions);
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const view = (over: Partial<GmailStatusView> = {}): GmailStatusView => ({
  status: 'connected',
  address: 'me@gmail.com',
  connectedAt: '2026-11-29T10:00:00Z',
  expiresAt: '2026-12-06T10:00:00Z',
  ...over,
});

const SEND_ONLY = /can only send email from your Gmail, never read it/;

describe('GmailCard', () => {
  it('offers Connect Gmail when there is no connection', () => {
    render(
      <GmailCard
        gmail={view({
          status: 'none',
          address: null,
          connectedAt: null,
          expiresAt: null,
        })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Connect Gmail' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    expect(screen.getByText(SEND_ONLY)).toBeTruthy();
  });

  it('shows the address and the expiry date when connected', () => {
    render(<GmailCard gmail={view()} />);
    expect(
      screen.getByText(
        'Connected as me@gmail.com, connection expires on 6 Dec 2026.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy();
    expect(screen.getByText(SEND_ONLY)).toBeTruthy();
  });

  it('leaves out the expiry when the connection has none', () => {
    render(<GmailCard gmail={view({ expiresAt: null })} />);
    expect(screen.getByText('Connected as me@gmail.com.')).toBeTruthy();
    expect(screen.queryByText(/expires/)).toBeNull();
  });

  it('expired and revoked offer Reconnect', () => {
    render(<GmailCard gmail={view({ status: 'expired' })} />);
    expect(
      screen.getByText('Your Gmail connection (me@gmail.com) expired.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
    cleanup();
    render(<GmailCard gmail={view({ status: 'revoked' })} />);
    expect(
      screen.getByText('Gmail access for me@gmail.com was removed.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
  });

  it('says the engine is unavailable without a status', () => {
    render(<GmailCard gmail={null} />);
    expect(
      screen.getByText('The engine is unavailable. Try again shortly.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('Disconnect calls the action and refreshes', async () => {
    actions.disconnectGmail.mockResolvedValue({ status: 'saved' });
    render(<GmailCard gmail={view()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(actions.disconnectGmail).toHaveBeenCalled();
  });

  it('a failed disconnect toasts', async () => {
    actions.disconnectGmail.mockResolvedValue({ status: 'failed' });
    render(<GmailCard gmail={view()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('GmailNotice', () => {
  it.each([
    ['connected', 'Gmail connected.'],
    [
      'send_not_granted',
      "Gmail didn't grant send permission. Connect again and keep 'Send email on your behalf' ticked.",
    ],
    ['no_refresh_token', "Gmail couldn't be connected. Try again."],
    ['no_email', "Gmail couldn't be connected. Try again."],
    ['google_refused', "Gmail couldn't be connected. Try again."],
    ['state_invalid', "Gmail couldn't be connected. Try again."],
    ['cancelled', "Gmail wasn't connected."],
    ['unavailable', 'The engine is unavailable. Try again shortly.'],
  ])('%s shows its copy', (value, text) => {
    render(<GmailNotice value={value} />);
    expect(screen.getByRole('status').textContent).toBe(text);
  });

  it('shows nothing for no value or an unknown one', () => {
    const { container } = render(<GmailNotice value={undefined} />);
    expect(container.textContent).toBe('');
    cleanup();
    const other = render(<GmailNotice value="<b>hi</b>" />);
    expect(other.container.textContent).toBe('');
  });
});
