import type { SendingStatusView } from '@xjobs/engine-client';
import { describe, expect, it } from 'vitest';
import { bannerFor } from './banner';

const now = new Date('2026-12-01T12:00:00.000Z');
const view = (over: Partial<SendingStatusView> = {}): SendingStatusView => ({
  gmail: {
    status: 'connected',
    address: 'me@example.com',
    connectedAt: '2026-11-30T12:00:00.000Z',
    expiresAt: '2026-12-07T12:00:00.000Z',
  },
  paused: false,
  pausedReason: null,
  missing: [],
  sendingOn: true,
  burst: null,
  noResume: [],
  ...over,
});
const gmail = (
  status: SendingStatusView['gmail']['status'],
  expiresAt: string | null = null,
) => ({ ...view().gmail, status, expiresAt });

describe('bannerFor', () => {
  it('shows nothing when all is well', () => {
    expect(bannerFor(view(), now)).toBeNull();
  });
  it('shows nothing when Gmail is not connected', () => {
    expect(bannerFor(view({ gmail: gmail('none') }), now)).toBeNull();
  });
  it('shows nothing for a user without Gmail, even when paused or missing data', () => {
    const none = gmail('none');
    expect(
      bannerFor(
        view({ gmail: none, paused: true, pausedReason: 'burst' }),
        now,
      ),
    ).toBeNull();
    expect(
      bannerFor(view({ gmail: none, paused: true, pausedReason: 'user' }), now),
    ).toBeNull();
    expect(bannerFor(view({ gmail: none, missing: ['name'] }), now)).toBeNull();
    expect(
      bannerFor(view({ gmail: none, missing: ['linkedin'] }), now),
    ).toBeNull();
  });
  it('revoked', () => {
    expect(bannerFor(view({ gmail: gmail('revoked') }), now)).toEqual({
      text: 'Gmail disconnected.',
      href: '/preferences/sending',
      action: 'Reconnect',
    });
  });
  it('expired', () => {
    expect(bannerFor(view({ gmail: gmail('expired') }), now)).toEqual({
      text: 'Your Gmail connection expired.',
      href: '/preferences/sending',
      action: 'Reconnect',
    });
  });
  it('expiring within 2 days names the weekday and date', () => {
    expect(
      bannerFor(
        view({ gmail: gmail('connected', '2026-12-04T00:00:00.000Z') }),
        new Date('2026-12-02T00:00:00.000Z'),
      ),
    ).toEqual({
      text: 'Your Gmail connection expires on Friday, 4 Dec 2026.',
      href: '/preferences/sending',
      action: 'Reconnect',
    });
  });
  it('shows at exactly 2 days, not at 2 days and 1 minute', () => {
    const at = (iso: string) =>
      bannerFor(view({ gmail: gmail('connected', iso) }), now);
    expect(at('2026-12-03T12:00:00.000Z')).not.toBeNull();
    expect(at('2026-12-03T12:01:00.000Z')).toBeNull();
  });
  it('burst pause', () => {
    expect(
      bannerFor(view({ paused: true, pausedReason: 'burst' }), now),
    ).toEqual({
      text: 'Sending paused itself after an unusual number of emails. Check Applications, then resume.',
      href: '/preferences/sending',
      action: 'Resume',
    });
  });
  it('user pause', () => {
    expect(
      bannerFor(view({ paused: true, pausedReason: 'user' }), now),
    ).toEqual({
      text: 'Sending is paused.',
      href: '/preferences/sending',
      action: 'Resume',
    });
  });
  it('missing name, then linkedin; name wins when both', () => {
    expect(bannerFor(view({ missing: ['name'] }), now)).toEqual({
      text: 'Add your name so emails can be signed.',
      href: '/preferences/contacts',
      action: 'Add',
    });
    expect(bannerFor(view({ missing: ['linkedin'] }), now)).toEqual({
      text: 'Add your LinkedIn link for your email template.',
      href: '/preferences/contacts',
      action: 'Add',
    });
    expect(bannerFor(view({ missing: ['linkedin', 'name'] }), now)?.text).toBe(
      'Add your name so emails can be signed.',
    );
  });
  it('orders: revoked beats paused beats missing', () => {
    expect(
      bannerFor(
        view({
          gmail: gmail('revoked'),
          paused: true,
          pausedReason: 'burst',
          missing: ['name'],
        }),
        now,
      )?.text,
    ).toBe('Gmail disconnected.');
    expect(
      bannerFor(
        view({ paused: true, pausedReason: 'user', missing: ['name'] }),
        now,
      )?.text,
    ).toBe('Sending is paused.');
  });
});
