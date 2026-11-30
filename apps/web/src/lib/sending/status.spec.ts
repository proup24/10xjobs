import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendingStatus = vi.hoisted(() => vi.fn());
vi.mock('@/lib/engine/server', () => ({
  engineClient: async () => ({ sendingStatus }),
}));
// React's cache memoizes only inside a server request; stand in a one-request cache here.
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  cache: <T extends (...a: never[]) => unknown>(fn: T) => {
    let memo: { v: unknown } | null = null;
    return ((...a: never[]) => (memo ??= { v: fn(...a) }).v) as T;
  },
}));

beforeEach(() => {
  vi.resetModules();
  sendingStatus.mockReset();
});

describe('loadSendingStatus', () => {
  it('calls the engine once per request', async () => {
    sendingStatus.mockResolvedValue({ kind: 'ok', data: { sendingOn: true } });
    const { loadSendingStatus } = await import('./status');
    expect(await loadSendingStatus()).toEqual({ sendingOn: true });
    expect(await loadSendingStatus()).toEqual({ sendingOn: true });
    expect(sendingStatus).toHaveBeenCalledTimes(1);
  });

  it('is null for anything but ok, and never throws', async () => {
    sendingStatus.mockResolvedValue({ kind: 'unauthorized' });
    expect(await (await import('./status')).loadSendingStatus()).toBeNull();
    vi.resetModules();
    sendingStatus.mockRejectedValue(new Error('down'));
    expect(await (await import('./status')).loadSendingStatus()).toBeNull();
  });
});
