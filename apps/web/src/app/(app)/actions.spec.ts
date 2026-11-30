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

beforeEach(() => {
  vi.clearAllMocks();
  getClaims.mockResolvedValue({ data: { claims: { sub: 'user-1' } } });
  saveReview.mockResolvedValue({ status: 'saved' });
  saveReport.mockResolvedValue({ status: 'saved' });
  saveDecision.mockResolvedValue({ status: 'saved' });
  clearDecision.mockResolvedValue({ status: 'saved' });
  loadSendingStatus.mockResolvedValue({ gmail: { status: 'connected' } });
  loadHandOptions.mockResolvedValue({ addresses: ['jobs@acme.test'] });
  handSend.mockResolvedValue({ ok: true, id: 'e1', dueAt: 'x' });
  cancelHandSend.mockResolvedValue(true);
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
  it('returns the options of a user with a connected Gmail', async () => {
    expect(await loadHandOptionsAction('j')).toEqual({
      addresses: ['jobs@acme.test'],
    });
    expect(loadHandOptions).toHaveBeenCalledWith(client, 'j');
  });

  it.each(['none', 'expired', 'revoked'])(
    'is null when Gmail is %s, without asking the database',
    async (status) => {
      loadSendingStatus.mockResolvedValue({ gmail: { status } });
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
    expect(handSend).toHaveBeenCalledWith(client, input);
  });

  it('refuses without a session and sends nothing', async () => {
    getClaims.mockResolvedValue({ data: null });
    expect(await handSendAction({})).toEqual({ ok: false, reason: 'failed' });
    expect(await cancelHandSendAction('e1')).toBe(false);
    expect(handSend).not.toHaveBeenCalled();
    expect(cancelHandSend).not.toHaveBeenCalled();
  });

  it('cancels as the session user', async () => {
    expect(await cancelHandSendAction('e1')).toBe(true);
    cancelHandSend.mockResolvedValue(false);
    expect(await cancelHandSendAction('e1')).toBe(false);
  });
});
