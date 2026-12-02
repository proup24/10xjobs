import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PausedNotice } from './paused-notice';

const resumeSearchesAction = vi.hoisted(() => vi.fn());
vi.mock('@/app/(app)/searches-actions', () => ({ resumeSearchesAction }));

afterEach(() => {
  cleanup();
  resumeSearchesAction.mockReset();
});

const LAST = new Date('2026-11-20T10:00:00Z');

describe('PausedNotice', () => {
  it('renders title, date and button when paused', () => {
    render(<PausedNotice scope="board" lastActiveAt={LAST} />);
    expect(
      screen.getByText('LinkedIn job board searches only you need are paused'),
    ).toBeTruthy();
    expect(
      screen.getByText('No activity since Nov 20. Mark a job, or resume now.'),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Resume job board searches' }),
    ).toBeTruthy();
  });

  it('hides after a successful resume', async () => {
    resumeSearchesAction.mockResolvedValue({ ok: true });
    render(<PausedNotice scope="board" lastActiveAt={LAST} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Resume job board searches' }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText(
          'LinkedIn job board searches only you need are paused',
        ),
      ).toBeNull(),
    );
    expect(resumeSearchesAction).toHaveBeenCalledTimes(1);
    expect(resumeSearchesAction).toHaveBeenCalledWith('board');
  });

  it('shows the failure copy when resume fails', async () => {
    resumeSearchesAction.mockResolvedValue({ ok: false });
    render(<PausedNotice scope="board" lastActiveAt={LAST} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Resume job board searches' }),
    );
    expect(
      await screen.findByText("Couldn't resume your searches. Try again."),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Resume job board searches' }),
    ).toBeTruthy();
  });

  it('shows the failure copy when the action throws', async () => {
    resumeSearchesAction.mockRejectedValue(new Error('down'));
    render(<PausedNotice scope="board" lastActiveAt={LAST} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Resume job board searches' }),
    );
    expect(
      await screen.findByText("Couldn't resume your searches. Try again."),
    ).toBeTruthy();
  });

  it.each([
    [
      'board',
      'LinkedIn job board searches only you need are paused',
      'Resume job board searches',
    ],
    [
      'indeed',
      'Indeed searches only you need are paused',
      'Resume Indeed searches',
    ],
    [
      'posts',
      'Social post searches only you need are paused',
      'Resume post searches',
    ],
  ] as const)('shows the %s title and button', (scope, title, button) => {
    render(<PausedNotice scope={scope} lastActiveAt={null} />);
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByRole('button', { name: button })).toBeTruthy();
  });

  it('posts say Mark a post', () => {
    render(<PausedNotice scope="posts" lastActiveAt={null} gmail="none" />);
    expect(
      screen.getByText('No recent activity. Mark a post, or resume now.'),
    ).toBeTruthy();
  });

  it('posts with gmail expired shows Reconnect Gmail linking to the Sending page', () => {
    render(<PausedNotice scope="posts" lastActiveAt={LAST} gmail="expired" />);
    expect(
      screen.getByText('Gmail stopped sending. Reconnect it, or mark a post.'),
    ).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: 'Reconnect Gmail' })
        .getAttribute('href'),
    ).toBe('/preferences/sending');
  });

  it('posts with gmail paused shows Sending settings', () => {
    render(<PausedNotice scope="posts" lastActiveAt={LAST} gmail="paused" />);
    expect(
      screen.getByText('Sending is paused. Turn it back on, or mark a post.'),
    ).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: 'Sending settings' })
        .getAttribute('href'),
    ).toBe('/preferences/sending');
  });

  it('a gmail note applies to posts only', () => {
    render(<PausedNotice scope="board" lastActiveAt={LAST} gmail="expired" />);
    expect(screen.queryByRole('link')).toBeNull();
  });
});
