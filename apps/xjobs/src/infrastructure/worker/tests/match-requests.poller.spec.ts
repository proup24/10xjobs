import { Logger } from '@nestjs/common';
import { MATCH_REQUESTS, type ClaimedRequest } from 'src/modules/matcher';
import { MatchRequestsPoller } from '../match-requests.poller';

const line = (id: string) => ({ id, kind: 'job', jobId: id }) as ClaimedRequest;

/** Lets everything that is not waiting for a timer happen. */
const settle = () => vi.advanceTimersByTimeAsync(0);

/** A poller over a list of ready lines, whose runs end when the test says so. */
function setup(ready: string[] = []) {
  const ends = new Map<string, (error?: Error) => void>();
  const claim = vi.fn(async (): Promise<ClaimedRequest | null> => {
    const id = ready.shift();
    return id === undefined ? null : line(id);
  });
  const run = vi.fn(
    ({ id }: ClaimedRequest) =>
      new Promise<void>((resolve, reject) =>
        ends.set(id, (error) => {
          ends.delete(id);
          if (error) reject(error);
          else resolve();
        }),
      ),
  );
  const poller = new MatchRequestsPoller({ claim, run });
  const running = () => [...ends.keys()];
  const end = async (id: string, error?: Error) => {
    ends.get(id)!(error);
    await settle();
  };
  return { poller, claim, run, ready, running, end };
}

