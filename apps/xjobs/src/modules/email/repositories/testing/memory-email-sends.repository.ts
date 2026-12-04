import type { Template } from '@xjobs/email';
import { EMAIL_CONFIG } from '../../config/email.config';
import type { DraftQuestion } from '../../writer/check-draft';
import type { DraftSlots } from '../../writer/slots';
import {
  type Claim,
  type DraftInput,
  EmailSendsRepository,
  type HoldReason,
  type RuntimeState,
  type SendInput,
  type SentContent,
  type TranslationInput,
} from '../email-sends.repository';

/** The send input fields a test sets on a row; the rest come from the row. */
export type MemoryInput = Omit<
  SendInput,
  'id' | 'userId' | 'source' | 'attempts' | 'firstDueAt' | 'draft'
>;

export interface MemoryTemplate {
  userId: string;
  profileId: string | null;
  language: string;
  template: Template;
  translated: boolean;
}

export interface MemoryRow {
  id: string;
  userId: string;
  source: 'auto' | 'hand';
  status:
    | 'pending'
    | 'sending'
    | 'sent'
    | 'failed'
    | 'cancelled'
    | 'skipped'
    | 'held';
  attempts: number;
  dueAt: Date;
  createdAt: Date;
  claimedAt: Date | null;
  reason: string | null;
  lastError: string | null;
  maybeSent: boolean;
  sent: SentContent | null;
  /** How many times holdNoGmail ran on it. */
  heldNoGmail: number;
  input: MemoryInput;
  /** email_record_draft's language and slots; null until drafted (always for a hand row). */
  draft: { language: string; slots: DraftSlots } | null;
  draftAttempts: number;
  questions: DraftQuestion[];
  /** What loadForDraft returns for the row; null models a blocked row (post_email_block). */
  draftInput: Omit<DraftInput, 'id' | 'userId'> | null;
}

export interface MemoryConnection {
  status: 'connected' | 'revoked';
  expiresAt: Date | null;
  sendingSince: Date | null;
}

/**
 * In-memory fake. The claim keeps the SQL's order for what it models (not pending or not due,
 * busy, kill switch, sending); a test sets `nextClaim` for the rule outcomes it doesn't model.
 */
export class MemoryEmailSendsRepository extends EmailSendsRepository {
  readonly rows = new Map<string, MemoryRow>();
  readonly connections = new Map<string, MemoryConnection>();
  readonly templates: MemoryTemplate[] = [];
  runtime = {
    sendingOn: false,
    gatePromptHash: null as string | null,
    gateSchemaVersion: null as number | null,
    gateModel: null as string | null,
    firstOnAt: null as Date | null,
  };
  /** The next claim's answer for an existing row, instead of the modeled rules. */
  nextClaim: { result: Claim['result']; reason: string | null } | null = null;
  /** Thrown by the next recordSent, which then writes nothing. */
  failRecordSent: Error | null = null;
  loadReturnsNull = false;
  /** Thrown by the next call of that write, which then writes nothing. */
  failNext: Partial<
    Record<'recordFailure' | 'holdNoGmail' | 'recordEngineRetry', Error>
  > = {};
  /** Every claim, load and write, in order. */
  readonly calls: string[] = [];

  private throwIfFailing(
    name: 'recordFailure' | 'holdNoGmail' | 'recordEngineRetry',
  ): void {
    const error = this.failNext[name];
    if (!error) return;
    delete this.failNext[name];
    throw error;
  }

  constructor(private readonly now: () => Date = () => new Date()) {
    super();
  }

  add(
    row: Pick<MemoryRow, 'id' | 'userId' | 'source' | 'dueAt' | 'createdAt'> &
      Partial<Pick<MemoryRow, 'draft' | 'draftInput'>> & {
        input: MemoryInput;
      },
  ): void {
    this.rows.set(row.id, {
      status: 'pending',
      attempts: 0,
      claimedAt: null,
      reason: null,
      lastError: null,
      maybeSent: false,
      sent: null,
      heldNoGmail: 0,
      draft: null,
      draftAttempts: 0,
      questions: [],
      draftInput: null,
      ...row,
    });
  }

