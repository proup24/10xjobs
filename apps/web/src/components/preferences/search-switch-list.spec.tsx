import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SearchSwitchList } from './search-switch-list';

const setSearchSwitchAction = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/preferences/actions', () => ({ setSearchSwitchAction }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const ID = '11111111-1111-4111-8111-111111111111';
const NOTICE = /This profile has no searches/;
const views = (board: boolean, indeed: boolean) => [
  { key: 'board' as const, enabled: board, searches: 2, pausedUntil: null },
  { key: 'indeed' as const, enabled: indeed, searches: 3, pausedUntil: null },
];

describe('SearchSwitchList', () => {
  it('shows the notice once the last switch is turned off', async () => {
    setSearchSwitchAction.mockResolvedValue({
      status: 'saved',
      pausedUntil: null,
    });
    render(<SearchSwitchList profileId={ID} views={views(true, false)} />);
    expect(screen.queryByText(NOTICE)).toBeNull();
    fireEvent.click(screen.getAllByRole('switch')[0]);
    await waitFor(() => expect(screen.getByText(NOTICE)).toBeTruthy());
  });

  it('hides the notice when a switch is turned on from all off', async () => {
    setSearchSwitchAction.mockResolvedValue({
      status: 'saved',
      pausedUntil: null,
    });
    render(<SearchSwitchList profileId={ID} views={views(false, false)} />);
    expect(screen.getByText(NOTICE)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('switch')[1]);
    await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull());
  });

  it('brings the notice back when a failed save reverts the switch', async () => {
    setSearchSwitchAction.mockResolvedValue({ status: 'failed' });
    render(<SearchSwitchList profileId={ID} views={views(false, false)} />);
    fireEvent.click(screen.getAllByRole('switch')[1]);
    await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull());
    await waitFor(() => expect(screen.getByText(NOTICE)).toBeTruthy());
  });
});
