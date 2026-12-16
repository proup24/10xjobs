import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { groupByJob } from '@/lib/matches/group';
import { MatchRowLink } from './match-row';
import { NOW, P1, P2, hoursAgo, matchRow } from './test-fixtures';

afterEach(cleanup);

const PROFILE_LABELS = {
  [P1]: 'Full-stack engineer',
  [P2]: 'Backend engineer',
};

function renderRow(
  rows = [matchRow()],
  opts: {
    showProfiles?: boolean;
    tierLabel?: string | null;
    techLabel?: (code: string) => string;
  } = {},
) {
  const [grouped] = groupByJob(rows);
  const job = { ...grouped, tierLabel: opts.tierLabel ?? null };
  render(
    <MatchRowLink
      job={job}
      href="/?job=J"
      selected={false}
      now={new Date(NOW)}
      showProfiles={opts.showProfiles ?? false}
      profileLabels={PROFILE_LABELS}
      techLabel={opts.techLabel}
    />,
  );
  return screen.getByRole('link');
}

describe('MatchRowLink', () => {
  it('shows "New" for a fresh exact job, with company, place, arrangement and age', () => {
    const link = renderRow();
    expect(within(link).getByText('New')).toBeTruthy();
    expect(within(link).queryByText('Viewed')).toBeNull();
    expect(
      within(link).getByText('Acme · Paris, France · Remote'),
    ).toBeTruthy();
    expect(within(link).getByText('LinkedIn · harvestapi')).toBeTruthy();
    expect(within(link).queryByText(/^Stack/)).toBeNull();
    expect(within(link).getByText('3 h ago')).toBeTruthy();
    expect(link.getAttribute('aria-current')).toBeNull();
  });

  it('shows the first fitting place and "+N places" for a job posted in several places', () => {
    const at = (id: string, location: string, postedAt: string) => ({
      rawItemId: id,
      channel: 'LINKEDIN_JOB_BOARD',
      location,
      postingUrl: `https://www.linkedin.com/jobs/view/${id}`,
      applyUrl: null,
      closed: false,
      postedAt,
      firstSeenAt: postedAt,
    });
    const link = renderRow([
      matchRow({
        location: 'United States',
        places: [
          at('us', 'United States', hoursAgo(500)),
          at('ca', 'Canada', hoursAgo(3)),
          at('mx', 'Mexico', hoursAgo(200)),
        ],
        fitSources: ['ca'],
      }),
    ]);
    expect(
      within(link).getByText('Acme · Canada +2 places · Remote'),
    ).toBeTruthy();
  });

  it('shows the location tier label of a tier 3 match, and none without one', () => {
    const label = 'US only, the form may ask for work authorization';
    expect(
      within(renderRow([matchRow()], { tierLabel: label })).getByText(label),
    ).toBeTruthy();
    cleanup();
    expect(within(renderRow()).queryByText(label)).toBeNull();
  });

  it('shows "Viewed" and no "New" once viewed', () => {
    const link = renderRow([matchRow({ viewedAt: hoursAgo(1) })]);
    expect(within(link).getByText('Viewed')).toBeTruthy();
    expect(within(link).queryByText('New')).toBeNull();
  });

  it('shows neither marker for an older job', () => {
    const link = renderRow([matchRow({ postedAt: hoursAgo(13) })]);
    expect(within(link).queryByText('New')).toBeNull();
    expect(within(link).queryByText('Viewed')).toBeNull();
  });

  it('shows a badge per matching profile in "All profiles"', () => {
    const link = renderRow(
      [matchRow({ profileId: P1 }), matchRow({ profileId: P2 })],
      { showProfiles: true },
    );
    expect(within(link).getByText('Full-stack engineer')).toBeTruthy();
    expect(within(link).getByText('Backend engineer')).toBeTruthy();
  });

  it('shows no profile badge for a single profile', () => {
    const link = renderRow();
    expect(within(link).queryByText('Full-stack engineer')).toBeNull();
  });

  const stackCheck = (detail: Record<string, string[]>) => [
    { rule: 'stack', outcome: 'pass', reason: 'r', detail },
  ];
  it('shows the first three missing technologies and how many more', () => {
    const link = renderRow([
      matchRow({
        stackMissing: 4,
        checks: stackCheck({
          mains: [],
          missing: ['Kafka', 'Docker', 'Redis', 'gRPC'],
        }),
      }),
    ]);
    expect(
      within(link).getByText('Missing: Kafka, Docker, Redis +1'),
    ).toBeTruthy();
  });

  it('labels the codes of a unit and keeps uncoded text as it is', () => {
    const link = renderRow(
      [
        matchRow({
          stackMissing: 2,
          checks: stackCheck({ mains: [], missing: ['go or react', 'Kafka'] }),
        }),
      ],
      { techLabel: (c) => ({ go: 'Go', react: 'React' })[c] ?? c },
    );
    expect(within(link).getByText('Missing: Go or React, Kafka')).toBeTruthy();
  });

  it('shows no Missing line and no Stack number when nothing is missing', () => {
    const link = renderRow([
      matchRow({
        stackMissing: 0,
        checks: stackCheck({ mains: [], missing: [] }),
      }),
    ]);
    expect(within(link).queryByText(/Missing/)).toBeNull();
    expect(within(link).queryByText(/Stack/)).toBeNull();
  });

  it('does not break on a stack check decided before mains', () => {
    const link = renderRow([
      matchRow({
        stackMissing: null,
        checks: stackCheck({ covered: ['go'], uncovered: [] }),
      }),
    ]);
    expect(within(link).queryByText(/Missing/)).toBeNull();
  });

  it('does not show "Unverified"', () => {
    const link = renderRow([matchRow({ unverified: true })]);
    expect(within(link).queryByText('Unverified')).toBeNull();
  });

  it('shows the date for a date-only job', () => {
    const link = renderRow([
      matchRow({ postedAt: null, publishedAt: '2026-11-09' }),
    ]);
    expect(within(link).getByText('Nov 9')).toBeTruthy();
  });
});