  async claim(id: string, sendingOn: boolean): Promise<Claim> {
    this.calls.push('claim');
    const r = this.rows.get(id);
    if (!r) return { result: 'none', reason: null, userId: null };
    const now = this.now();
    const answer = (result: Claim['result'], reason: string | null = null) => ({
      result,
      reason,
      userId: r.userId,
    });
    if (r.status !== 'pending' || r.dueAt > now) return answer('none');
    if (
      [...this.rows.values()].some(
        (o) => o.userId === r.userId && o.status === 'sending' && o.id !== id,
      )
    )
      return answer('busy');
    const forced = this.nextClaim;
    this.nextClaim = null;
    if (forced?.result === 'skipped') {
      r.status = 'skipped';
      r.reason = forced.reason;
      return answer('skipped', forced.reason);
    }
    if (forced && forced.result !== 'sending')
      return answer(forced.result, forced.reason);
    // As email_claim: with the kill switch off a hand row is skipped (never held), an
    // automatic row held.
    if (!sendingOn && r.source === 'hand') {
      r.status = 'skipped';
      r.reason = 'sending_off';
      return answer('skipped', 'sending_off');
    }
    if (!sendingOn) {
      r.dueAt = new Date(now.getTime() + 60_000);
      return answer('held', 'sending_off');
    }
    // As email_claim step 4b: an automatic row with no draft is refused, nothing written.
    if (r.source === 'auto' && r.draft === null)
      return answer('held', 'not_drafted');
    r.status = 'sending';
    r.attempts += 1;
    r.claimedAt = now;
    return answer('sending');
  }

  private pendingAuto(id: string): MemoryRow | null {
    const r = this.rows.get(id);
    return r && r.status === 'pending' && r.source === 'auto' ? r : null;
  }

  private dueAuto(id: string): MemoryRow | null {
    const r = this.pendingAuto(id);
    return r && r.dueAt <= this.now() ? r : null;
  }

  async needsDraft(id: string): Promise<boolean> {
    this.calls.push('needsDraft');
    return this.dueAuto(id)?.draft === null;
  }

  async loadForDraft(id: string): Promise<DraftInput | null> {
    this.calls.push('loadForDraft');
    const r = this.dueAuto(id);
    if (!r || r.draft !== null || !r.draftInput) return null;
    return {
      ...structuredClone(r.draftInput),
      id: r.id,
      userId: r.userId,
    };
  }

  async loadForTranslation(id: string): Promise<TranslationInput | null> {
    this.calls.push('loadForTranslation');
    const r = this.dueAuto(id);
    if (!r?.draft) return null;
    return {
      id: r.id,
      userId: r.userId,
      language: r.draft.language,
      profileId: r.input.profileId,
      otherLanguages: r.input.otherLanguages,
      template: { ...r.input.template },
      templateFromProfile: r.input.templateFromProfile,
    };
  }

  async recordDraft(
    id: string,
    language: string,
    slots: DraftSlots,
    questions: DraftQuestion[],
    hold: HoldReason | null = null,
  ): Promise<void> {
    this.calls.push(hold ? `recordDraft:${hold}` : 'recordDraft');
    const r = this.pendingAuto(id);
    if (!r) return;
    r.draft = { language, slots: structuredClone(slots) };
    r.questions = structuredClone(questions);
    if (hold) {
      r.status = 'held';
      r.reason = hold;
      r.claimedAt = null;
    }
  }

  async deferDraft(id: string, error: string): Promise<number> {
    this.calls.push('deferDraft');
    const r = this.pendingAuto(id);
    if (!r) return 0;
    r.draftAttempts += 1;
    r.dueAt = new Date(this.now().getTime() + 5 * 60_000);
    r.lastError = error.slice(0, 200);
    return r.draftAttempts;
  }

  async delayDraft(id: string, error: string): Promise<void> {
    this.calls.push('delayDraft');
    const r = this.pendingAuto(id);
    if (!r) return;
    r.dueAt = new Date(this.now().getTime() + 5 * 60_000);
    r.lastError = error.slice(0, 200);
  }

  async recordHeld(id: string, reason: HoldReason): Promise<void> {
    this.calls.push(`recordHeld:${reason}`);
    const r = this.rows.get(id);
    if (!r || r.source !== 'auto') return;
    if (r.status !== 'pending' && r.status !== 'sending') return;
    r.status = 'held';
    r.reason = reason;
    r.claimedAt = null;
  }

  async recordSkipped(id: string, reason: 'no_mail_server'): Promise<void> {
    this.calls.push(`recordSkipped:${reason}`);
    const r = this.rows.get(id);
    if (!r || r.source !== 'hand' || r.status !== 'sending') return;
    r.status = 'skipped';
    r.reason = reason;
    r.claimedAt = null;
  }

  async findTemplate(
    userId: string,
    profileId: string | null,
    language: string,
  ): Promise<{ template: Template; language: string } | null> {
    this.calls.push('findTemplate');
    const of = (p: string | null) =>
      this.templates.find(
        (t) =>
          t.userId === userId && t.profileId === p && t.language === language,
      );
    const t = (profileId ? of(profileId) : undefined) ?? of(null);
    return t ? { template: { ...t.template }, language } : null;
  }

  async saveTranslation(
    userId: string,
    profileId: string | null,
    language: string,
    template: Template,
  ): Promise<void> {
    this.calls.push('saveTranslation');
    if (
      this.templates.some(
        (t) =>
          t.userId === userId &&
          t.profileId === profileId &&
          t.language === language,
      )
    )
      return;
    this.templates.push({
      userId,
      profileId,
      language,
      template: { ...template },
      translated: true,
    });
  }