describe('MatchRequestsPoller', () => {
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.useFakeTimers();
    error = vi.spyOn(Logger.prototype, 'error').mockReturnValue(undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads every 5 s', async () => {
    const { poller, claim } = setup();
    poller.start();
    await settle();
    expect(claim).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(claim).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(claim).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(claim).toHaveBeenCalledTimes(3);
    await poller.stop();
  });

  it('keeps going until nothing is ready', async () => {
    const ready = Array.from({ length: 10 }, (_, i) => `l${i}`);
    const { poller, claim, run, running, end } = setup(ready);
    poller.start();
    await settle();
    // No timer runs here: every line is taken in the first read.
    while (running().length > 0) await end(running()[0]);
    expect(run).toHaveBeenCalledTimes(10);
    const claims = claim.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(claim).toHaveBeenCalledTimes(claims + 1);
    await poller.stop();
  });

  it('runs at most 3 at once', async () => {
    const { poller, claim, running, end } = setup(['a', 'b', 'c', 'd', 'e']);
    poller.start();
    await settle();
    expect(running()).toEqual(['a', 'b', 'c']);
    // A line is claimed only when it can run: its lease starts then.
    expect(claim).toHaveBeenCalledTimes(3);
    await end('b');
    expect(running()).toEqual(['a', 'c', 'd']);
    for (const id of ['a', 'c', 'd', 'e']) await end(id);
    await poller.stop();
  });

  it('runs 3 at once again when a line alone brings others', async () => {
    const { poller, ready, running, end } = setup(['profile']);
    poller.start();
    await settle();
    expect(running()).toEqual(['profile']);
    ready.push('a', 'b', 'c', 'd');
    await end('profile');
    expect(running()).toEqual(['a', 'b', 'c']);
    for (const id of ['a', 'b', 'c', 'd']) await end(id);
    await poller.stop();
  });

  it('a line that never ends does not stop the reading', async () => {
    const { poller, ready, claim, running, end } = setup(['hung']);
    poller.start();
    await settle();
    const claims = claim.mock.calls.length;
    await vi.advanceTimersByTimeAsync(4_999);
    expect(claim).toHaveBeenCalledTimes(claims);
    ready.push('a', 'b', 'c');
    await vi.advanceTimersByTimeAsync(1);
    expect(running()).toEqual(['hung', 'a', 'b']);
    // No slot is free, so nothing is claimed.
    const full = claim.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(claim).toHaveBeenCalledTimes(full);
    for (const id of ['a', 'b', 'c']) await end(id);
    expect(running()).toEqual(['hung']);
    ready.push('d');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(running()).toEqual(['hung', 'd']);
    for (const id of ['hung', 'd']) await end(id);
    await poller.stop();
  });

  it('never has two claims under way, and looks again when a line ended meanwhile', async () => {
    const { poller, claim, ready, running, end } = setup(['profile']);
    poller.start();
    await settle();
    let give!: (found: ClaimedRequest | null) => void;
    claim.mockReturnValueOnce(new Promise((resolve) => (give = resolve)));
    await vi.advanceTimersByTimeAsync(5_000);
    const claims = claim.mock.calls.length;
    // The slow claim saw nothing, but the line that ends now left others ready.
    ready.push('a', 'b');
    await end('profile');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(claim).toHaveBeenCalledTimes(claims);
    give(null);
    await settle();
    expect(running()).toEqual(['a', 'b']);
    for (const id of ['a', 'b']) await end(id);
    await poller.stop();
  });

  it('a failing claim is logged and read again 5 s later', async () => {
    const { poller, claim, run, ready, end } = setup();
    claim.mockRejectedValueOnce(
      Object.assign(new Error('secret host'), { code: 'ECONNREFUSED' }),
    );
    ready.push('a');
    poller.start();
    await settle();
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toContain('ECONNREFUSED');
    expect(String(error.mock.calls[0][0])).not.toContain('secret');
    await vi.advanceTimersByTimeAsync(4_999);
    expect(claim).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    await end('a');
    await poller.stop();
  });

  it('after a failing claim with a line still running, reads again 5 s later', async () => {
    const { poller, claim, ready, running, end } = setup();
    claim
      .mockResolvedValueOnce(line('hung'))
      .mockResolvedValueOnce(line('short'))
      .mockRejectedValueOnce(new Error('no database'));
    poller.start();
    await settle();
    expect(error).toHaveBeenCalledTimes(1);
    ready.push('a');
    // A line that ends does not bring the next read forward.
    await end('short');
    await vi.advanceTimersByTimeAsync(4_999);
    expect(claim).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(running()).toEqual(['hung', 'a']);
    for (const id of ['hung', 'a']) await end(id);
    await poller.stop();
  });

  it('a failing run is logged and stops the claiming until 5 s later', async () => {
    const { poller, claim, running, end } = setup(['a', 'b', 'c', 'd']);
    poller.start();
    await settle();
    // Counted from the failure, not from the last read.
    await vi.advanceTimersByTimeAsync(3_000);
    await end('a', new Error('secret'));
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).not.toContain('secret');
    await end('b');
    await end('c');
    await vi.advanceTimersByTimeAsync(4_999);
    expect(claim).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(running()).toEqual(['d']);
    await end('d');
    await poller.stop();
  });

  it('stop waits for the running lines and claims no more', async () => {
    const { poller, claim, running, end } = setup(['a', 'b', 'c', 'd']);
    poller.start();
    await settle();
    let stopped = false;
    const stopping = poller.stop().then(() => (stopped = true));
    await end('a');
    await end('b');
    expect(stopped).toBe(false);
    expect(running()).toEqual(['c']);
    await end('c');
    await stopping;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(claim).toHaveBeenCalledTimes(3);
  });

  it('stop runs the line whose claim was under way', async () => {
    const { poller, claim, running, end } = setup();
    let give!: (found: ClaimedRequest) => void;
    claim.mockReturnValueOnce(new Promise((resolve) => (give = resolve)));
    poller.start();
    const stopping = poller.stop();
    give(line('a'));
    await settle();
    // Left alone, it would wait for its lease to run out.
    expect(running()).toEqual(['a']);
    await end('a');
    await stopping;
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it('stop during a wait with a running line leaves no timer', async () => {
    const { poller, claim, end } = setup(['a']);
    poller.start();
    await settle();
    // The next read, and the limit of the run.
    expect(vi.getTimerCount()).toBe(2);
    const stopping = poller.stop();
    expect(vi.getTimerCount()).toBe(1);
    const claims = claim.mock.calls.length;
    // A failure sets the timer again, but not once stopped.
    await end('a', new Error('no database'));
    await stopping;
    expect(vi.getTimerCount()).toBe(0);
    expect(claim).toHaveBeenCalledTimes(claims);
  });

  it('a line that hangs and is offered again after its lease never stops the others', async () => {
    let attempts = 0;
    let leasedUntil = 0;
    const ready: string[] = [];
    const lateEnds: ((error: Error) => void)[] = [];
    const ran: string[] = [];
    const poller = new MatchRequestsPoller({
      claim: async () => {
        if (
          attempts < MATCH_REQUESTS.maxAttempts &&
          Date.now() >= leasedUntil
        ) {
          attempts += 1;
          leasedUntil = Date.now() + MATCH_REQUESTS.leaseMs;
          return line('hung');
        }
        const id = ready.shift();
        return id === undefined ? null : line(id);
      },
      run: ({ id }) => {
        if (id === 'hung')
          return new Promise((_, reject) => lateEnds.push(reject));
        ran.push(id);
        return Promise.resolve();
      },
    });
    poller.start();
    for (let minute = 0; minute < 30; minute++) {
      ready.push(`l${minute}`);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(ran).toHaveLength(minute + 1);
    }
    expect(attempts).toBe(5);
    expect(error).toHaveBeenCalledTimes(5);
    expect(String(error.mock.calls[0][0])).toContain('job hung');
    // Vitest fails the run on an unhandled rejection.
    for (const reject of lateEnds) reject(new Error('late'));
    await settle();
    expect(error).toHaveBeenCalledTimes(5);
    await poller.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a claim that never settles is given up after 30 s, and its late line is not run', async () => {
    const { poller, claim, ready, run, running, end } = setup();
    let give!: (found: ClaimedRequest) => void;
    claim.mockReturnValueOnce(new Promise((resolve) => (give = resolve)));
    poller.start();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(error).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(error).toHaveBeenCalledTimes(1);
    ready.push('a');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(running()).toEqual(['a']);
    give(line('late'));
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    await end('a');
    await poller.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop does not wait for a hung line longer than its lease', async () => {
    const { poller } = setup(['hung']);
    poller.start();
    await settle();
    let stopped = false;
    void poller.stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(MATCH_REQUESTS.leaseMs - 1);
    expect(stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(stopped).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop between two reads ends the timer', async () => {
    const { poller, claim } = setup();
    poller.start();
    await settle();
    await poller.stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(claim).toHaveBeenCalledTimes(1);
  });
});
