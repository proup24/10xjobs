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
  | { kind: 'no-matches' }
  | { kind: 'no-held' }
  | { kind: 'no-listing-search' }
  | { kind: 'no-review' }
  | { kind: 'no-disqualified' }
  | { kind: 'no-junk' }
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
  'no-matches': [
    'No matches in the last 7 days',
    'Matches appear here as new jobs are collected.',
  ],
  'no-held': [
    'Nothing held in the last 7 days',
    'Posts that match you but were not emailed show here, with why.',
  ],
  'no-listing-search': [
    'No job board search is on',
    'Turn on LinkedIn or Indeed for a profile in Preferences.',
  ],
  'no-review': [
    'Nothing to review from the last 7 days',
    "Jobs show here when a check failed on a fact the job wasn't clear about.",
  ],
  'no-disqualified': [
    'Nothing disqualified in the last 7 days',
    'Posts that failed a check show here, with the check that failed.',
  ],
  'no-junk': [
    'No junk in the last 7 days',
    "Posts your searches found that aren't hiring show here, so you can check nothing valuable was thrown out.",
  ],
  filtered: ['No matches for this filter', null],
  'not-found': [
    "This job isn't in your matches",
    'It may have closed, or no profile matches it any more.',
  ],
  pick: ['Choose a job', 'Its facts and why it matched show here.'],
};