  async loadForSend(id: string): Promise<SendInput | null> {
    this.calls.push('loadForSend');
    const r = this.rows.get(id);
    if (!r || r.status !== 'sending' || this.loadReturnsNull) return null;
    return {
      ...structuredClone(r.input),
      id: r.id,
      userId: r.userId,
      source: r.source,
      attempts: r.attempts,
      firstDueAt: r.createdAt,
      draft: r.draft ? structuredClone(r.draft) : null,
    };
  }

  async recordSent(id: string, sent: SentContent): Promise<void> {
    this.calls.push('recordSent');
    if (this.failRecordSent) {
      const error = this.failRecordSent;
      this.failRecordSent = null;
      throw error;
    }
    const r = this.rows.get(id);
    if (
      !r ||
      !(r.status === 'sending' || (r.status === 'failed' && r.maybeSent))
    )
      return;
    r.status = 'sent';
    r.sent = sent;
    r.maybeSent = false;
    r.lastError = null;
  }

  async recordFailure(
    id: string,
    error: string,
    retryAt: Date | null,
  ): Promise<void> {
    this.calls.push('recordFailure');
    this.throwIfFailing('recordFailure');
    const r = this.rows.get(id);
    if (!r || r.status !== 'sending') return;
    r.lastError = error.slice(0, 200);
    if (retryAt) {
      r.status = 'pending';
      r.dueAt = retryAt;
    } else {
      r.status = 'failed';
    }
  }

  async recordEngineRetry(id: string, error: string): Promise<void> {
    this.calls.push('recordEngineRetry');
    this.throwIfFailing('recordEngineRetry');
    const r = this.rows.get(id);
    if (!r || r.status !== 'sending') return;
    r.status = 'pending';
    r.attempts = Math.max(r.attempts - 1, 0);
    r.dueAt = new Date(this.now().getTime() + 60_000);
    r.lastError = error.slice(0, 200);
    r.claimedAt = null;
  }

  async holdNoGmail(id: string): Promise<void> {
    this.calls.push('holdNoGmail');
    this.throwIfFailing('holdNoGmail');
    const r = this.rows.get(id);
    if (!r || r.status !== 'sending') return;
    r.status = 'pending';
    r.attempts = Math.max(r.attempts - 1, 0);
    r.dueAt = new Date(this.now().getTime() + 60_000);
    r.heldNoGmail += 1;
  }

  async recoverStuck(): Promise<number> {
    const cutoff = this.now().getTime() - EMAIL_CONFIG.stuckSendingMs;
    let n = 0;
    for (const r of this.rows.values()) {
      if (r.status !== 'sending' || !r.claimedAt) continue;
      if (r.claimedAt.getTime() >= cutoff) continue;
      r.status = 'failed';
      r.maybeSent = true;
      r.lastError = 'may have been sent, check Gmail';
      n += 1;
    }
    return n;
  }

  async sweepEnqueue(): Promise<number> {
    return 0;
  }

  async sweepSettle(): Promise<number> {
    return 0;
  }

  async listDue(limit: number): Promise<string[]> {
    const now = this.now();
    const heads = new Map<string, MemoryRow>();
    for (const r of this.rows.values()) {
      if (r.status !== 'pending' || r.dueAt > now) continue;
      const h = heads.get(r.userId);
      if (!h || r.dueAt < h.dueAt || (+r.dueAt === +h.dueAt && r.id < h.id))
        heads.set(r.userId, r);
    }
    return [...heads.values()]
      .sort((a, b) => +a.dueAt - +b.dueAt || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map((r) => r.id);
  }

  async nextDue(userId: string): Promise<string | null> {
    const now = this.now();
    const due = [...this.rows.values()]
      .filter(
        (r) => r.userId === userId && r.status === 'pending' && r.dueAt <= now,
      )
      .sort((a, b) => +a.dueAt - +b.dueAt || a.id.localeCompare(b.id));
    return due[0]?.id ?? null;
  }

  async syncRuntime(state: RuntimeState): Promise<void> {
    const now = this.now();
    if (!state.on) {
      this.runtime.sendingOn = false;
      return;
    }
    this.runtime = {
      sendingOn: true,
      gatePromptHash: state.gate.promptHash,
      gateSchemaVersion: state.gate.schemaVersion,
      gateModel: state.gate.model,
      firstOnAt: this.runtime.firstOnAt ?? now,
    };
    for (const c of this.connections.values())
      if (
        c.sendingSince === null &&
        c.status === 'connected' &&
        (c.expiresAt === null || c.expiresAt > now)
      )
        c.sendingSince = now;
  }
}
