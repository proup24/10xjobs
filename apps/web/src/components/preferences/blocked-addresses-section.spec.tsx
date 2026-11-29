import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BlockedAddressesSection } from './blocked-addresses-section';

const actions = vi.hoisted(() => ({
  blockAddress: vi.fn(),
  unblockAddress: vi.fn(),
}));
vi.mock('@/app/(app)/preferences/sending/actions', () => actions);
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const ID = '3f2b8c1e-6d4a-4b7e-9a1c-2e5f7d9b0a11';
const ADDRESSES = [
  { id: ID, address: 'jobs@acme.com', createdAt: '2026-11-20T10:00:00Z' },
];

beforeEach(() => {
  actions.blockAddress.mockResolvedValue({ status: 'saved' });
  actions.unblockAddress.mockResolvedValue({ status: 'saved' });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('BlockedAddressesSection', () => {
  it('lists the addresses with their date and Unblock', () => {
    render(<BlockedAddressesSection addresses={ADDRESSES} />);
    expect(screen.getByText('jobs@acme.com')).toBeTruthy();
    expect(screen.getByText('20 Nov 2026')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Unblock jobs@acme.com' }),
    ).toBeTruthy();
  });

  it('blocks an address, clears the field and refreshes', async () => {
    render(<BlockedAddressesSection addresses={[]} />);
    const input = screen.getByLabelText('Email address') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'a@x.io' } });
    fireEvent.click(screen.getByRole('button', { name: 'Block' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(actions.blockAddress).toHaveBeenCalledWith('a@x.io');
    expect(input.value).toBe('');
  });

  it("shows the action's refusal under the field", async () => {
    actions.blockAddress.mockResolvedValue({
      status: 'invalid',
      errors: { _form: 'Enter an email address.' },
    });
    render(<BlockedAddressesSection addresses={[]} />);
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'nope' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Block' }));
    expect(await screen.findByText('Enter an email address.')).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('unblocks by id', async () => {
    render(<BlockedAddressesSection addresses={ADDRESSES} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Unblock jobs@acme.com' }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(actions.unblockAddress).toHaveBeenCalledWith(ID);
  });
});
