import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadEmailEnv } from './email-env';

const status = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('@/lib/sending/status', () => ({
  loadSendingStatus: async () => status.value,
}));

const NOW = new Date('2026-11-30T12:00:00Z');

const send = (over: Record<string, unknown> = {}) => ({
  id: 's1',
  jobId: 'j1',
  toNormalized: 'a@x.test',
  sentAt: '2026-11-29T10:00:00Z',
  claimedAt: '2026-11-29T09:59:00Z',
  status: 'sent',
  maybeSent: false,
  reason: null,
  ...over,
});

/** A query builder per table that records each call in order and resolves at `limit`. */
function client(
  data: unknown[],
  error: unknown = null,
  questions: unknown[] = [],
) {
  const calls: Array<[string, unknown[]]> = [];
  const tables: string[] = [];
  const builder = (rows: unknown[], err: unknown) => {
    const q: Record<string, unknown> = {};
    const mine: Array<[string, unknown[]]> = [];
    for (const m of ['select', 'eq', 'in', 'or', 'gte', 'order'])
      q[m] = (...args: unknown[]) => {
        calls.push([m, args]);
        mine.push([m, args]);
        return q;
      };
    q.limit = (...args: unknown[]) => {
      calls.push(['limit', args]);
      // The held read asks for held rows only; the windowed read never gets them.
      const held = mine.some(
        ([m, a]) => m === 'eq' && a[0] === 'status' && a[1] === 'held',
      );
      const own = ((rows ?? []) as { status?: string }[]).filter((r) =>
        held ? r.status === 'held' : r.status !== 'held',
      );
      return Promise.resolve({
        data: held || mine.length ? own : rows,
        error: err,
      });
    };
    return q;
  };
  return {
    from: vi.fn((t: string) => {
      tables.push(t);
      return t === 'email_questions'
        ? builder(questions, null)
        : builder(data, error);
    }),
    calls,
    tables,
  };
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
      { jobId: 'j3', status: 'skipped', maybeSent: false, reason: null },
      { jobId: 'j2', status: 'failed', maybeSent: true, reason: null },
      { jobId: 'j4', status: 'failed', maybeSent: false, reason: null },
      { jobId: 'j1', status: 'sent', maybeSent: false, reason: null },
    ]);
  });

  it('loads the quotes of held roles in one batch, never for a role that is not held', async () => {
    const c = client(
      [
        send({
          id: 's5',
          jobId: 'j5',
          status: 'held',
          reason: 'needs_answers',
          sentAt: null,
        }),
        send({
          id: 's6',
          jobId: 'j6',
          status: 'held',
          reason: 'needs_answers',
          sentAt: null,
        }),
        send({ jobId: 'j1' }),
      ],
      null,
      [
        // email_questions.postJobId is the post's id: it differs from the role's.
        { emailSendId: 's5', postJobId: 'p5', quote: 'Why us?' },
        { emailSendId: 's6', postJobId: 'p6', quote: 'Salary?' },
      ],
    );
    const env = await loadEmailEnv(c as never, 'u1', NOW);
    expect(c.tables.filter((t) => t === 'email_questions')).toHaveLength(1);
    expect(c.calls).toContainEqual(['in', ['emailSendId', ['s5', 's6']]]);
    expect(env.settled.find((s) => s.jobId === 'j5')).toEqual({
      jobId: 'j5',
      status: 'held',
      maybeSent: false,
      reason: 'needs_answers',
    });
    expect(c.calls).toContainEqual([
      'order',
      ['createdAt', { ascending: false }],
    ]);
    expect(env.questions).toEqual([
      { jobId: 'j5', quote: 'Why us?' },
      { jobId: 'j6', quote: 'Salary?' },
    ]);
  });

  it('reads held auto rows with no age window, so an old held post keeps its reason and quotes', async () => {
    const c = client(
      [
        send({
          id: 'sold',
          jobId: 'old',
          status: 'held',
          reason: 'needs_answers',
          sentAt: null,
          createdAt: '2026-10-01T00:00:00Z',
        }),
      ],
      null,
      [{ emailSendId: 'sold', postJobId: 'pold', quote: 'Why us?' }],
    );
    const env = await loadEmailEnv(c as never, 'u1', NOW);
    expect(c.calls).toContainEqual(['eq', ['status', 'held']]);
    expect(c.calls).toContainEqual(['eq', ['source', 'auto']]);
    // Exactly one read (the windowed one) is bounded by createdAt.
    expect(
      c.calls.filter(([m, a]) => m === 'gte' && a[0] === 'createdAt'),
    ).toHaveLength(1);
    expect(env.settled).toEqual([
      {
        jobId: 'old',
        status: 'held',
        maybeSent: false,
        reason: 'needs_answers',
      },
    ]);
    expect(env.questions).toEqual([{ jobId: 'old', quote: 'Why us?' }]);
  });

  it('reads no questions when nothing is held', async () => {
    const c = client([send()]);
    const env = await loadEmailEnv(c as never, 'u1', NOW);
    expect(c.tables).not.toContain('email_questions');
    expect(env.questions).toEqual([]);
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
      questions: [],
    });
  });
});
