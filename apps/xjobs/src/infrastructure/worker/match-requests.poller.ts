import { Logger } from '@nestjs/common';
import { MATCH_REQUESTS, type ClaimedRequest } from 'src/modules/matcher';
import { describeError } from 'src/utils';

/**
 * Reads `match_requests` every 5 s and runs its ready lines, a few at once, until none is
 * ready. The next read is timed from the end of the last, so two never overlap.
 */
export class MatchRequestsPoller {
  private readonly logger = new Logger(MatchRequestsPoller.name);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ticking: Promise<void> | undefined;
  private stopped = false;

  constructor(
    private readonly deps: {
      claim(): Promise<ClaimedRequest | null>;
      run(line: ClaimedRequest): Promise<unknown>;
    },
  ) {}

  /** Reads at once, then every 5 s. */
  start(): void {
    if (this.ticking || this.stopped) return;
    this.next();
  }

  /** Claims no more, and resolves when the running lines end. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.ticking;
  }

  private next(): void {
    this.ticking = this.tick().then(() => {
      if (this.stopped) return;
      this.timer = setTimeout(() => this.next(), MATCH_REQUESTS.everyMs);
    });
  }

  /** Never throws: a failure ends this tick, and the next one reads again. */
  private async tick(): Promise<void> {
    const running = new Set<Promise<void>>();
    let failed = false;
    const fail = (what: string, error: unknown) => {
      failed = true;
      this.logger.error(`${what} failed: ${describeError(error)}`);
    };
    for (;;) {
      // Filled again each time a line ends: an expanded line leaves many ready behind it.
      while (
        running.size < MATCH_REQUESTS.concurrency &&
        !failed &&
        !this.stopped
      ) {
        let line: ClaimedRequest | null = null;
        try {
          line = await this.deps.claim();
        } catch (error) {
          fail('Claiming a match request', error);
        }
        if (!line) break;
        // Run even when stopped or failed since: it is leased, and would wait for that to end.
        const run: Promise<void> = this.deps
          .run(line)
          .then(
            () => undefined,
            (error) => fail('Running a match request', error),
          )
          .finally(() => running.delete(run));
        running.add(run);
      }
      if (running.size === 0) return;
      await Promise.race(running);
    }
  }
}
