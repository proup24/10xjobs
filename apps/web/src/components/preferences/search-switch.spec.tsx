import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SearchSwitch } from './search-switch';

const setSearchSwitchAction = vi.hoisted(() => vi.fn());
const searchSwitchStateAction = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/preferences/actions', () => ({
  setSearchSwitchAction,
  searchSwitchStateAction,
}));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const ID = '11111111-1111-4111-8111-111111111111';
const view = (over = {}) => ({
  key: 'posts' as const,
  enabled: false,
  searches: 2,
  pausedUntil: null as string | null,
  ...over,
});

describe('SearchSwitch', () => {
  it('shows the posts label and description', () => {
    render(<SearchSwitch profileId={ID} view={view()} />);
    expect(screen.getByText('Search LinkedIn posts')).toBeTruthy();
    expect(
      screen.getByText(
        'Looks every hour for hiring posts that match this profile. English posts are searched for remote work only.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/No post searches for this profile/)).toBeNull();
  });

  it('shows the no-searches line when posts has 0 searches', () => {
    render(<SearchSwitch profileId={ID} view={view({ searches: 0 })} />);
    expect(
      screen.getByText(
        'No post searches for this profile: English posts are searched for remote work only, and it has no remote places.',
      ),
    ).toBeTruthy();
  });

  it('renders the board switch as "Search the LinkedIn job board"', () => {
    render(
      <SearchSwitch
        profileId={ID}
        view={view({ key: 'board', searches: 3 })}
      />,
    );
    expect(screen.getByText('Search the LinkedIn job board')).toBeTruthy();
    expect(
      screen.getByText(
        "Searches LinkedIn's job board for this profile's technologies, places and seniority.",
      ),
    ).toBeTruthy();
  });

  it('shows the Indeed label and description', () => {
    render(
      <SearchSwitch
        profileId={ID}
        view={view({ key: 'indeed', searches: 0 })}
      />,
    );
    expect(screen.getByText('Search Indeed')).toBeTruthy();
    expect(
      screen.getByText(
        "Searches Indeed for this profile's technologies in the countries it names, and for remote jobs in the US, Brazil, Poland, the UK and Canada.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/No post searches for this profile/)).toBeNull();
  });

  it('says when post searches are paused for the day', () => {
    render(
      <SearchSwitch
        profileId={ID}
        view={view({ enabled: true, pausedUntil: '2026-11-28T00:00:00.000Z' })}
      />,
    );
    expect(
      screen.getByText(
        /Post searches are paused until .+ because today's search budget is used up\. They catch up on what they missed when they restart\./,
      ),
    ).toBeTruthy();
  });

  it('shows no pause line when posts is not paused', () => {
    render(
      <SearchSwitch
        profileId={ID}
        view={view({ enabled: true, pausedUntil: null })}
      />,
    );
    expect(screen.queryByText(/paused until/)).toBeNull();
  });

  it('shows no pause line for Indeed even with a pausedUntil', () => {
    render(
      <SearchSwitch
        profileId={ID}
        view={view({
          key: 'indeed',
          enabled: true,
          pausedUntil: '2026-11-28T00:00:00.000Z',
        })}
      />,
    );
    expect(screen.queryByText(/paused until/)).toBeNull();
  });

  it('hides the pause line once posts is turned off', async () => {
    setSearchSwitchAction.mockResolvedValue({
      status: 'saved',
      pausedUntil: null,
    });
    render(
      <SearchSwitch
        profileId={ID}
        view={view({ enabled: true, pausedUntil: '2026-11-28T00:00:00.000Z' })}
      />,
    );
    expect(screen.getByText(/paused until/)).toBeTruthy();
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.queryByText(/paused until/)).toBeNull();
    await waitFor(() =>
      expect(setSearchSwitchAction).toHaveBeenCalledWith(ID, 'posts', false),
    );
    expect(screen.queryByText(/paused until/)).toBeNull();
  });

  it('shows the pause line when posts is turned on while paused', async () => {
    setSearchSwitchAction.mockResolvedValue({
      status: 'saved',
      pausedUntil: '2026-11-28T00:00:00.000Z',
    });
    render(<SearchSwitch profileId={ID} view={view()} />);
    expect(screen.queryByText(/paused until/)).toBeNull();
    fireEvent.click(screen.getByRole('switch'));
    // The line appears only once the save returns its pausedUntil, briefly with
    // 'tomorrow' until the effect formats the time.
    await waitFor(() => {
      expect(screen.getByText(/Post searches are paused until/)).toBeTruthy();
      expect(screen.queryByText(/paused until tomorrow/)).toBeNull();
    });
  });

  it('shows no pause line when posts has no searches', () => {
    render(
      <SearchSwitch
        profileId={ID}
        view={view({
          enabled: true,
          searches: 0,
          pausedUntil: '2026-11-28T00:00:00.000Z',
        })}
      />,
    );
    expect(screen.getByText(/No post searches for this profile/)).toBeTruthy();
    expect(screen.queryByText(/paused until/)).toBeNull();
  });

  it('falls back to tomorrow when pausedUntil cannot be read', () => {
    render(
      <SearchSwitch
        profileId={ID}
        view={view({ enabled: true, pausedUntil: 'not a date' })}
      />,
    );
    expect(screen.getByText(/paused until tomorrow because/)).toBeTruthy();
  });

  it('reverts when the action fails and the state cannot be re-read', async () => {
    setSearchSwitchAction.mockResolvedValue({ status: 'failed' });
    searchSwitchStateAction.mockResolvedValue({ status: 'failed' });
    render(<SearchSwitch profileId={ID} view={view({ key: 'indeed' })} />);
    const sw = screen.getByRole('switch');
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(setSearchSwitchAction).toHaveBeenCalledWith(ID, 'indeed', true);
    await waitFor(() =>
      expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe(
        'false',
      ),
    );
  });

  it('reverts when a re-read throws', async () => {
    setSearchSwitchAction.mockResolvedValue({ status: 'failed' });
    searchSwitchStateAction.mockRejectedValue(new Error('down'));
    render(<SearchSwitch profileId={ID} view={view({ key: 'board' })} />);
    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe(
      'false',
    );
  });

  it('keeps the asked state, with no toast, when the engine saved it after all', async () => {
    // The save timed out on the web while the engine finished it.
    setSearchSwitchAction.mockResolvedValue({ status: 'failed' });
    searchSwitchStateAction.mockResolvedValue({
      status: 'loaded',
      enabled: false,
      pausedUntil: null,
    });
    const onEnabledChange = vi.fn();
    render(
      <SearchSwitch
        profileId={ID}
        view={view({ key: 'board', enabled: true })}
        onEnabledChange={onEnabledChange}
      />,
    );
    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() =>
      expect(searchSwitchStateAction).toHaveBeenCalledWith(ID, 'board'),
    );
    await waitFor(() =>
      expect(onEnabledChange).toHaveBeenLastCalledWith('board', false),
    );
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe(
      'false',
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it("shows the engine's state and toasts when the save did not land", async () => {
    setSearchSwitchAction.mockResolvedValue({ status: 'failed' });
    searchSwitchStateAction.mockResolvedValue({
      status: 'loaded',
      enabled: false,
      pausedUntil: '2026-11-28T00:00:00.000Z',
    });
    const onEnabledChange = vi.fn();
    render(
      <SearchSwitch
        profileId={ID}
        view={view()}
        onEnabledChange={onEnabledChange}
      />,
    );
    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(onEnabledChange).toHaveBeenLastCalledWith('posts', false);
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe(
      'false',
    );
  });

  it('takes the pause from the re-read when the engine saved posts on', async () => {
    setSearchSwitchAction.mockResolvedValue({ status: 'failed' });
    searchSwitchStateAction.mockResolvedValue({
      status: 'loaded',
      enabled: true,
      pausedUntil: '2026-11-28T00:00:00.000Z',
    });
    render(<SearchSwitch profileId={ID} view={view()} />);
    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() =>
      expect(screen.getByText(/Post searches are paused until/)).toBeTruthy(),
    );
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(toastError).not.toHaveBeenCalled();
  });
});
