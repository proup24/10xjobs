import { BlockAuthorButton } from './block-author-button';
import { Badge } from '@/components/ui/badge';
import { TextLink } from '@/components/ui/text';
import { sendFit } from '@xjobs/database/matches';
import { timeAgo } from '@/lib/matches/freshness';
import {
  NO_EMAIL_ENV,
  emailContextFor,
  emailReasonText,
  coveredText,
  coveringHref,
  parseCovering,
  type Covering,
  waitingText,
  type EmailEnv,
  type EmailReasonContext,
  fitBlock,
  sendFitText,
} from '@/lib/posts/email-reason';
import type { PostDetails } from '@/lib/posts/load';
import type { PostsViewState } from '@/lib/posts/view-state';
import { isHttpUrl } from '@/lib/setup/answers';

type Person = {
  name: string | null;
  profileUrl: string | null;
  authorKey: string | null;
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v : null;
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => str(x) !== null) : [];

function person(v: unknown): Person | null {
  if (!isObject(v)) return null;
  const p = {
    name: str(v.name),
    profileUrl: str(v.profileUrl),
    authorKey: str(v.key),
  };
  return p.name || p.profileUrl ? p : null;
}

/**
 * The post's people and texts from its `postSources.sources` entries: each entry is a plain
 * post or a share of `original`. The author and text are the original's; every share adds its
 * sharer and the sharer's own words.
 */
export function postParts(sources: unknown): {
  author: Person | null;
  text: string | null;
  sharers: { author: Person | null; text: string | null }[];
} {
  let author: Person | null = null;
  let text: string | null = null;
  const sharers: { author: Person | null; text: string | null }[] = [];
  for (const s of Array.isArray(sources) ? sources : []) {
    if (!isObject(s)) continue;
    const original = isObject(s.original) ? s.original : null;
    if (original) {
      sharers.push({ author: person(s.author), text: str(s.text) });
      author ??= person(original.author);
      text ??= str(original.text);
    } else {
      author ??= person(s.author);
      text ??= str(s.text);
    }
  }
  return { author, text, sharers };
}

type Linked = { jobId: string; kind: string; authorName: string | null };

function linkedCopies(v: unknown): Linked[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((l) => {
    if (!isObject(l)) return [];
    const jobId = str(l.jobId);
    const kind = str(l.kind);
    return jobId && kind
      ? [{ jobId, kind, authorName: str(l.authorName) }]
      : [];
  });
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-title-5">{title}</h3>
      {children}
    </section>
  );
}

function PersonLink({ p }: { p: Person | null }) {
  const name = p?.name ?? 'LinkedIn member';
  // Scraped: only an http(s) URL becomes a link (never `javascript:` or `data:`).
  const who =
    p?.profileUrl && isHttpUrl(p.profileUrl) ? (
      <TextLink href={p.profileUrl} target="_blank" rel="noopener noreferrer">
        {name}
      </TextLink>
    ) : (
      <span>{name}</span>
    );
  // The matcher skips authors without a key, so there is nothing to block.
  if (!p?.authorKey) return who;
  return (
    <span className="flex flex-wrap items-center gap-2">
      {who}
      <BlockAuthorButton
        authorKey={p.authorKey}
        name={p.name}
        profileUrl={p.profileUrl}
      />
    </span>
  );
}

const DEFAULT_STATE: PostsViewState = {
  list: 'matches',
  tab: '24h',
  profile: 'all',
  job: null,
  sort: 'recent',
};

type EmailChecks = { checks: unknown; reviewedRule: string | null };

