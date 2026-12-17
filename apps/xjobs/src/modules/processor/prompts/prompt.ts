import { createHash } from 'node:crypto';
import { POST_PROMPT_HEAD } from './post-system.prompt';
import { SYSTEM_PROMPT } from './system.prompt';

const BARE_KEYS = 'The top-level keys are `position`';
const WRAPPED_KEYS =
  'The answer is `{ "facts": { … } }`: one top-level key, `facts`, that holds every field. Paths below are inside `facts`. Its keys are `position`';

const MAIN_END = 'JavaScript or React used to customise it is `must`.';
/**
 * With the wrapper alone, the model stopped calling some listed languages main
 * (docs/superpowers/specs/2026-12-17-listing-single-field-design.md, "Revision").
 */
const PLAIN_LIST_RULE =
  'When the posting asks for several languages or frameworks and does not say which the role is mostly written in, each one it asks for is `main`, in a plain skills list too, unless the rules above leave it out: "Skills: Go, Vue, Redis and Kotlin" -> `main` for Go, Vue and Kotlin; Redis is `must`. Close relatives each count: "Java, Kotlin and Spring" -> three `main` requirements.';

/** Replaces `from`, which must occur exactly once: a later rewording must not drop the swap. */
function swapOnce(text: string, from: string, to: string): string {
  const parts = text.split(from);
  if (parts.length !== 2)
    throw new Error(
      `SYSTEM_PROMPT must contain "${from}" exactly once, found ${parts.length - 1}`,
    );
  return parts.join(to);
}

/**
 * SYSTEM_PROMPT with the `facts` wrapper of `listingAnswerSchema` and the plain
 * list rule. Swapped in here because the post prompt embeds SYSTEM_PROMPT, its
 * roles have no wrapper, and its hash is part of the email key.
 */
function buildListingPrompt(): string {
  const wrapped = swapOnce(SYSTEM_PROMPT, BARE_KEYS, WRAPPED_KEYS);
  return swapOnce(wrapped, MAIN_END, `${MAIN_END} ${PLAIN_LIST_RULE}`);
}

const LISTING_PROMPT = buildListingPrompt();

/** The listing prompt. */
export function systemPrompt(): string {
  return LISTING_PROMPT;
}

/**
 * Identifies the listing prompt. Options are excluded: a new approved code must not
 * invalidate earlier extractions.
 */
export function promptHash(): string {
  return createHash('sha256').update(LISTING_PROMPT).digest('hex');
}

/** The post prompt: the post head, then SYSTEM_PROMPT, without the wrapper, for each role's facts. */
export function postSystemPrompt(): string {
  return `${POST_PROMPT_HEAD}\n\n${SYSTEM_PROMPT}`;
}

/** Identifies the post prompt, as promptHash does the listing one. */
export function postPromptHash(): string {
  return createHash('sha256').update(postSystemPrompt()).digest('hex');
}
