import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  buildMatchPayload,
  buildTestPayload,
  type WebhookPayloadV1,
} from '../payload/build';
import {
  type ClaimedDelivery,
  type DeliveryTarget,
  WebhooksRepository,
} from '../repositories/webhooks.repository';
import { send, type SendInput } from '../sender/send';

/** What the delivery step reads from the environment. */
export interface WebhookSettings {
  /** `WEB_APP_URL`, for the payload's links; null when unset. */
  webAppUrl: string | null;
}
export const WEBHOOK_SETTINGS = Symbol('WEBHOOK_SETTINGS');
/** The POST itself; `send` unless a test replaces it. */
export const WEBHOOK_SENDER = Symbol('WEBHOOK_SENDER');
/** The clock; `new Date()` unless a test replaces it. */
export const WEBHOOK_CLOCK = Symbol('WEBHOOK_CLOCK');

/**
 * `delivered`, `retry` (pending again on its backoff) and `failed` (gave up) follow a send.
 * Nothing was sent for the rest: `skipped` (the webhook is off or gone, or the match was
 * deleted or is no longer qualified), `busy` (another row of the webhook is sending), `held`
 * (the webhook is failing and this match row waits behind its oldest one), `gone` (the row is
 * gone, not pending or not due).
 */
export type DeliveryResult =
  | 'delivered'
  | 'retry'
  | 'failed'
  | 'skipped'
  | 'busy'
  | 'held'
  | 'gone';

export interface DeliveryOutcome {
  result: DeliveryResult;
  /** The webhook whose next due row may go now; null when nothing was sent or skipped. */
  webhookId: string | null;
}

/** Only the host is logged: a webhook URL's path and query may carry tokens. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'invalid url';
  }
}

/** The event header: the stored body's own event (`post.applied`), else `match.qualified`. */
function eventOf(kind: 'match' | 'test', payload: unknown): SendInput['event'] {
  if (kind === 'test') return 'test';
  const event = (payload as { event?: unknown } | null)?.event;
  return event === 'post.applied' ? 'post.applied' : 'match.qualified';
}

/** Sends one webhook delivery and records the outcome on its row. */
@Injectable()
export class DeliveryService {
  private readonly logger = new Logger(DeliveryService.name);

  constructor(
    private readonly repo: WebhooksRepository,
    @Inject(WEBHOOK_SETTINGS) private readonly settings: WebhookSettings,
    @Optional() @Inject(WEBHOOK_SENDER) private readonly sender = send,
    @Optional()
    @Inject(WEBHOOK_CLOCK)
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Claims, sends and records one delivery. `webhookId` is set when this call ended a send or
   * skipped the row, so the caller can queue that webhook's next due row; null otherwise.
   * It never throws after the claim: an engine error gives the attempt back (see `release`).
   */
  async deliver(deliveryId: string): Promise<DeliveryOutcome> {
    const claim = await this.repo.claim(deliveryId, this.now());
    if (claim === null) return { result: 'gone', webhookId: null };
    if (claim === 'busy' || claim === 'held')
      return { result: claim, webhookId: null };
    if ('skipped' in claim)
      return { result: 'skipped', webhookId: claim.webhookId };
    const { delivery, webhook } = claim;
    try {
      const result = await this.sendClaimed(delivery, webhook);
      return { result, webhookId: result === 'gone' ? null : webhook.id };
    } catch (error) {
      this.logger.warn(
        `Webhook delivery ${delivery.id} to ${hostOf(webhook.url)} broke in the engine, retrying later: ${error instanceof Error ? error.message : String(error)}`,
      );
      try {
        await this.repo.release(delivery.id, this.now());
      } catch {
        // The row stays `sending`; the sweep returns it after `stuckSendingMs`.
      }
      return { result: 'retry', webhookId: webhook.id };
    }
  }

  private async sendClaimed(
    delivery: ClaimedDelivery,
    webhook: DeliveryTarget,
  ): Promise<DeliveryResult> {
    let payload = delivery.payload;
    if (payload === null) {
      const built = await this.build(delivery);
      // The match was deleted, or is no longer qualified, before the first attempt: nothing
      // to send.
      if ('skip' in built) {
        await this.repo.skip(delivery.id, built.skip, this.now());
        return 'skipped';
      }
      // Send what was stored, so every attempt sends the same bytes.
      payload = await this.repo.savePayload(delivery.id, built, this.now());
      if (payload === null) return 'gone';
    }

    const result = await this.sender({
      url: webhook.url,
      body: JSON.stringify(payload),
      secret: webhook.secret,
      deliveryId: delivery.id,
      event: eventOf(delivery.kind, payload),
      now: this.now(),
    });
    if (result.ok) {
      await this.repo.recordSuccess(delivery.id, result.status, this.now());
      return 'delivered';
    }
    const record = await this.repo.recordFailure(
      delivery.id,
      result,
      this.now(),
    );
    if (record.outcome === 'gone') return 'gone';
    this.logger.warn(
      `Webhook delivery ${delivery.id} to ${hostOf(webhook.url)} failed on attempt ${delivery.attempts}: ${result.error}` +
        (record.outcome === 'failed' ? '; giving up' : '') +
        (record.disabled ? `; webhook ${webhook.id} turned off` : ''),
    );
    return record.outcome;
  }

  /** The body for the row's first attempt, or why the row is skipped instead. */
  private async build(
    delivery: ClaimedDelivery,
  ): Promise<WebhookPayloadV1 | { skip: string }> {
    const ctx = {
      deliveryId: delivery.id,
      createdAt: delivery.createdAt,
      webAppUrl: this.settings.webAppUrl,
    };
    if (delivery.kind === 'test') {
      const [sample, labels] = await Promise.all([
        this.repo.latestQualifiedForUser(delivery.userId),
        this.repo.loadLabels(),
      ]);
      return buildTestPayload(sample, labels, ctx);
    }
    const loaded = await this.repo.loadPayloadInput(delivery.id);
    if (!loaded) return { skip: 'match deleted' };
    if ('skip' in loaded) return loaded;
    // A rematch during a backlog can turn a decision away; never send failing checks as
    // match.qualified. An approved review stays `review`, so its trigger skips this rule.
    // An emailed or not_emailed row reports the email, whatever the match is now.
    if (
      loaded.input.match?.trigger === 'decision' &&
      loaded.outcome !== 'qualified'
    )
      return { skip: 'match no longer qualified' };
    return buildMatchPayload(loaded.input, await this.repo.loadLabels(), ctx);
  }
}
