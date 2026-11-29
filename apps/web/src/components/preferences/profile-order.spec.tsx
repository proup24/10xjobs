import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProfileOrder } from './profile-order';

const saveProfileOrder = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/preferences/sending/actions', () => ({
  saveProfileOrder,
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const PROFILES = [
  { id: 'a', label: 'Backend Engineer' },
  { id: 'b', label: 'Frontend Engineer' },
  { id: 'c', label: 'Tech Lead' },
];

const names = () =>
  screen
    .getAllByRole('listitem')
    .map((li) => li.querySelector('span')?.textContent);

beforeEach(() => {
  saveProfileOrder.mockResolvedValue({ status: 'saved' });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ProfileOrder', () => {
  it('lists the profiles in order, the ends without the move past them', () => {
    render(<ProfileOrder profiles={PROFILES} />);
    expect(names()).toEqual([
      'Backend Engineer',
      'Frontend Engineer',
      'Tech Lead',
    ]);
    expect(
      screen
        .getByRole('button', { name: 'Move Backend Engineer up' })
        .hasAttribute('disabled'),
    ).toBe(true);
    expect(
      screen
        .getByRole('button', { name: 'Move Tech Lead down' })
        .hasAttribute('disabled'),
    ).toBe(true);
  });

  it('moves a profile and saves the new order', async () => {
    render(<ProfileOrder profiles={PROFILES} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move Tech Lead up' }));
    expect(names()).toEqual([
      'Backend Engineer',
      'Tech Lead',
      'Frontend Engineer',
    ]);
    await waitFor(() =>
      expect(saveProfileOrder).toHaveBeenCalledWith(['a', 'c', 'b']),
    );
  });

  it('a failed save puts the order back and toasts', async () => {
    saveProfileOrder.mockResolvedValue({ status: 'failed' });
    render(<ProfileOrder profiles={PROFILES} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Move Backend Engineer down' }),
    );
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(names()).toEqual([
      'Backend Engineer',
      'Frontend Engineer',
      'Tech Lead',
    ]);
  });

  it('says when there are no published profiles', () => {
    render(<ProfileOrder profiles={[]} />);
    expect(screen.getByText('No published profiles yet.')).toBeTruthy();
  });
});
