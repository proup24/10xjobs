import type { SendingStatusView } from '@xjobs/engine-client';
import { act, cleanup, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SendingBanner } from './sending-banner';

const pathname = vi.hoisted(() => ({ current: '/' }));
vi.mock('next/navigation', () => ({ usePathname: () => pathname.current }));

afterEach(() => {
  cleanup();
  pathname.current = '/';
});

const renderBanner = async (
  p: Promise<SendingStatusView | null>,
  labels?: Promise<Record<string, string>>,
) => {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <Suspense fallback="loading">
        <SendingBanner sending={p} labels={labels} />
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
  everOn: true,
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
  it('shows sending off with no link', async () => {
    await renderBanner(Promise.resolve({ ...paused, sendingOn: false }));
    expect(
      await screen.findByText('Sending is off for everyone.'),
    ).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });
  it('names the missing-resume profile by the web label', async () => {
    const view = {
      ...paused,
      paused: false,
      pausedReason: null,
      noResume: [{ profileId: 'p1', label: 'Engine label' }],
    };
    await renderBanner(Promise.resolve(view), Promise.resolve({ p1: 'Web' }));
    expect(await screen.findByText('Web has no resume.')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Add resume' }).getAttribute('href'),
    ).toBe('/preferences/profiles/p1/resume');
  });
  it('on /preferences/sending a paused user sees no banner', async () => {
    pathname.current = '/preferences/sending';
    const { container } = await renderBanner(Promise.resolve(paused));
    expect(container.textContent).toBe('');
  });
  it('on / a paused user sees the Resume link to /preferences/sending', async () => {
    pathname.current = '/';
    await renderBanner(Promise.resolve(paused));
    expect(
      (await screen.findByRole('link', { name: 'Resume' })).getAttribute(
        'href',
      ),
    ).toBe('/preferences/sending');
  });
});
