import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DailyCapForm,
  OtherLanguagesChoice,
  PauseSwitch,
} from './sending-settings-form';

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

const capInput = () =>
  screen.getByLabelText('Emails per day') as HTMLInputElement;
const pauseSwitch = () => screen.getByRole('switch', { name: 'Pause sending' });

describe('DailyCapForm', () => {
  it('shows the saved cap', () => {
    render(<DailyCapForm dailyCap={50} />);
    expect(capInput().value).toBe('50');
  });

  it('saves the cap only, never the pause', async () => {
    // A page loaded before a burst pause: whatever it believed about the pause, a cap
    // save must not write it, or it would resume sending.
    render(
      <>
        <DailyCapForm dailyCap={50} />
        <PauseSwitch paused={false} pausedReason={null} />
      </>,
    );
    fireEvent.change(capInput(), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(saveSendingSettings).toHaveBeenCalledTimes(1);
    expect(saveSendingSettings).toHaveBeenCalledWith({ dailyCap: 20 });
    expect(saveSendingSettings.mock.calls[0][0]).not.toHaveProperty('paused');
  });

  it('refuses a cap out of range without saving', async () => {
    render(<DailyCapForm dailyCap={50} />);
    for (const v of ['0', '101', '1.5', '']) {
      fireEvent.change(capInput(), { target: { value: v } });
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
    render(<DailyCapForm dailyCap={50} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('Enter a whole number from 1 to 100.'),
    ).toBeTruthy();
  });
});

describe('PauseSwitch', () => {
  it('shows an off switch without the burst line', () => {
    render(<PauseSwitch paused={false} pausedReason={null} />);
    expect(pauseSwitch().getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByText(new RegExp(BURST))).toBeNull();
  });

  it('shows the burst line for a burst pause only', () => {
    render(<PauseSwitch paused pausedReason="burst" />);
    expect(pauseSwitch().getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(new RegExp(BURST))).toBeTruthy();
    cleanup();
    render(<PauseSwitch paused pausedReason="user" />);
    expect(screen.queryByText(new RegExp(BURST))).toBeNull();
  });

  it('turning it off resumes, sending the pause only', async () => {
    render(<PauseSwitch paused pausedReason="burst" />);
    fireEvent.click(pauseSwitch());
    await waitFor(() =>
      expect(saveSendingSettings).toHaveBeenCalledWith({ paused: false }),
    );
    expect(screen.queryByText(new RegExp(BURST))).toBeNull();
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('a failed save reverts and toasts', async () => {
    saveSendingSettings.mockResolvedValue({ status: 'failed' });
    render(<PauseSwitch paused={false} pausedReason={null} />);
    fireEvent.click(pauseSwitch());
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(pauseSwitch().getAttribute('aria-checked')).toBe('false');
  });
});

describe('OtherLanguagesChoice', () => {
  const radio = (name: string) =>
    screen.getByRole('radio', { name: new RegExp(`^${name}`) });

  it('names its group', () => {
    render(
      <>
        <h3 id="t">Posts in other languages</h3>
        <OtherLanguagesChoice otherLanguages="translate" labelledBy="t" />
      </>,
    );
    expect(
      screen.getByRole('radiogroup', { name: 'Posts in other languages' }),
    ).toBeTruthy();
  });

  it('shows the saved choice', () => {
    render(<OtherLanguagesChoice otherLanguages="translate" />);
    expect(radio('Translate my template').getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(radio('Use my template as is').getAttribute('aria-checked')).toBe(
      'false',
    );
  });

  it('saves the choice only', async () => {
    render(<OtherLanguagesChoice otherLanguages="translate" />);
    fireEvent.click(radio('Use my template as is'));
    await waitFor(() =>
      expect(saveSendingSettings).toHaveBeenCalledWith({
        otherLanguages: 'as_is',
      }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('a failed save reverts and toasts', async () => {
    saveSendingSettings.mockResolvedValue({ status: 'failed' });
    render(<OtherLanguagesChoice otherLanguages="translate" />);
    fireEvent.click(radio('Use my template as is'));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(radio('Translate my template').getAttribute('aria-checked')).toBe(
      'true',
    );
  });
});
