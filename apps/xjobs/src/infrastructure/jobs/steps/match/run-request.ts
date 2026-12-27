import { Logger } from '@nestjs/common';
import type {
  ClaimedRequest,
  MatcherService,
  MatchRequestsRepository,
} from 'src/modules/matcher';
import type { ProfileSearchSync } from 'src/modules/users';
import { describeError } from 'src/utils';
import { handOn, type EmailEnqueuer, type WebhookEnqueuer } from './hand-on';

const logger = new Logger('MatchRequests');

export interface RunRequestDeps {
  requests: Pick<MatchRequestsRepository, 'finish' | 'fail' | 'expand'>;
  service: Pick<MatcherService, 'matchJob'>;
  searches: Pick<ProfileSearchSync, 'applyOne'>;
  webhooks: WebhookEnqueuer;
  emails: EmailEnqueuer;
}

/** A line as the logs name it. */
export const requestName = (line: ClaimedRequest) =>
  `${line.kind} ${line.jobId ?? line.profileId ?? 'all'}`;

/** The code is what the log shows of it (`describeError`). */
const failure = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

/**
 * Does what a claimed line asks for, then ends the line. A run that throws is saved on the
 * line, to be tried again; this throws only when that cannot be saved, and then the lease
 * runs out.
 */
export async function runRequest(
  line: ClaimedRequest,
  deps: RunRequestDeps,
): Promise<'done' | 'requested_again' | 'retry' | 'failed'> {
  try {
    return await run(line, deps);
  } catch (error) {
    // Never the message: it may quote a posting or a profile.
    const text = `Match request ${requestName(line)} failed on attempt ${line.attempts}: ${describeError(error)}`;
    let result: Awaited<ReturnType<RunRequestDeps['requests']['fail']>>;
    try {
      result = await deps.requests.fail(
        line,
        error instanceof Error ? error.message : String(error),
      );
    } catch (unsaved) {
      logger.error(`${text}; the failure was not saved`);
      throw unsaved;
    }
    if (result === 'failed') logger.error(`${text}; it is not tried again`);
    else logger.warn(text);
    return result;
  }
}

async function run(
  line: ClaimedRequest,
  deps: RunRequestDeps,
): Promise<'done' | 'requested_again'> {
  switch (line.kind) {
    case 'job': {
      // The table's check gives a `job` line its job, and a `searches` line its profile.
      const outcome = await deps.service.matchJob(line.jobId as string, {
        force: line.force,
      });
      if (outcome.status === 'unreadable')
        throw failure('unreadable', 'the stored extraction cannot be read');
      await handOn(outcome, deps);
      break;
    }
    case 'profile':
    case 'all':
      // It finishes the line in its own transaction.
      await deps.requests.expand(line);
      return 'done';
    case 'searches':
      if (
        (await deps.searches.applyOne(line.profileId as string)) === 'skipped'
      )
        throw failure('skipped', 'the search swap was skipped');
      break;
  }
  return (await deps.requests.finish(line)) ? 'done' : 'requested_again';
}
