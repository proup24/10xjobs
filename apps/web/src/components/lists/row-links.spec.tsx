import { cleanup, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DecisionRowLink } from '@/components/applications/decision-row';
import { MatchRowLink } from '@/components/matches/match-row';
import {
  NOW,
  P1,
  hoursAgo,
  matchRow,
} from '@/components/matches/test-fixtures';
import { PostRow } from '@/components/posts/post-row';
import type { DecisionRow } from '@/lib/lists/fetch';
import { groupByJob } from '@/lib/matches/group';
import type { PostListItem } from '@/lib/posts/load';

// Next's Link as a plain anchor that shows the prefetch it was given.
vi.mock('next/link', () => ({
  default: ({
    prefetch,
    href,
    ...rest
  }: ComponentProps<'a'> & { prefetch?: boolean | null; href: string }) => (
    <a href={href} data-prefetch={String(prefetch)} {...rest} />
  ),
}));

afterEach(cleanup);

const prefetch = () => screen.getByRole('link').getAttribute('data-prefetch');

/**
 * A list row opens in place (pushState); its href only serves a new tab, so Next must not
 * prefetch each visible row's URL.
 */
describe('list row links', () => {
  it('a job row does not prefetch', () => {
    const [job] = groupByJob([matchRow()]);
    render(
      <MatchRowLink
        job={job}
        href="/?job=J"
        selected={false}
        now={new Date(NOW)}
        showProfiles={false}
        profileLabels={{ [P1]: 'Full-stack engineer' }}
      />,
    );
    expect(prefetch()).toBe('false');
  });

  it('a post row does not prefetch', () => {
    const item = {
      jobId: 'J',
      kind: 'post',
      title: 'A post',
      companyName: null,
      postingUrl: null,
      postedAt: new Date(hoursAgo(2)),
      firstSeenAt: new Date(hoursAgo(2)),
      profileIds: [],
      decisionStatus: null,
      authorName: null,
      junk: { verdict: 'not_hiring', reason: 'x', confidence: 'high' },
      rescueOrigin: null,
      job: null,
      decidedAt: null,
    } as PostListItem;
    render(
      <PostRow
        item={item}
        list="junk"
        extras={undefined}
        href="/posts?job=J"
        selected={false}
        now={new Date(NOW)}
        failedReason={null}
        showProfiles={false}
        profileLabels={{}}
      />,
    );
    expect(prefetch()).toBe('false');
  });

  it('an Applications row does not prefetch', () => {
    render(
      <DecisionRowLink
        row={
          {
            jobId: 'J',
            status: 'applied',
            decidedAt: hoursAgo(1),
            title: 'Job',
            kind: 'job',
            channels: [],
          } as unknown as DecisionRow
        }
        href="/applications?job=J"
        selected={false}
        now={new Date(NOW)}
      />,
    );
    expect(prefetch()).toBe('false');
  });
});
