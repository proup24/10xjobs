import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SearchesNotice } from './searches-notice';

const engine = vi.hoisted(() => ({ searchesState: vi.fn() }));
vi.mock('@/lib/engine/server', () => ({ engineClient: async () => engine }));
vi.mock('@/app/(app)/searches-actions', () => ({
  resumeSearchesAction: vi.fn(),
}));

const quiet = { newMatches: 0, newMatchesSince: null, ticks: 0 };
const view = (over: Record<string, unknown> = {}) => ({
  board: { paused: false, lastActiveAt: null, ...quiet },
  indeed: { paused: false, lastActiveAt: null, ...quiet },
  posts: { paused: false, lastActiveAt: null, ...quiet, gmail: 'none' },
  ...over,
});

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

const renderNotice = async (scope: 'board' | 'indeed' | 'posts' = 'board') => {
  const node = await SearchesNotice({ scope });
  render(<>{node}</>);
  return node;
};
const resumeButton = () =>
  screen.queryByRole('button', { name: 'Resume job board searches' });

describe('SearchesNotice', () => {
  it('passes the counts to the notice', async () => {
    engine.searchesState.mockResolvedValue({
      kind: 'ok',
      data: view({
        board: {
          paused: true,
          lastActiveAt: null,
          newMatches: 7,
          newMatchesSince: '2026-12-09T10:00:00.000Z',
          ticks: 6,
        },
      }),
    });
    await renderNotice();
    expect(resumeButton()).toBeTruthy();
    expect(
      screen.getByText(
        '7 new matches since Dec 9, and no activity over the 6 searches since. Mark a job, or resume now.',
      ),
    ).toBeTruthy();
  });

  it('renders nothing when the scope is not paused', async () => {
    engine.searchesState.mockResolvedValue({
      kind: 'ok',
      data: view({ board: { paused: false, lastActiveAt: null } }),
    });
    expect(await renderNotice()).toBeNull();
  });

  it('renders the posts notice only when posts is paused', async () => {
    engine.searchesState.mockResolvedValue({
      kind: 'ok',
      data: view({ board: { paused: true, lastActiveAt: null, ...quiet } }),
    });
    expect(await renderNotice('posts')).toBeNull();
    engine.searchesState.mockResolvedValue({
      kind: 'ok',
      data: view({
        posts: { paused: true, lastActiveAt: null, ...quiet, gmail: 'none' },
      }),
    });
    await renderNotice('posts');
    expect(
      screen.getByRole('button', { name: 'Resume post searches' }),
    ).toBeTruthy();
  });

  it('renders nothing when the state read fails', async () => {
    engine.searchesState.mockResolvedValue({ kind: 'unauthorized' });
    expect(await renderNotice()).toBeNull();
  });

  it('renders nothing when the engine is down', async () => {
    engine.searchesState.mockRejectedValue(new Error('down'));
    expect(await renderNotice()).toBeNull();
  });
});
