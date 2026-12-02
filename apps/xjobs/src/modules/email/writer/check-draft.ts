import {
  normalizeForQuote,
  quoteFinder,
} from 'src/modules/processor/rules/validate';
import type { DraftSlots, WriterOutput } from './slots';

export type DraftQuestion = {
  quote: string;
  required: 'yes' | 'no' | 'unsure';
  why: string;
};

export type DraftContext = {
  postText: string;
  extractedTitle: string;
  /** Labels of the technologies picked for the fit line (stored with the draft). */
  tech: string[];
};

const PLACEHOLDER = /\{(?:name|position|years|notice|role|company|\?[^{}]*)\}/g;
const BLANK = /\{\?([^{}]*)\}/g;

const BRACKETED_BLANK = /\[[^\]]*\]|<[^>]*>|\{[^}]*\}|_{3,}/g;

const collapse = (s: string): string =>
  normalizeForQuote(s).replace(/\s+/g, ' ');

/** Quote marks a subject may be wrapped in, opening to closing. */
const QUOTE_PAIRS: Record<string, string> = {
  '"': '"',
  "'": "'",
  '“': '”',
  '‘': '’',
  '«': '»',
};

/** One pair of enclosing quote marks removed (and the spaces inside « »), else as is. */
function unquote(text: string): string {
  const t = text.trim();
  const close = QUOTE_PAIRS[t[0] ?? ''];
  if (t.length >= 2 && close !== undefined && t.endsWith(close))
    return t.slice(1, -1).trim();
  return t;
}

/** Words that introduce a subject line rather than belong to it. */
const INTRODUCES_SUBJECT = /subject|objet|sujet/i;

/**
 * The quote is in the post, and the template is the quote with only its blanks
 * replaced: with bracketed blanks in the quote, each blank is one placeholder of
 * the template, in order, and the literal text between them matches segment by
 * segment (normalised); without, the template's literal pieces must appear in
 * the quote in order, at least one non-empty.
 */
function subjectIsValid(
  subject: { quote: string; template: string },
  found: (q: string) => boolean,
): boolean {
  if (!found(subject.quote)) return false;
  const pieces = subject.template.split(PLACEHOLDER);
  const literals = subject.quote.split(BRACKETED_BLANK);
  if (literals.length > 1) {
    return (
      literals.length === pieces.length &&
      literals.every((l, i) => collapse(l) === collapse(pieces[i]!))
    );
  }
  const quote = normalizeForQuote(subject.quote);
  let at = 0;
  let literal = false;
  for (const piece of pieces) {
    const p = normalizeForQuote(piece);
    if (p === '') continue;
    literal = true;
    const i = quote.indexOf(p, at);
    if (i < 0) return false;
    at = i + p.length;
  }
  return literal;
}

const MAX_TITLE = 120;
const MAX_COMPANY = 80;

/** One line within `max` characters. */
const fits = (text: string, max: number): boolean =>
  text.trim() !== '' && text.length <= max && !/[\r\n]/.test(text);

/** Seniority words: a title as posted may add, drop or change them. */
const SENIORITY = new Set([
  'senior',
  'junior',
  'lead',
  'staff',
  'principal',
  'intern',
  'confirmed',
  'confirme',
  'experimente',
]);

/** A title's words, folded (no accents, lower case), letters and digits only. */
function words(title: string): string[] {
  return title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== '');
}

/**
 * The same role: every word of four letters or more of the extracted title,
 * seniority words aside, is a word of the title as posted. So "Senior Backend
 * Engineer" keeps "Backend Engineer (Go)" and refuses "Frontend Engineer".
 */
function sameRole(asPosted: string, extracted: string): boolean {
  const posted = new Set(words(asPosted));
  return words(extracted)
    .filter((w) => w.length >= 4 && !SENIORITY.has(w))
    .every((w) => posted.has(w));
}

/**
 * Checks the writer's slots against the post and the profile. Pure: a failed
 * check drops the slot and returns the hold; code never repairs the writer.
 */
export function checkDraft(
  out: WriterOutput,
  ctx: DraftContext,
): {
  slots: DraftSlots;
  questions: DraftQuestion[];
  hold: 'check_failed' | 'needs_answers' | null;
} {
  const found = quoteFinder(ctx.postText);
  let failed = false;
  let needsAnswers = false;

  const company =
    out.company !== null && fits(out.company, MAX_COMPANY) && found(out.company)
      ? out.company
      : null;
  // The post's own wording of this role (the extracted one), never another role's.
  const title =
    out.titleAsPosted !== null &&
    fits(out.titleAsPosted, MAX_TITLE) &&
    found(out.titleAsPosted) &&
    sameRole(out.titleAsPosted, ctx.extractedTitle)
      ? out.titleAsPosted
      : ctx.extractedTitle;

  const questions: DraftQuestion[] = out.questions.map((q) =>
    found(q.quote) || q.required !== 'yes'
      ? { ...q }
      : { ...q, required: 'unsure' },
  );

  let requiredSubject: DraftSlots['requiredSubject'] = null;
  if (out.requiredSubject !== null) {
    // The subject line itself: no enclosing quote marks, no introducing words.
    const subject = {
      quote: unquote(out.requiredSubject.quote),
      template: unquote(out.requiredSubject.template),
    };
    if (
      !INTRODUCES_SUBJECT.test(subject.quote) &&
      subjectIsValid(subject, found)
    ) {
      requiredSubject = subject;
      for (const m of subject.template.matchAll(BLANK)) {
        questions.push({
          quote: subject.quote,
          required: 'yes',
          why: `subject blank: ${m[1]}`,
        });
        needsAnswers = true;
      }
    } else {
      failed = true;
    }
  }

  // The fit line is the writer's, unchecked (owner, 2026-12-02). An empty line is no line.
  const fit = out.fit !== null && out.fit.trim() !== '' ? out.fit : null;

  if (questions.some((q) => q.required === 'yes')) needsAnswers = true;

  return {
    slots: { company, title, requiredSubject, fit, tech: [...ctx.tech] },
    questions,
    hold: failed ? 'check_failed' : needsAnswers ? 'needs_answers' : null,
  };
}
