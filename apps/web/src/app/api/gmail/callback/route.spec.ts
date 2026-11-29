// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const gmailFinish = vi.hoisted(() => vi.fn());
vi.mock('@/lib/engine/server', () => ({
  engineClient: async () => ({ gmailFinish }),
}));

const getClaims = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({ auth: { getClaims } }),
}));

const CODE = '4/0AQSTgQsecret-code';
const STATE = 'sealed.state.value';
const STATUS = {
  status: 'connected',
  address: 'me@gmail.com',
  connectedAt: '2026-11-29T10:00:00Z',
  expiresAt: '2026-12-06T10:00:00Z',
};

function call(query: string) {
  return GET(new Request(`http://localhost:3000/api/gmail/callback?${query}`));
}

const QUERY = `code=${encodeURIComponent(CODE)}&state=${encodeURIComponent(STATE)}&scope=x`;

let logs: unknown[][];

beforeEach(() => {
  vi.clearAllMocks();
  getClaims.mockResolvedValue({ data: { claims: { sub: 'user-1' } } });
  gmailFinish.mockResolvedValue({ kind: 'ok', data: STATUS });
  logs = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...a) => {
      logs.push(a);
    });
});
afterEach(() => {
  vi.restoreAllMocks();
});

function expectRedirect(res: Response, location: string) {
  expect(res.status).toBe(303);
  const loc = res.headers.get('location') ?? '';
  expect(loc).toBe(location);
  expect(loc).not.toContain(CODE);
  expect(loc).not.toContain(STATE);
  const logged = JSON.stringify(logs);
  expect(logged).not.toContain(CODE);
  expect(logged).not.toContain(STATE);
}

describe('GET /api/gmail/callback', () => {
  it('sends a signed-out user to sign in, without calling the engine', async () => {
    getClaims.mockResolvedValue({ data: null });
    expectRedirect(await call(QUERY), '/sign-in');
    expect(gmailFinish).not.toHaveBeenCalled();
  });

  it('relays the code and state, then lands on connected', async () => {
    expectRedirect(await call(QUERY), '/preferences/sending?gmail=connected');
    expect(gmailFinish).toHaveBeenCalledWith({ code: CODE, state: STATE });
  });

  it("Google's error lands on cancelled without calling the engine", async () => {
    expectRedirect(
      await call(`error=access_denied&state=${STATE}`),
      '/preferences/sending?gmail=cancelled',
    );
    expect(gmailFinish).not.toHaveBeenCalled();
  });

  it('a missing code or state is refused without calling the engine', async () => {
    expectRedirect(
      await call(`state=${STATE}`),
      '/preferences/sending?gmail=state_invalid',
    );
    expectRedirect(
      await call(`code=${CODE}`),
      '/preferences/sending?gmail=state_invalid',
    );
    expect(gmailFinish).not.toHaveBeenCalled();
  });

  it.each([
    'send_not_granted',
    'no_refresh_token',
    'no_email',
    'google_refused',
    'state_invalid',
  ])("the engine's refusal %s lands on its own notice", async (message) => {
    gmailFinish.mockResolvedValue({ kind: 'invalid', message });
    expectRedirect(await call(QUERY), `/preferences/sending?gmail=${message}`);
  });

  it('an unexpected refusal message lands on the generic one', async () => {
    gmailFinish.mockResolvedValue({
      kind: 'invalid',
      message: `bad ${CODE} <script>`,
    });
    expectRedirect(
      await call(QUERY),
      '/preferences/sending?gmail=google_refused',
    );
  });

  it('an unavailable or throwing engine lands on unavailable', async () => {
    gmailFinish.mockResolvedValue({ kind: 'unavailable' });
    expectRedirect(await call(QUERY), '/preferences/sending?gmail=unavailable');
    gmailFinish.mockRejectedValue(new Error(`boom ${CODE} ${STATE}`));
    expectRedirect(await call(QUERY), '/preferences/sending?gmail=unavailable');
  });

  it('an engine that refuses the session sends the user to sign in', async () => {
    gmailFinish.mockResolvedValue({ kind: 'unauthorized' });
    expectRedirect(await call(QUERY), '/sign-in');
  });
});
