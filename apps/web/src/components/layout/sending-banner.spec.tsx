import type { SendingStatusView } from '@xjobs/engine-client';
import { act, cleanup, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { SendingBanner } from './sending-banner';

afterEach(cleanup);

const renderBanner = async (p: Promise<SendingStatusView | null>) => {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <Suspense fallback="loading">
        <SendingBanner sending={p} />
      </Suspense>,
    );
  });
  return view;
};

const paused: SendingStatusView = {
  gmail: {
    status: 'connected',
    address: 'me@example.com',
    connectedAt: '2026-11-30T12:00:00.000Z',
    expiresAt: null,
  },
  paused: true,
  pausedReason: 'user',
  missing: [],
  sendingOn: true,
  burst: null,
  noResume: [],
};

describe('SendingBanner', () => {
  it('shows the text and a link to the fix', async () => {
    await renderBanner(Promise.resolve(paused));
    expect(await screen.findByText('Sending is paused.')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Resume' });
    expect(link.getAttribute('href')).toBe('/preferences/sending');
  });
  it('shows nothing when the engine is unavailable', async () => {
    const { container } = await renderBanner(Promise.resolve(null));
    expect(screen.queryByText('loading')).toBeNull();
    expect(container.textContent).toBe('');
  });
  it('shows nothing when nothing is wrong', async () => {
    const ok = { ...paused, paused: false, pausedReason: null };
    const { container } = await renderBanner(Promise.resolve(ok));
    expect(screen.queryByText('loading')).toBeNull();
    expect(container.textContent).toBe('');
  });
});
