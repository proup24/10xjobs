import { Logger } from '@nestjs/common';
import type { MatchOutcome } from 'src/modules/matcher';

/** What the matcher needs of the webhook queue. */
export type WebhookEnqueuer = { enqueue(deliveryId: string): Promise<void> };

/** What the matcher needs of the email queue. */
export type EmailEnqueuer = { enqueue(emailId: string): Promise<void> };

const logger = new Logger('MatchProcessor');

/** Gives a decision's new webhook deliveries and emails to their queues. Never throws. */
export async function handOn(
  outcome: MatchOutcome,
  deps: { webhooks: WebhookEnqueuer; emails: EmailEnqueuer },
): Promise<void> {
  if (outcome.status !== 'matched') return;
  for (const id of outcome.deliveryIds) {
    // The delivery row is stored; the webhook sweeper picks it up if this enqueue fails.
    try {
      await deps.webhooks.enqueue(id);
    } catch (error) {
      logger.warn(
        `Webhook delivery ${id} was not enqueued: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  for (const id of outcome.emailIds) {
    // The email row is stored; the email sweeper picks it up if this enqueue fails.
    try {
      await deps.emails.enqueue(id);
    } catch {
      logger.warn(`Email ${id} was not enqueued; the sweep covers it`);
    }
  }
}
