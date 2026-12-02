import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DailyCapForm,
  OtherLanguagesChoice,
  PauseSection,
} from './sending-settings-form';

const saveSendingSettings = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/preferences/sending/actions', () => ({
  saveSendingSettings,
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

beforeEach(() => {
  saveSendingSettings.mockResolvedValue({ status: 'saved' });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const capInput = () =>
  screen.getByLabelText('Emails per day') as HTMLInputElement;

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
        <PauseSection paused={false} pausedAt={null} />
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

describe('PauseSection', () => {
  const pauseButton = () =>
    screen.getByRole('button', { name: 'Pause sending' });

  it('sending on shows the Pause sending button and no notice', () => {
    render(<PauseSection paused={false} pausedAt={null} />);
    expect(
      screen.getByText('Emails go out from your Gmail as posts qualify.'),
    ).toBeTruthy();
    expect(pauseButton()).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('Pause asks to confirm, then saves and shows the notice', async () => {
    render(<PauseSection paused={false} pausedAt={null} />);
    fireEvent.click(pauseButton());
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Pause sending?')).toBeTruthy();
    expect(
      within(dialog).getByText(
        'Nothing is emailed until you resume. Emails waiting now stay queued.',
      ),
    ).toBeTruthy();
    expect(saveSendingSettings).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Pause sending' }),
    );
    const alert = await screen.findByRole('status');
    expect(within(alert).getByText('Sending is paused')).toBeTruthy();
    expect(saveSendingSettings).toHaveBeenCalledTimes(1);
    expect(saveSendingSettings).toHaveBeenCalledWith({ paused: true });
    expect(toast.success).toHaveBeenCalledWith('Sending paused');
    expect(refresh).toHaveBeenCalled();
  });

  it('a pause after a resume shows no old date', async () => {
    render(<PauseSection paused={false} pausedAt="2026-11-20T10:00:00.000Z" />);
    fireEvent.click(pauseButton());
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Pause sending' }),
    );
    const alert = await screen.findByRole('status');
    expect(within(alert).getByText('Sending is paused')).toBeTruthy();
    expect(screen.queryByText(/Paused on/)).toBeNull();
  });

  it('cancel saves nothing', async () => {
    render(<PauseSection paused={false} pausedAt={null} />);
    fireEvent.click(pauseButton());
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(saveSendingSettings).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(pauseButton()).toBeTruthy();
  });

  it('paused shows the notice with its date and Resume', () => {
    render(<PauseSection paused pausedAt="2026-12-02T14:04:43.000Z" />);
    const alert = screen.getByRole('status');
    expect(within(alert).getByText('Sending is paused')).toBeTruthy();
    expect(
      within(alert).getByText('Nothing is emailed until you resume.'),
    ).toBeTruthy();
    expect(within(alert).getByText('Paused on 2 Dec 2026.')).toBeTruthy();
    expect(within(alert).getByRole('button', { name: 'Resume' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pause sending' })).toBeNull();
  });

  it('paused with no date shows no date line', () => {
    render(<PauseSection paused pausedAt={null} />);
    expect(screen.queryByText(/Paused on/)).toBeNull();
  });

  it('Resume saves and shows the button', async () => {
    render(<PauseSection paused pausedAt={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(
      await screen.findByRole('button', { name: 'Pause sending' }),
    ).toBeTruthy();
    expect(saveSendingSettings).toHaveBeenCalledWith({ paused: false });
    expect(screen.queryByRole('status')).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('Sending resumed');
    expect(refresh).toHaveBeenCalled();
  });

  it('Resume is disabled while saving', async () => {
    saveSendingSettings.mockReturnValue(new Promise(() => undefined));
    render(<PauseSection paused pausedAt={null} />);
    const resume = screen.getByRole('button', { name: 'Resume' });
    fireEvent.click(resume);
    await waitFor(() =>
      expect((resume as HTMLButtonElement).disabled).toBe(true),
    );
    fireEvent.click(resume);
    expect(saveSendingSettings).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a failed result', () => Promise.resolve({ status: 'failed' })],
    ['a rejected promise', () => Promise.reject(new Error('boom'))],
  ])('a failed resume (%s) keeps the notice and toasts', async (_n, impl) => {
    saveSendingSettings.mockImplementation(impl);
    render(<PauseSection paused pausedAt={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByRole('status')).toBeTruthy();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a failed pause keeps the button and toasts', async () => {
    saveSendingSettings.mockResolvedValue({ status: 'failed' });
    render(<PauseSection paused={false} pausedAt={null} />);
    fireEvent.click(pauseButton());
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Pause sending' }),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(toast.error).toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
    expect(pauseButton()).toBeTruthy();
    expect(toast.success).not.toHaveBeenCalled();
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
