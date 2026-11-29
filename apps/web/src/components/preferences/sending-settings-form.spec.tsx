import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SendingSettingsForm } from './sending-settings-form';

const saveSendingSettings = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/preferences/sending/actions', () => ({
  saveSendingSettings,
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const BURST = 'Paused itself after an unusual number of emails';

beforeEach(() => {
  saveSendingSettings.mockResolvedValue({ status: 'saved' });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const settings = (over = {}) => ({
  dailyCap: 50,
  paused: false,
  pausedReason: null as 'user' | 'burst' | null,
  ...over,
});

describe('SendingSettingsForm', () => {
  it('shows the cap and an off pause switch', () => {
    render(<SendingSettingsForm settings={settings()} />);
    expect(
      (screen.getByLabelText('Emails per day') as HTMLInputElement).value,
    ).toBe('50');
    expect(
      screen
        .getByRole('switch', { name: 'Pause sending' })
        .getAttribute('aria-checked'),
    ).toBe('false');
    expect(screen.queryByText(new RegExp(BURST))).toBeNull();
  });

  it('shows the burst line for a burst pause only', () => {
    render(
      <SendingSettingsForm
        settings={settings({ paused: true, pausedReason: 'burst' })}
      />,
    );
    expect(screen.getByText(new RegExp(BURST))).toBeTruthy();
    cleanup();
    render(
      <SendingSettingsForm
        settings={settings({ paused: true, pausedReason: 'user' })}
      />,
    );
    expect(screen.queryByText(new RegExp(BURST))).toBeNull();
  });

  it('saves the cap with the current pause', async () => {
    render(<SendingSettingsForm settings={settings({ paused: true })} />);
    fireEvent.change(screen.getByLabelText('Emails per day'), {
      target: { value: '20' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(saveSendingSettings).toHaveBeenCalledWith({
      dailyCap: 20,
      paused: true,
    });
  });

  it('refuses a cap out of range without saving', async () => {
    render(<SendingSettingsForm settings={settings()} />);
    for (const v of ['0', '101', '1.5', '']) {
      fireEvent.change(screen.getByLabelText('Emails per day'), {
        target: { value: v },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(
        await screen.findByText('Enter a whole number from 1 to 100.'),
      ).toBeTruthy();
    }
    expect(saveSendingSettings).not.toHaveBeenCalled();
  });

  it("shows the action's cap error", async () => {
    saveSendingSettings.mockResolvedValue({
      status: 'invalid',
      errors: { dailyCap: 'Enter a whole number from 1 to 100.' },
    });
    render(<SendingSettingsForm settings={settings()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('Enter a whole number from 1 to 100.'),
    ).toBeTruthy();
  });

  it('turning the switch off resumes, with the saved cap', async () => {
    render(
      <SendingSettingsForm
        settings={settings({
          dailyCap: 30,
          paused: true,
          pausedReason: 'burst',
        })}
      />,
    );
    fireEvent.change(screen.getByLabelText('Emails per day'), {
      target: { value: '99' },
    });
    fireEvent.click(screen.getByRole('switch', { name: 'Pause sending' }));
    await waitFor(() =>
      expect(saveSendingSettings).toHaveBeenCalledWith({
        dailyCap: 30,
        paused: false,
      }),
    );
    expect(screen.queryByText(new RegExp(BURST))).toBeNull();
  });

  it('a failed switch save reverts and toasts', async () => {
    saveSendingSettings.mockResolvedValue({ status: 'failed' });
    render(<SendingSettingsForm settings={settings()} />);
    const sw = screen.getByRole('switch', { name: 'Pause sending' });
    fireEvent.click(sw);
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(sw.getAttribute('aria-checked')).toBe('false');
  });
});
