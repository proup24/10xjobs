import { Logger } from '@nestjs/common';
import type { ClaimedRequest } from 'src/modules/matcher';
import { MatchRequestsPoller } from '../match-requests.poller';

const line = (id: string) => ({ id }) as ClaimedRequest;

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
    // No timer runs here: every line is taken in the first tick.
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

  it('a tick never overlaps the last one', async () => {
    const { poller, ready, claim, running, end } = setup(['slow']);
    poller.start();
    await settle();
    const claims = claim.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(claim).toHaveBeenCalledTimes(claims);
    ready.push('next');
    await end('slow');
    expect(running()).toEqual(['next']);
    await end('next');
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

  it('a failing run is logged and ends the tick, once the others end', async () => {
    const { poller, claim, running, end } = setup(['a', 'b', 'c', 'd']);
    poller.start();
    await settle();
    await end('a', new Error('secret'));
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).not.toContain('secret');
    await end('b');
    await end('c');
    expect(claim).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(5_000);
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

  it('stop between two ticks ends the timer', async () => {
    const { poller, claim } = setup();
    poller.start();
    await settle();
    await poller.stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(claim).toHaveBeenCalledTimes(1);
  });
});
