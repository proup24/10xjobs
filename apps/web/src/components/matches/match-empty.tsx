import Link from 'next/link';
import { inPlace } from '@/lib/lists/plain-click';
import { buttonVariants } from '@/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty';

export type EmptyKind =
  | { kind: 'no-profile' }
  | { kind: 'draft'; finishHref: string }
  | { kind: 'no-matches-24h'; weekHref: string }
  | { kind: 'no-matches-7d' }
  | { kind: 'no-held-24h'; weekHref: string }
  | { kind: 'no-held-7d' }
  | { kind: 'no-listing-search' }
  | { kind: 'no-review-24h'; weekHref: string }
  | { kind: 'no-review-7d' }
  | { kind: 'no-disqualified-24h'; weekHref: string }
  | { kind: 'no-disqualified-7d' }
  | { kind: 'no-junk-24h'; weekHref: string }
  | { kind: 'no-junk-7d' }
  | { kind: 'filtered'; clearHref: string }
  | { kind: 'not-found' }
  | { kind: 'pick' };

function Action({
  href,
  onGo,
  children,
}: {
  href: string;
  /** Handles a plain click in place of the navigation (a page that keeps its view in the URL itself). */
  onGo?: () => void;
  children: string;
}) {
  return (
    <EmptyContent>
      <Link
        href={href}
        onClick={inPlace(onGo)}
        className={buttonVariants({ variant: 'outline' })}
      >
        {children}
      </Link>
    </EmptyContent>
  );
}

/** Every "nothing to show" state of the matches and social posts pages. */
export function MatchEmpty(
  props: EmptyKind & {
    /** "1–7 days ago" in place, instead of a navigation to `weekHref`. */
    onWeek?: () => void;
    /** "Clear filters" in place, instead of a navigation to `clearHref`. */
    onClear?: () => void;
  },
) {
  const [title, description] = TEXT[props.kind];
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {props.kind === 'no-profile' && (
        <Action href="/setup">Set up your profile</Action>
      )}
      {'weekHref' in props && (
        <Action href={props.weekHref} onGo={props.onWeek}>
          1–7 days ago
        </Action>
      )}
      {props.kind === 'draft' && (
        <Action href={props.finishHref}>Finish setup</Action>
      )}
      {props.kind === 'filtered' && (
        <Action href={props.clearHref} onGo={props.onClear}>
          Clear filters
        </Action>
      )}
    </Empty>
  );
}

const TEXT: Record<EmptyKind['kind'], [string, string | null]> = {
  'no-profile': [
    'No profile yet',
    'Tell us what you are looking for and matching starts.',
  ],
  draft: [
    "This profile isn't live yet",
    'Finish setting it up to start matching.',
  ],
  'no-matches-24h': [
    'No matches in the last 24 hours',
    'Matches appear here as new jobs are collected.',
  ],
  'no-matches-7d': [
    'No matches from 1–7 days ago',
    "New jobs are matched as they're collected.",
  ],
  'no-held-24h': [
    'Nothing held in the last 24 hours',
    'Posts that match you but were not emailed show here, with why.',
  ],
  'no-held-7d': [
    'Nothing held from 1–7 days ago',
    'Posts that match you but were not emailed show here, with why.',
  ],
  'no-listing-search': [
    'No job board search is on',
    'Turn on LinkedIn or Indeed for a profile in Preferences.',
  ],
  'no-review-24h': [
    'Nothing to review from the last 24 hours',
    "Jobs show here when a check failed on a fact the job wasn't clear about.",
  ],
  'no-review-7d': [
    'Nothing to review from 1–7 days ago',
    "Jobs show here when a check failed on a fact the job wasn't clear about.",
  ],
  'no-disqualified-24h': [
    'Nothing disqualified in the last 24 hours',
    'Posts that failed a check show here, with the check that failed.',
  ],
  'no-disqualified-7d': [
    'Nothing disqualified from 1–7 days ago',
    'Posts that failed a check show here, with the check that failed.',
  ],
  'no-junk-24h': [
    'No junk in the last 24 hours',
    "Posts your searches found that aren't hiring show here, so you can check nothing valuable was thrown out.",
  ],
  'no-junk-7d': [
    'No junk from 1–7 days ago',
    "Posts your searches found that aren't hiring show here, so you can check nothing valuable was thrown out.",
  ],
  filtered: ['No matches for this filter', null],
  'not-found': [
    "This job isn't in your matches",
    'It may have closed, or no profile matches it any more.',
  ],
  pick: ['Choose a job', 'Its facts and why it matched show here.'],
};