/** One way to apply per line: the email (Email pending until it is settled), links, a DM. */
function HowToApply({
  how,
  emailPending,
  emailReason,
  emailCtx,
  covering,
  state,
  emailChecks,
  techLabel,
}: {
  how: Record<string, unknown>;
  emailPending: boolean;
  /** The block code of the role's email, when the engine gave one. */
  emailReason: string | null;
  emailCtx: EmailReasonContext;
  /** The email that covers this role, when the reason is `covered` and it was read. */
  covering: Covering | null;
  state: PostsViewState;
  emailChecks?: EmailChecks;
  techLabel?: (code: string) => string;
}) {
  const kinds = strings(how.kinds);
  const email = kinds.includes('email') ? str(how.email) : null;
  const links = strings(how.links);
  const dm = kinds.includes('connect_dm_comment');
  const block = emailReason ? fitBlock(emailReason, emailCtx.settled) : null;
  const found =
    block && emailChecks
      ? sendFit(emailChecks.checks, emailChecks.reviewedRule)
      : null;
  // Only words that agree with the engine's own code.
  const fit = found && found.code === block ? found : null;
  // `not_sure` is any verdict short of hiring + sure: only on Held is it an approved unsure
  // hiring post (as the row has it).
  const unsureElsewhere = emailReason === 'not_sure' && state.list !== 'held';
  const why = emailPending
    ? waitingText(emailReason, emailCtx)
    : fit
      ? sendFitText(fit, techLabel ?? ((c) => c))
      : emailReason && !unsureElsewhere
        ? emailReasonText(emailReason, emailCtx)
        : null;
  return (
    <Section title="How to apply">
      {email || links.length > 0 || dm ? (
        <ul className="flex flex-col gap-1.5">
          {email && (
            <li className="flex flex-wrap items-center gap-2">
              <span className="break-all">{email}</span>
              {emailPending && <Badge variant="secondary">Email pending</Badge>}
              {/* Inside Held the list already says it. */}
              {covering && state.list === 'matches' && (
                <Badge variant="warning">Held</Badge>
              )}
              {covering ? (
                <TextLink href={coveringHref(covering, state)}>
                  {`${coveredText(covering)} →`}
                </TextLink>
              ) : null}
              {!covering && why && (
                <span className="text-muted-foreground">{why}</span>
              )}
            </li>
          )}
          {links.map((l) => (
            <li key={l} className="min-w-0 break-all">
              {isHttpUrl(l) ? (
                <TextLink href={l} target="_blank" rel="noopener noreferrer">
                  {l}
                </TextLink>
              ) : (
                <span>{l}</span>
              )}
            </li>
          ))}
          {dm && <li>DM, comment or connect with the author</li>}
        </ul>
      ) : (
        <p className="text-muted-foreground">Not stated</p>
      )}
    </Section>
  );
}

/**
 * A post's own part of its detail: when it was posted, how to apply, who posted (and shared)
 * it, its text and its linked copies. The texts are rendered as text, never as HTML.
 */
export function PostSection({
  details,
  now,
  emailEnv = NO_EMAIL_ENV,
  profileIds = [],
  profileLabels = {},
  state = DEFAULT_STATE,
  emailChecks,
  techLabel,
}: {
  details: PostDetails;
  now: Date;
  /** The page's sending facts, for why the email waits or was not sent. */
  emailEnv?: EmailEnv;
  /** The role's profiles, first-ranked first, and the web's label for each. */
  profileIds?: string[];
  profileLabels?: Record<string, string>;
  /** The page's view, for the link to a covering role. */
  state?: PostsViewState;
  /** The role's email row checks, to name what the send fit held back. */
  emailChecks?: EmailChecks;
  /** The web's label for a technology code. */
  techLabel?: (code: string) => string;
}) {
  const { author, text, sharers } = postParts(details.sources);
  const how = isObject(details.howToApply) ? details.howToApply : null;
  const linked = linkedCopies(details.linked);
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {details.postedAt && (
        <p className="text-muted-foreground">
          {`Posted ${timeAgo(new Date(details.postedAt), now)}`}
        </p>
      )}

      {how && (
        <HowToApply
          how={how}
          emailPending={Boolean(details.emailPending)}
          emailReason={details.emailReason ?? null}
          covering={
            details.emailReason === 'covered'
              ? parseCovering(details.covering)
              : null
          }
          state={state}
          emailChecks={emailChecks}
          techLabel={techLabel}
          emailCtx={emailContextFor(emailEnv, {
            jobId: details.jobId,
            profileIds,
            profileLabels,
            address: str(how.email),
          })}
        />
      )}

      <Section title="The author">
        <dl className="flex flex-col gap-2">
          <div className="flex flex-col">
            <dt className="text-muted-foreground">Posted by</dt>
            <dd>
              <PersonLink p={author} />
            </dd>
          </div>
          {sharers.length > 0 && (
            <div className="flex flex-col">
              <dt className="text-muted-foreground">Shared by</dt>
              {sharers.map((s, i) => (
                <dd key={s.author?.profileUrl ?? i}>
                  <PersonLink p={s.author} />
                </dd>
              ))}
            </div>
          )}
        </dl>
      </Section>

      <Section title="The post">
        {sharers
          .filter((s) => s.text)
          .map((s, i) => (
            <div key={i} className="flex flex-col gap-1">
              <p className="text-muted-foreground">
                {`${s.author?.name ?? 'The sharer'} wrote`}
              </p>
              <p className="break-words whitespace-pre-line">{s.text}</p>
            </div>
          ))}
        <p
          className={
            text
              ? 'border-l-2 border-border pl-3 break-words whitespace-pre-line'
              : 'text-muted-foreground'
          }
        >
          {text ?? 'Not stated'}
        </p>
      </Section>

      {linked.length > 0 && (
        <Section title="Linked copies">
          <ul className="flex flex-col gap-1.5">
            {linked.map((l) => (
              <li key={l.jobId}>
                {l.kind === 'post_role' ? (
                  <TextLink href={`/posts?job=${l.jobId}`}>
                    {`Also posted by ${l.authorName ?? 'another author'}`}
                  </TextLink>
                ) : (
                  <TextLink href={`/?job=${l.jobId}`}>
                    Also on the job board
                  </TextLink>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
