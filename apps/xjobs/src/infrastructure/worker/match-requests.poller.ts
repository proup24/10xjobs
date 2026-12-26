import { Logger } from '@nestjs/common';
import { requestName } from 'src/infrastructure/jobs/steps/match/run-request';
import { MATCH_REQUESTS, type ClaimedRequest } from 'src/modules/matcher';
import { describeError } from 'src/utils';

/** A claim is two short statements: one that takes this long will not end. */
const CLAIM_LIMIT_MS = 30_000;

/** Settles as `promise` does, or rejects after `ms`; what `promise` does later is ignored. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          // The code is what the log shows of it (`describeError`).
          () =>
            reject(
              Object.assign(new Error('timed out'), { code: 'TIMED_OUT' }),
            ),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs the ready lines of `match_requests`, a few at once. A read claims lines one after the
 * other until no slot is free or nothing is ready. It reads again when a line ends, and 5 s
 * after the last read whatever is still running. After a failure it waits those 5 s.
 *
 * A run is given up when its lease ends: the line is then offered again, and one that hangs
 * would take every slot in turn. Its 5 attempts end that.
 */
export class MatchRequestsPoller {
  private readonly logger = new Logger(MatchRequestsPoller.name);
  private readonly running = new Set<Promise<void>>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** A read is under way: there is never a second one. */
  private reading = false;
  private lastRead: Promise<void> | undefined;
  /** A line ended during the read, maybe after its last claim looked: look once more. */
  private lookAgain = false;
  /** Set by a failure, until the timer's next read. */
  private failed = false;
  private stopped = false;

  constructor(
    private readonly deps: {
      claim(): Promise<ClaimedRequest | null>;
      run(line: ClaimedRequest): Promise<unknown>;
    },
  ) {}

  /** Reads at once, then at least every 5 s. */
  start(): void {
    if (this.lastRead || this.stopped) return;
    this.read();
  }

  /**
   * Claims no more, and resolves when the running lines end. A line that hangs holds it up
   * until its run is given up: at most the length of a lease.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    // A claim under way may still bring a line.
    await this.lastRead;
    await Promise.all(this.running);
  }

  private read(): void {
    if (this.reading) {
      this.lookAgain = true;
      return;
    }
    clearTimeout(this.timer);
    // Set first: with no free slot, `claimAll` ends before it returns.
    this.reading = true;
    this.lastRead = this.claimAll();
  }

  /** Never throws. */
  private async claimAll(): Promise<void> {
    do {
      this.lookAgain = false;
      while (this.mayClaim()) {
        let line: ClaimedRequest | null = null;
        try {
          // A line it brings too late is not run: its lease runs out.
          line = await within(this.deps.claim(), CLAIM_LIMIT_MS);
        } catch (error) {
          this.fail('Claiming a match request', error);
        }
        if (!line) break;
        // Run even when stopped or failed since: it is leased, and would wait for that to end.
        const run: Promise<void> = this.run(line).then(() => {
          this.running.delete(run);
          if (!this.failed && !this.stopped) this.read();
        });
        this.running.add(run);
      }
    } while (this.lookAgain && this.mayClaim());
    this.reading = false;
    this.wait();
  }

  private mayClaim(): boolean {
    return (
      !this.stopped &&
      !this.failed &&
      this.running.size < MATCH_REQUESTS.concurrency
    );
  }

  /** Never throws. */
  private async run(line: ClaimedRequest): Promise<void> {
    try {
      await within(this.deps.run(line), MATCH_REQUESTS.leaseMs);
    } catch (error) {
      this.fail(`Running match request ${requestName(line)}`, error);
    }
  }

  private fail(what: string, error: unknown): void {
    this.logger.error(`${what} failed: ${describeError(error)}`);
    this.failed = true;
    // The read under way sets the timer when it ends.
    if (!this.reading) this.wait();
  }

  /** Sets the timer of the next read, 5 s from now. */
  private wait(): void {
    clearTimeout(this.timer);
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.failed = false;
      this.read();
    }, MATCH_REQUESTS.everyMs);
  }
}
