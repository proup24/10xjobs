import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadEmailEnv } from './email-env';

const status = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('@/lib/sending/status', () => ({
  loadSendingStatus: async () => status.value,
}));

const NOW = new Date('2026-11-30T12:00:00Z');

const send = (over: Record<string, unknown> = {}) => ({
  jobId: 'j1',
  toNormalized: 'a@x.test',
  sentAt: '2026-11-29T10:00:00Z',
  claimedAt: '2026-11-29T09:59:00Z',
  status: 'sent',
  maybeSent: false,
  ...over,
});

/** A query builder that records each call in order and resolves at `limit`. */
function client(data: unknown[], error: unknown = null) {
  const calls: Array<[string, unknown[]]> = [];
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'in', 'or', 'gte', 'order'])
    q[m] = (...args: unknown[]) => {
      calls.push([m, args]);
      return q;
    };
  q.limit = (...args: unknown[]) => {
    calls.push(['limit', args]);
    return Promise.resolve({ data, error });
  };
  return { from: vi.fn(() => q), calls };
}

beforeEach(() => {
  status.value = {
    gmail: { status: 'connected' },
    sendingOn: false,
    everOn: true,
    noResume: [{ profileId: 'p1', label: 'Go' }],
  };
});

describe('loadEmailEnv', () => {
  it("reads the user's settled sends of the week, newest first, before the limit", async () => {
    const c = client([]);
    await loadEmailEnv(c as never, 'u1', NOW);
    expect(c.from).toHaveBeenCalledWith('email_sends');
    const names = c.calls.map(([m]) => m);
    expect(names.indexOf('order')).toBeLessThan(names.indexOf('limit'));
    const select = String(c.calls.find(([m]) => m === 'select')?.[1][0]);
    for (const col of ['jobId', 'status', 'maybeSent', 'toNormalized'])
      expect(select).toContain(col);
    expect(c.calls).toContainEqual(['eq', ['userId', 'u1']]);
    expect(c.calls).toContainEqual([
      'in',
      ['status', ['sent', 'failed', 'skipped', 'cancelled']],
    ]);
    expect(c.calls).toContainEqual([
      'gte',
      ['createdAt', '2026-11-23T12:00:00.000Z'],
    ]);
    expect(c.calls).toContainEqual([
      'order',
      ['createdAt', { ascending: false }],
    ]);
    expect(c.calls).toContainEqual(['limit', [200]]);
  });

  it('counts only sent and maybe-sent rows, and keeps every settled one by job', async () => {
    const c = client([
      send({ jobId: 'j3', status: 'skipped', sentAt: null, claimedAt: null }),
      send({ jobId: 'j2', status: 'failed', maybeSent: true, sentAt: null }),
      send({ jobId: 'j4', status: 'failed', toNormalized: 'z@x.test' }),
      send({ toNormalized: 'b@x.test', sentAt: '2026-11-28T10:00:00Z' }),
    ]);
    const env = await loadEmailEnv(c as never, 'u1', NOW);
    expect(env.sends).toEqual([
      { toNormalized: 'a@x.test', sentAt: '2026-11-29T09:59:00Z' },
      { toNormalized: 'b@x.test', sentAt: '2026-11-28T10:00:00Z' },
    ]);
    expect(env.settled).toEqual([
      { jobId: 'j3', status: 'skipped', maybeSent: false },
      { jobId: 'j2', status: 'failed', maybeSent: true },
      { jobId: 'j4', status: 'failed', maybeSent: false },
      { jobId: 'j1', status: 'sent', maybeSent: false },
    ]);
  });

  it('passes on the engine facts, everOn included', async () => {
    const env = await loadEmailEnv(client([]) as never, 'u1', NOW);
    expect(env).toMatchObject({
      gmail: 'connected',
      sendingOn: false,
      everOn: true,
      noResume: [{ profileId: 'p1', label: 'Go' }],
    });
  });

  it('leaves everOn unknown when an older engine does not send it', async () => {
    status.value = {
      gmail: { status: 'connected' },
      sendingOn: true,
      noResume: [],
    };
    const env = await loadEmailEnv(client([]) as never, 'u1', NOW);
    expect(env.everOn).toBeNull();
  });

  it('knows nothing when the status or the sends cannot be read', async () => {
    status.value = null;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const env = await loadEmailEnv(
      client(null as never, { code: '42' }) as never,
      'u1',
      NOW,
    );
    expect(env).toEqual({
      gmail: null,
      sendingOn: null,
      everOn: null,
      noResume: [],
      sends: [],
      settled: [],
    });
  });
});
