import { Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { z } from 'zod';
import {
  EMAIL_CONFIG,
  type EmailGateService,
  type EmailSendResult,
  type EmailSendService,
  type EmailSendsRepository,
} from 'src/modules/email';
import type { EmailEnqueuer } from '../match/processor';
import { EMAIL_SEND_JOB, EMAIL_SWEEP_JOB } from './queue.service';

const sendPayload = z.object({ emailId: z.string().min(1) });

const logger = new Logger('EmailProcessor');

/**
 * The outcomes after which the user's next due row goes right away (`skipped` includes a row
 * held for good by its draft or a send-time check, `retry` a draft to try again). Not after
 * `busy` (another row of the user is sending and will chain), `none` or `gone` (nothing ran),
 * or `uncertain` (the row stays `sending`, so the user's next claim would only be busy until
 * recovery).
 */
const CHAINS: ReadonlySet<EmailSendResult> = new Set([
  'sent',
  'retry',
  'failed',
  'skipped',
  'held',
]);

export interface EmailJobDeps {
  service: Pick<EmailSendService, 'send'>;
  gate: Pick<EmailGateService, 'sync'>;
  repo: Pick<
    EmailSendsRepository,
    'recoverStuck' | 'sweepSettle' | 'sweepEnqueue' | 'listDue' | 'nextDue'
  >;
  queue: EmailEnqueuer;
}

/** Runs one job of the `email` queue: an email to send, or a sweep. */
export async function processEmailJob(
  job: { name: string; data: unknown },
  deps: EmailJobDeps,
): Promise<unknown> {
  if (job.name === EMAIL_SEND_JOB) {
    const payload = sendPayload.safeParse(job.data);
    if (!payload.success)
      throw new UnrecoverableError('Invalid email send payload');
    const { emailId } = payload.data;
    const { result, userId } = await deps.service.send(emailId);
    // One send at a time per user: the row that just finished hands over to the next.
    if (userId && CHAINS.has(result)) await chain(userId, emailId, deps);
    return { emailId, result };
  }
  if (job.name === EMAIL_SWEEP_JOB) {
    const { limit } = EMAIL_CONFIG.sweep;
    // The kill switch first, so the rules below read this process's switch.
    await deps.gate.sync();
    const recovered = await deps.repo.recoverStuck();
    const settled = await deps.repo.sweepSettle();
    const created = await deps.repo.sweepEnqueue(limit);
    const due = await deps.repo.listDue(limit);
    for (const id of due) await deps.queue.enqueue(id);
    return { recovered, settled, created, enqueued: due.length };
  }
  throw new UnrecoverableError(`Unsupported job: ${job.name}`);
}

/** Queues the user's next due row; a failure only waits for the sweep. Logs ids only. */
async function chain(
  userId: string,
  emailId: string,
  deps: EmailJobDeps,
): Promise<void> {
  try {
    const next = await deps.repo.nextDue(userId);
    if (next && next !== emailId) await deps.queue.enqueue(next);
  } catch (error) {
    const kind = error instanceof Error ? error.name : typeof error;
    logger.warn(
      `Next email of user ${userId} after ${emailId} was not enqueued (${kind}); the sweep covers it`,
    );
  }
}
