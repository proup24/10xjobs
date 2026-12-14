import { cleanup, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NOW, hoursAgo, matchRow } from '@/components/matches/test-fixtures';
import { groupByJob } from '@/lib/matches/group';
import { matchedJobItems, type PostListItem } from '@/lib/posts/load';
import { PostRow } from './post-row';

vi.mock('next/link', () => ({
  default: ({
    prefetch: _prefetch,
    href,
    ...rest
  }: ComponentProps<'a'> & { prefetch?: boolean | null; href: string }) => (
    <a href={href} {...rest} />
  ),
}));

afterEach(cleanup);

function renderRow(tierLabel: string | null) {
  const [item] = matchedJobItems(
    groupByJob([matchRow({ kind: 'post_role', postedAt: hoursAgo(2) })]),
  );
  const withLabel: PostListItem = {
    ...item,
    job: item.job ? { ...item.job, tierLabel } : null,
  };
  render(
    <PostRow
      item={withLabel}
      list="matches"
      extras={undefined}
      href="/posts?job=J"
      selected={false}
      now={new Date(NOW)}
      failedReason={null}
      showProfiles={false}
      profileLabels={{}}
    />,
  );
  return screen.getByRole('link');
}

describe('PostRow', () => {
  it('shows the missing technologies in place of the stack score', () => {
    const [item] = matchedJobItems(
      groupByJob([
        matchRow({
          kind: 'post_role',
          postedAt: hoursAgo(2),
          stackMissing: 4,
          checks: [
            {
              rule: 'stack',
              outcome: 'pass',
              reason: 'r',
              detail: { mains: [], missing: ['a', 'b', 'c', 'd'] },
            },
          ],
        }),
      ]),
    );
    render(
      <PostRow
        item={item}
        list="matches"
        extras={undefined}
        href="/posts?job=J"
        selected={false}
        now={new Date(NOW)}
        failedReason={null}
        showProfiles={false}
        profileLabels={{}}
      />,
    );
    const link = screen.getByRole('link');
    expect(within(link).getByText('Missing: a, b, c +1')).toBeTruthy();
    expect(within(link).queryByText(/^Stack/)).toBeNull();
  });

  it('shows the location tier label of a tier 3 role, as the job card does, and none without one', () => {
    const label = 'US only, the form may ask for work authorization';
    expect(within(renderRow(label)).getByText(label)).toBeTruthy();
    cleanup();
    expect(within(renderRow(null)).queryByText(label)).toBeNull();
  });
});
