// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearJobDecisionAction,
  decideJobAction,
  decideReviewAction,
  cancelHandSendAction,
  handSendAction,
  loadHandOptionsAction,
  reportMismatchAction,
} from './actions';

const saveReview = vi.hoisted(() => vi.fn());
vi.mock('@/lib/matches/review', () => ({ saveReview }));
const saveReport = vi.hoisted(() => vi.fn());
vi.mock('@/lib/matches/report', () => ({ saveReport }));

const saveDecision = vi.hoisted(() => vi.fn());
const clearDecision = vi.hoisted(() => vi.fn());
vi.mock('@/lib/applications/decide', () => ({ saveDecision, clearDecision }));

const mailServerOf = vi.hoisted(() => vi.fn());
vi.mock('@xjobs/email/mail-server', () => ({ mailServerOf }));
const loadHandOptions = vi.hoisted(() => vi.fn());
const handSend = vi.hoisted(() => vi.fn());
const cancelHandSend = vi.hoisted(() => vi.fn());
vi.mock('@/lib/posts/hand-send', () => ({
  loadHandOptions,
  handSend,
  cancelHandSend,
}));
const loadSendingStatus = vi.hoisted(() => vi.fn());
vi.mock('@/lib/sending/status', () => ({ loadSendingStatus }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const getClaims = vi.fn();
const client = { auth: { getClaims } };
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => client,
}));

const sendingStatus = (o: Record<string, unknown> = {}) => ({
  gmail: { status: 'connected', address: 'me@gmail.test' },
  sendingOn: true,
  paused: false,
  pausedReason: null,
  missing: [],
  ...o,
});

beforeEach(() => {
  vi.clearAllMocks();
  getClaims.mockResolvedValue({ data: { claims: { sub: 'user-1' } } });
  saveReview.mockResolvedValue({ status: 'saved' });
  saveReport.mockResolvedValue({ status: 'saved' });
  saveDecision.mockResolvedValue({ status: 'saved' });
  clearDecision.mockResolvedValue({ status: 'saved' });
  loadSendingStatus.mockResolvedValue(sendingStatus());
  loadHandOptions.mockResolvedValue({ addresses: ['jobs@acme.test'] });
  handSend.mockResolvedValue({ ok: true, id: 'e1', dueAt: 'x' });
  cancelHandSend.mockResolvedValue('cancelled');
});

describe('decideReviewAction', () => {
  it('saves the decision as the session user', async () => {
    const input = { matchId: 'm1', choice: 'qualified' };
    expect(await decideReviewAction(input)).toEqual({ status: 'saved' });
    expect(saveReview).toHaveBeenCalledWith(client, 'user-1', input);
  });

  it('fails without a session and saves nothing', async () => {
    getClaims.mockResolvedValue({ data: null });
    expect(await decideReviewAction({})).toEqual({ status: 'failed' });
    expect(saveReview).not.toHaveBeenCalled();
  });

  it('returns the save’s result', async () => {
    saveReview.mockResolvedValue({ status: 'failed' });
    expect(await decideReviewAction({})).toEqual({ status: 'failed' });
  });
});

describe('reportMismatchAction', () => {
  it('reports as the session user', async () => {
    const input = { jobId: 'j', field: 'seniority', proposedValue: 'Mid' };
    expect(await reportMismatchAction(input)).toEqual({ status: 'saved' });
    expect(saveReport).toHaveBeenCalledWith(client, 'user-1', input);
  });

  it('fails without a session and saves nothing', async () => {
    getClaims.mockResolvedValue({ data: null });
    expect(await reportMismatchAction({})).toEqual({ status: 'failed' });
    expect(saveReport).not.toHaveBeenCalled();
  });
});

describe('decideJobAction', () => {
  it('saves as the session user', async () => {
    const input = { jobId: 'j', status: 'applied' };
    expect(await decideJobAction(input)).toEqual({ status: 'saved' });
    expect(saveDecision).toHaveBeenCalledWith(client, 'user-1', input);
  });

  it('fails without a session and saves nothing', async () => {
    getClaims.mockResolvedValue({ data: null });
    expect(await decideJobAction({})).toEqual({ status: 'failed' });
    expect(saveDecision).not.toHaveBeenCalled();
  });
});

