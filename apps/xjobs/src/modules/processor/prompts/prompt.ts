import { createHash } from 'node:crypto';
import { POST_PROMPT_HEAD } from './post-system.prompt';
import { SYSTEM_PROMPT } from './system.prompt';

const BARE_KEYS = 'The top-level keys are `position`';
const WRAPPED_KEYS =
  'The answer is `{ "facts": { … } }`: one top-level key, `facts`, that holds every field. Paths below are inside `facts`. Its keys are `position`';

/**
 * SYSTEM_PROMPT with the `facts` wrapper of `listingAnswerSchema`. Swapped in
 * here because the post prompt embeds SYSTEM_PROMPT, its roles have no
 * wrapper, and its hash is part of the email key.
 */
function buildListingPrompt(): string {
  const parts = SYSTEM_PROMPT.split(BARE_KEYS);
  if (parts.length !== 2)
    throw new Error(
      `SYSTEM_PROMPT must contain "${BARE_KEYS}" exactly once, found ${parts.length - 1}`,
    );
  return parts.join(WRAPPED_KEYS);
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
