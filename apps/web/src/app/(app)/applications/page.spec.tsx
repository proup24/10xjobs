import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Page from './page';

vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

/** The server client's reads; every call is recorded. */
type Call = { fn: string; args?: Record<string, unknown>; filters: unknown[] };
const calls: Call[] = [];
const answers = vi.hoisted(() => ({
  fn: (() => []) as (c: { fn: string; filters: unknown[] }) => unknown,
}));
function builder(c: Call) {
  const b = {
    select: () => b,
    or: () => b,
    order: () => b,
    limit: () => b,
    eq: (col: string, v: unknown) => {
      c.filters.push(['eq', col, v]);
      return b;
    },
    in: (col: string, v: unknown) => {
      c.filters.push(['in', col, v]);
      return b;
    },
    maybeSingle: () => b,
    then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
      Promise.resolve()
        .then(() => {
          calls.push(c);
          return { data: answers.fn(c), error: null };
        })
        .then(ok, fail),
  };
  return b;
}
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({
    auth: { getClaims: async () => ({ data: { claims: { sub: 'u1' } } }) },
    rpc: (fn: string, args?: Record<string, unknown>) =>
      builder({ fn, args, filters: [] }),
    from: (fn: string) => builder({ fn, filters: [] }),
  }),
}));
const gmailStatus = vi.hoisted(() => vi.fn());
vi.mock('@/lib/engine/server', () => ({
  engineClient: async () => ({ gmailStatus }),
}));
vi.mock('../preferences/data', () => ({
  preferenceProfiles: async () => ({ items: [], labels: {} }),
  preferenceLists: async () => ({
    positions: [],
    seniorities: [],
    techs: [],
    countries: [],
    regions: [],
    cities: [],
    languages: [],
    currencies: [],
    contractTypes: [],
  }),
}));
const viewProps = vi.hoisted(() => ({ last: null as unknown }));
vi.mock('@/components/applications/applications-view', () => ({
  ApplicationsView: (p: unknown) => {
    viewProps.last = p;
    return null;
  },
}));
const hydrated = vi.hoisted(() => ({ state: null as unknown }));
vi.mock('@tanstack/react-query', async (orig) => ({
  ...(await orig<object>()),
  HydrationBoundary: ({
    state,
    children,
  }: {
    state: unknown;
    children: ReactNode;
  }) => {
    hydrated.state = state;
    return children;
  },
}));

const JOB = '11111111-1111-4111-8111-111111111111';
/** The open job is decided with `status`: its decision row and its row in that status. */
const decided =
  (status: string) => (c: { fn: string; filters: unknown[] }) =>
    c.fn === 'job_decisions'
      ? [{ status, decidedAt: 'T' }]
      : c.fn === 'job_decision_page' && c.filters.length > 0
        ? [{ jobId: JOB, status, decidedAt: 'T' }]
        : [];
const reads = (fn: string) => calls.filter((c) => c.fn === fn);
const keys = () =>
  (hydrated.state as { queries: { queryKey: unknown[] }[] }).queries.map(
    (q) => q.queryKey,
  );

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  answers.fn = () => [];
  gmailStatus.mockResolvedValue({
    kind: 'ok',
    data: { address: 'me@gmail.com' },
  });
});
afterEach(cleanup);

describe('Applications page', () => {
  it("prefetches only the URL's status page, the counts and the open job", async () => {
    answers.fn = decided('dismissed');
    render(
      await Page({
        searchParams: Promise.resolve({ status: 'dismissed', job: JOB }),
      }),
    );
    const pages = reads('job_decision_page').filter(
      (c) => c.filters.length === 0,
    );
    expect(pages).toHaveLength(1);
    expect(pages[0].args).toMatchObject({
      p_status: 'dismissed',
      p_limit: 20,
    });
    expect(reads('job_decision_counts')).toHaveLength(1);
    expect(reads('job_decision_list')).toHaveLength(0);
    expect(reads('match_details')).toHaveLength(1);
    expect(reads('match_details')[0].args).toMatchObject({
      p_job_id: JOB,
      p_seen_only: false,
    });
    expect(keys()).toEqual(
      expect.arrayContaining([
        ['apps', 'dismissed'],
        ['appCounts'],
        ['job', 'applications', JOB],
        ['blocked'],
      ]),
    );
    expect(keys()).toHaveLength(4);
  });

  it('reads no job without one, and hands the Gmail address to the view', async () => {
    render(await Page({ searchParams: Promise.resolve({}) }));
    expect(reads('match_details')).toHaveLength(0);
    expect(reads('job_decision_page')[0].args).toMatchObject({
      p_status: 'applied',
    });
    await expect(
      (viewProps.last as { gmailFrom: Promise<string | null> }).gmailFrom,
    ).resolves.toBe('me@gmail.com');
  });

  it('also reads the status the open job is listed under when the link names another', async () => {
    answers.fn = decided('expired');
    render(await Page({ searchParams: Promise.resolve({ job: JOB }) }));
    const statuses = reads('job_decision_page')
      .filter((c) => c.filters.length === 0)
      .map((c) => c.args?.p_status);
    expect(statuses).toEqual(['applied', 'expired']);
  });

  it('the list renders while the Gmail address is still loading', async () => {
    gmailStatus.mockReturnValue(new Promise(() => undefined));
    answers.fn = decided('applied');
    render(await Page({ searchParams: Promise.resolve({ job: JOB }) }));
    expect(keys()).toEqual(
      expect.arrayContaining([
        ['apps', 'applied'],
        ['appCounts'],
        ['job', 'applications', JOB],
      ]),
    );
    expect(viewProps.last).toMatchObject({ gmailFrom: expect.any(Promise) });
  });
});
