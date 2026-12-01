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
  /** Labels of the technologies the fit line must name. */
  tech: string[];
  /** Every vocabulary technology with its spellings. */
  techForms: { code: string; forms: string[] }[];
  years: number;
};

const MAX_FIT = 300;
/**
 * Common words that are also technologies: a tech only when capitalised. A
 * sentence-start "Rest assured" therefore counts and holds check_failed, on
 * purpose: the safe direction is the post going to Matches.
 */
const STOPLIST = new Set([
  'express',
  'spring',
  'rest',
  'go',
  'swift',
  'rust',
  'dart',
  'ruby',
  'elixir',
  'flutter',
  'react',
]);
const PLACEHOLDER = /\{(?:name|position|years|notice|role|company|\?[^{}]*)\}/g;
const BLANK = /\{\?([^{}]*)\}/g;

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function wordRegex(form: string, flags: string): RegExp {
  return new RegExp(`(?<![\\w+#])${escape(form)}(?![\\w+#])(?!\\.\\w)`, flags);
}

const names = (text: string, form: string): boolean =>
  wordRegex(form, 'i').test(text);

/** A form that counts as a technology when found in the fit line. */
function isDetectable(form: string): boolean {
  return form.length >= 3 || /[+#.]/.test(form);
}

function namesTechForm(text: string, form: string): boolean {
  if (!isDetectable(form)) return false;
  if (STOPLIST.has(form.toLowerCase())) {
    // Matches only a capitalised spelling.
    const cap = form[0]!.toUpperCase() + form.slice(1).toLowerCase();
    return (
      wordRegex(cap, '').test(text) ||
      wordRegex(form.toUpperCase(), '').test(text)
    );
  }
  return names(text, form);
}

function fitIsValid(fit: string, ctx: DraftContext): boolean {
  if (fit.length > MAX_FIT || /[\r\n]/.test(fit)) return false;
  // Brackets or a blank would go out as written: renderTemplate never re-reads a value.
  if (/[{}[\]<>]|___/.test(fit)) return false;

  const pickedLower = new Set(ctx.tech.map((t) => t.toLowerCase()));
  const pickedForms = new Set<string>(pickedLower);
  const pickedCodes = new Set<string>();
  for (const { code, forms } of ctx.techForms) {
    if (forms.some((f) => pickedLower.has(f.toLowerCase()))) {
      pickedCodes.add(code);
      for (const f of forms) pickedForms.add(f.toLowerCase());
    }
  }

  for (const label of ctx.tech) {
    const aliases = [label];
    for (const { code, forms } of ctx.techForms) {
      if (
        pickedCodes.has(code) &&
        forms.some((f) => f.toLowerCase() === label.toLowerCase())
      ) {
        aliases.push(...forms);
      }
    }
    if (!aliases.some((a) => names(fit, a))) return false;
  }

  for (const { code, forms } of ctx.techForms) {
    if (pickedCodes.has(code)) continue;
    for (const form of forms) {
      if (pickedForms.has(form.toLowerCase())) continue;
      if (namesTechForm(fit, form)) return false;
    }
  }

  for (const m of fit.matchAll(/(?<![\w.,])\d+(?![\w]|[.,]\d)/g)) {
    if (Number(m[0]) !== ctx.years) return false;
  }
  return true;
}

const BRACKETED_BLANK = /\[[^\]]*\]|<[^>]*>|\{[^}]*\}|_{3,}/g;

const collapse = (s: string): string =>
  normalizeForQuote(s).replace(/\s+/g, ' ');

/**
 * The quote is in the post, and the template is the quote with only its blanks
 * replaced: with bracketed blanks in the quote, the literal texts left once
 * blanks and placeholders are stripped must be equal; without, the template's
 * literal pieces must appear in the quote in order, at least one non-empty.
 */
function subjectIsValid(
  subject: { quote: string; template: string },
  found: (q: string) => boolean,
): boolean {
  if (!found(subject.quote)) return false;
  const pieces = subject.template.split(PLACEHOLDER);
  if (BRACKETED_BLANK.test(subject.quote)) {
    BRACKETED_BLANK.lastIndex = 0;
    const strip = (t: string): string =>
      collapse(t.replace(BRACKETED_BLANK, ' '));
    return strip(subject.quote) === strip(pieces.join(' '));
  }
  BRACKETED_BLANK.lastIndex = 0;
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
    out.company !== null && found(out.company) ? out.company : null;
  const title =
    out.titleAsPosted !== null && found(out.titleAsPosted)
      ? out.titleAsPosted
      : ctx.extractedTitle;

  const questions: DraftQuestion[] = out.questions.map((q) =>
    found(q.quote) || q.required !== 'yes'
      ? { ...q }
      : { ...q, required: 'unsure' },
  );

  let requiredSubject: DraftSlots['requiredSubject'] = null;
  if (out.requiredSubject !== null) {
    if (subjectIsValid(out.requiredSubject, found)) {
      requiredSubject = { ...out.requiredSubject };
      for (const m of out.requiredSubject.template.matchAll(BLANK)) {
        questions.push({
          quote: out.requiredSubject.quote,
          required: 'yes',
          why: `subject blank: ${m[1]}`,
        });
        needsAnswers = true;
      }
    } else {
      failed = true;
    }
  }

  let fit: string | null = null;
  // An empty line is no line.
  if (out.fit !== null && out.fit.trim() !== '') {
    if (fitIsValid(out.fit, ctx)) fit = out.fit;
    else failed = true;
  }

  if (questions.some((q) => q.required === 'yes')) needsAnswers = true;

  return {
    slots: { company, title, requiredSubject, fit, tech: [...ctx.tech] },
    questions,
    hold: failed ? 'check_failed' : needsAnswers ? 'needs_answers' : null,
  };
}
