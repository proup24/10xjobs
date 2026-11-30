import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Page from './page';

vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: async () => ({
    auth: { getClaims: async () => ({ data: { claims: { sub: 'u1' } } }) },
    rpc,
  }),
}));
vi.mock('@/lib/applications/load', () => ({ loadDecisions: async () => [] }));
vi.mock('@/lib/engine/server', () => ({
  engineClient: async () => ({ gmailStatus: async () => ({}) }),
}));
vi.mock('@/lib/applications/emails', async (orig) => ({
  ...(await orig<object>()),
  loadEmailMarks: async () => new Map(),
  loadEmail: async () => null,
}));
vi.mock('@/lib/preferences/sending', async (orig) => ({
  ...(await orig<object>()),
  loadBlockedAddresses: async () => [],
}));
vi.mock('@/lib/matches/postings', () => ({ loadPostings: async () => null }));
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
vi.mock('@/components/applications/applications-view', () => ({
  ApplicationsView: () => null,
}));

const JOB = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockResolvedValue({ data: [], error: null });
});
afterEach(cleanup);

describe('Applications page', () => {
  it('reads the decided job with seenOnly false', async () => {
    render(await Page({ searchParams: Promise.resolve({ job: JOB }) }));
    expect(rpc).toHaveBeenCalledWith(
      'match_details',
      expect.objectContaining({ p_job_id: JOB, p_seen_only: false }),
    );
  });
});