describe('clearJobDecisionAction', () => {
  it('clears as the session user', async () => {
    expect(await clearJobDecisionAction('j')).toEqual({ status: 'saved' });
    expect(clearDecision).toHaveBeenCalledWith(client, 'j');
  });

  it('fails without a session and clears nothing', async () => {
    getClaims.mockResolvedValue({ data: null });
    expect(await clearJobDecisionAction('j')).toEqual({ status: 'failed' });
    expect(clearDecision).not.toHaveBeenCalled();
  });
});

describe('loadHandOptionsAction', () => {
  it('returns the options of a user with a connected Gmail, with the sending facts', async () => {
    expect(await loadHandOptionsAction('j')).toEqual({
      addresses: ['jobs@acme.test'],
      sendingOn: true,
      paused: false,
      pausedReason: null,
      missing: [],
      from: 'me@gmail.test',
    });
    expect(loadHandOptions).toHaveBeenCalledWith(client, 'j');
  });

  it('passes the kill switch, a pause and the missing values on (the dialog words them)', async () => {
    loadSendingStatus.mockResolvedValue(
      sendingStatus({
        sendingOn: false,
        paused: true,
        pausedReason: 'user',
        missing: ['linkedin'],
      }),
    );
    expect(await loadHandOptionsAction('j')).toMatchObject({
      sendingOn: false,
      paused: true,
      pausedReason: 'user',
      missing: ['linkedin'],
    });
  });

  it.each(['none', 'expired', 'revoked'])(
    'is null when Gmail is %s, without asking the database',
    async (status) => {
      loadSendingStatus.mockResolvedValue(
        sendingStatus({ gmail: { status, address: null } }),
      );
      expect(await loadHandOptionsAction('j')).toBeNull();
      expect(loadHandOptions).not.toHaveBeenCalled();
    },
  );

  it('is null when the sending status cannot be read', async () => {
    loadSendingStatus.mockResolvedValue(null);
    expect(await loadHandOptionsAction('j')).toBeNull();
  });

  it('is null with no address in the post, or without a session', async () => {
    loadHandOptions.mockResolvedValue({ addresses: [] });
    expect(await loadHandOptionsAction('j')).toBeNull();
    getClaims.mockResolvedValue({ data: null });
    expect(await loadHandOptionsAction('j')).toBeNull();
  });
});

describe('handSendAction and cancelHandSendAction', () => {
  it('sends as the session user', async () => {
    const input = { jobId: 'j' };
    expect(await handSendAction(input)).toEqual({
      ok: true,
      id: 'e1',
      dueAt: 'x',
    });
    expect(handSend).toHaveBeenCalledWith(client, input, expect.any(Function));
    mailServerOf.mockResolvedValue('no');
    const check = handSend.mock.calls[0][2] as (a: string) => Promise<string>;
    expect(await check('a@b.test')).toBe('no');
    expect(mailServerOf).toHaveBeenCalledWith('a@b.test');
  });

  it('refuses without a session and sends nothing', async () => {
    getClaims.mockResolvedValue({ data: null });
    expect(await handSendAction({})).toEqual({ ok: false, reason: 'failed' });
    expect(await cancelHandSendAction('e1')).toBe('failed');
    expect(handSend).not.toHaveBeenCalled();
    expect(cancelHandSend).not.toHaveBeenCalled();
  });

  it('cancels as the session user, telling too late from a failed call', async () => {
    expect(await cancelHandSendAction('e1')).toBe('cancelled');
    expect(cancelHandSend).toHaveBeenCalledWith(client, 'e1');
    cancelHandSend.mockResolvedValue('too_late');
    expect(await cancelHandSendAction('e1')).toBe('too_late');
    cancelHandSend.mockResolvedValue('failed');
    expect(await cancelHandSendAction('e1')).toBe('failed');
  });
});
