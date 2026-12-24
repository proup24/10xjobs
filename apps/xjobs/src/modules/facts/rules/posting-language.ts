import { francAll } from 'franc';

/**
 * The languages a posting is written in (ISO 639-1), and whether the detector is sure of them.
 * `codes` are the languages it is sure of. `closeCalls` are sets of close relatives it could
 * not tell apart (each sorted, ordered by detected characters, descending).
 */
export interface PostingLanguages {
  codes: string[];
  closeCalls: string[][];
  confident: boolean;
}

// Any franc upgrade or change to these thresholds, the table below or the short-line rules
// (which short lines are left out before they vote) changes the detected languages: bump
// FACTS_VERSION (facts/config/facts.config.ts) with it.

/**
 * From this many detected characters on, the shares decide which languages are kept. Below
 * it, a text is given a language only when every sure sentence piece agrees on it.
 */
const MIN_TEXT = 200;
/**
 * Below this many characters (of the text, and of its detected sentence pieces) nothing is
 * sure.
 */
const MIN_SHORT_TEXT = 100;
/** A paragraph shorter than this is not detected (franc's `minLength`). */
const MIN_PARAGRAPH = 50;
/**
 * A language is kept when its sentence pieces hold at least this share of the detected
 * characters.
 */
const MIN_SHARE = 0.25;
/**
 * Margins are judged per sentence piece. A piece is sure of a language only when every
 * unrelated rival scores at least this far below the winner (franc scores the winner 1);
 * a close relative within the margin makes it a close call instead. Within one piece,
 * single-language prose leaves a clear gap to its nearest unrelated rival, while a mix of
 * languages or a long line listing tool names leaves almost none (short list lines are left
 * out before they vote, see isShortNonProse).
 */
const MIN_MARGIN = 0.06;
/**
 * In a text under MIN_TEXT detected characters a single misread piece decides alone, so only
 * pieces leading every rival (close relatives too) by this much count towards
 * MIN_SHORT_TEXT. franc reads some short English recruiter lines as French by 0.06 to 0.08.
 */
const MIN_SHORT_MARGIN = 0.1;

/**
 * franc's ISO 639-3 codes to the ISO 639-1 codes of the `languages` vocabulary
 * (`iso_languages`), for every language franc can detect that has one. franc reports some
 * macrolanguages by a member (`arb` for Arabic, `pes` for Persian, `cmn` for Chinese).
 * Galician (`glg`) is left out on purpose: franc reads European Portuguese as Galician,
 * which would reject a Portuguese speaker.
 */
const ISO_639_1: Record<string, string> = {
  afr: 'af', // Afrikaans
  als: 'sq', // Albanian (Tosk)
  amh: 'am', // Amharic
  arb: 'ar', // Arabic (Standard)
  ayr: 'ay', // Aymara (Central)
  azj: 'az', // Azerbaijani (North)
  bam: 'bm', // Bambara
  bel: 'be', // Belarusian
  ben: 'bn', // Bengali
  bod: 'bo', // Tibetan
  bos: 'bs', // Bosnian
  bul: 'bg', // Bulgarian
  cat: 'ca', // Catalan
  ces: 'cs', // Czech
  ckb: 'ku', // Kurdish (Central)
  cmn: 'zh', // Chinese (Mandarin)
  dan: 'da', // Danish
  deu: 'de', // German
  ekk: 'et', // Estonian (Standard)
  ell: 'el', // Greek
  eng: 'en', // English
  epo: 'eo', // Esperanto
  ewe: 'ee', // Ewe
  fin: 'fi', // Finnish
  fra: 'fr', // French
  guj: 'gu', // Gujarati
  hat: 'ht', // Haitian
  hau: 'ha', // Hausa
  heb: 'he', // Hebrew
  hin: 'hi', // Hindi
  hrv: 'hr', // Croatian
  hun: 'hu', // Hungarian
  hye: 'hy', // Armenian
  ibo: 'ig', // Igbo
  iii: 'ii', // Sichuan Yi
  ind: 'id', // Indonesian
  ita: 'it', // Italian
  jav: 'jv', // Javanese
  jpn: 'ja', // Japanese
  kan: 'kn', // Kannada
  kat: 'ka', // Georgian
  kaz: 'kk', // Kazakh
  khk: 'mn', // Mongolian (Halh)
  khm: 'km', // Khmer
  kin: 'rw', // Kinyarwanda
  kir: 'ky', // Kirghiz
  kor: 'ko', // Korean
  lao: 'lo', // Lao
  lin: 'ln', // Lingala
  lit: 'lt', // Lithuanian
  lug: 'lg', // Ganda
  lvs: 'lv', // Latvian (Standard)
  mal: 'ml', // Malayalam
  mar: 'mr', // Marathi
  mkd: 'mk', // Macedonian
  mya: 'my', // Burmese
  ndo: 'ng', // Ndonga
  nld: 'nl', // Dutch
  nno: 'nn', // Norwegian Nynorsk
  nob: 'nb', // Norwegian Bokmål
  npi: 'ne', // Nepali
  nya: 'ny', // Nyanja
  pan: 'pa', // Punjabi
  pbu: 'ps', // Pashto (Northern)
  pes: 'fa', // Persian (Iranian)
  plt: 'mg', // Malagasy (Plateau)
  pol: 'pl', // Polish
  por: 'pt', // Portuguese
  prs: 'fa', // Persian (Dari)
  quy: 'qu', // Quechua (Ayacucho)
  quz: 'qu', // Quechua (Cusco)
  ron: 'ro', // Romanian
  run: 'rn', // Rundi
  rus: 'ru', // Russian
  sag: 'sg', // Sango
  sin: 'si', // Sinhala
  slk: 'sk', // Slovak
  slv: 'sl', // Slovenian
  sna: 'sn', // Shona
  som: 'so', // Somali
  sot: 'st', // Southern Sotho
  spa: 'es', // Spanish
  srp: 'sr', // Serbian
  ssw: 'ss', // Swati
  sun: 'su', // Sundanese
  swe: 'sv', // Swedish
  swh: 'sw', // Swahili
  tam: 'ta', // Tamil
  tat: 'tt', // Tatar
  tel: 'te', // Telugu
  tgk: 'tg', // Tajik
  tgl: 'tl', // Tagalog
  tha: 'th', // Thai
  tir: 'ti', // Tigrinya
  tsn: 'tn', // Tswana
  tso: 'ts', // Tsonga
  tuk: 'tk', // Turkmen
  tur: 'tr', // Turkish
  uig: 'ug', // Uighur
  ukr: 'uk', // Ukrainian
  urd: 'ur', // Urdu
  uzn: 'uz', // Uzbek (Northern)
  ven: 've', // Venda
  vie: 'vi', // Vietnamese
  wol: 'wo', // Wolof
  xho: 'xh', // Xhosa
  ydd: 'yi', // Yiddish (Eastern)
  yor: 'yo', // Yoruba
  zlm: 'ms', // Malay
  zul: 'zu', // Zulu
};

/**
 * franc picks only among mapped languages: unmapped neighbours (Scots scores 0.97 on plain
 * English) would otherwise take paragraphs that can't count.
 */
const ONLY = Object.keys(ISO_639_1);

/** Close relatives franc confuses, which a margin cannot separate. ISO 639-1. */
const GROUPS: string[][] = [
  ['da', 'nb', 'nn'],
  ['id', 'ms'],
  ['hr', 'sr', 'bs'],
  ['cs', 'sk'],
  ['ca', 'es'],
  ['nl', 'af'],
];

/** Groups whose members franc never tells apart reliably: always reported as a whole. */
const NEVER_SURE_GROUPS: string[][] = [
  ['id', 'ms'],
  ['hr', 'sr', 'bs'],
];
const NEVER_SURE = new Set(NEVER_SURE_GROUPS.flat());
/**
 * Never sure in a text under MIN_TEXT detected characters: franc reads some Danish sentences
 * as surely Bokmål, and a short text rarely has a second piece to show the doubt.
 */
const NEVER_SURE_SHORT = new Set(['da', 'nb', 'nn']);

const notConfident = (): PostingLanguages => ({
  codes: [],
  closeCalls: [],
  confident: false,
});

/** A list item: a bullet, an emoji used as one, or a number and `.` or `)`. */
const LIST_ITEM = /^(?:[•\-*·▪✓→–◦►]|\p{Extended_Pictographic}|\d+[.)])/u;
/** `Label: value` or `Label :`, the label being one to three words with no colon inside. */
const LABEL = /^[^\s:]+(?:\s+[^\s:]+){0,2}\s*:/u;
/** Every word is a #hashtag. */
const HASHTAGS = /^#\S+(?:\s+#\S+)*$/u;

/**
 * Whether a trimmed line is short (under MIN_PARAGRAPH) and not prose: a list item, a
 * `Label: value` line or a line of #hashtags. Such lines are labels and tool names, not
 * the language the posting is written in, so they do not vote. A line of MIN_PARAGRAPH or
 * more characters is never left out, whatever it starts with: a long bullet is usually a
 * sentence.
 */
export function isShortNonProse(line: string): boolean {
  if (line.length >= MIN_PARAGRAPH) return false;
  return LIST_ITEM.test(line) || LABEL.test(line) || HASHTAGS.test(line);
}

/**
 * The text's paragraphs: each line long enough to detect on its own, and each run of
 * shorter lines (headings, short prose) joined into one. Short list items, label lines and
 * hashtag lines (isShortNonProse) are left out first: they neither join a run nor end one.
 */
function paragraphs(text: string): string[] {
  const out: string[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length) out.push(run.join(' '));
    run = [];
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || isShortNonProse(line)) continue;
    if (line.length >= MIN_PARAGRAPH) {
      flush();
      out.push(line);
    } else run.push(line);
  }
  flush();
  return out;
}

/**
 * The paragraph's sentence pieces. Sentences are split after `.`, `!` or `?` before a capital
 * (also when the text was flattened with no space), but not inside `Next.js` or `2.5`. A piece
 * under MIN_PARAGRAPH joins the next one; a short last piece joins the previous one.
 */
export function sentencePieces(paragraph: string): string[] {
  const raw = paragraph.split(
    /(?<=[.!?])\s*(?=[\p{Lu}¡¿\p{Extended_Pictographic}])/u,
  );
  const pieces: string[] = [];
  let carry = '';
  for (const part of raw) {
    carry = carry ? `${carry} ${part}` : part;
    if (carry.trim().length >= MIN_PARAGRAPH) {
      pieces.push(carry.trim());
      carry = '';
    }
  }
  if (carry.trim()) {
    if (pieces.length) pieces[pieces.length - 1] += ` ${carry.trim()}`;
    else pieces.push(carry.trim());
  }
  return pieces;
}

/** `lead`: how far a sure winner scores above its nearest rival. */
type Call =
  | { sure: string; lead: number }
  | { group: string[]; members: string[] }
  | null;

/** One piece's call: a sure language, a close call within a group, or null when unsure. */
function callPiece(piece: string): Call {
  const seen = new Set<string>();
  const scores: [string, number][] = [];
  for (const [iso3, score] of francAll(piece, {
    minLength: MIN_PARAGRAPH,
    only: ONLY,
  })) {
    const code = ISO_639_1[iso3];
    if (!code || seen.has(code)) continue;
    seen.add(code);
    scores.push([code, score]);
  }
  if (scores.length === 0) return null;
  const [winner, top] = scores[0];
  const group = GROUPS.find((g) => g.includes(winner)) ?? [winner];
  const outside = scores.find(([c]) => !group.includes(c));
  if (outside && top - outside[1] < MIN_MARGIN) return null;
  if (NEVER_SURE.has(winner)) {
    return { group, members: [...group].sort() };
  }
  const near = scores
    .filter(([c, s]) => group.includes(c) && top - s < MIN_MARGIN)
    .map(([c]) => c);
  if (near.length === 1)
    return { sure: winner, lead: top - (scores[1]?.[1] ?? 0) };
  return { group, members: [...near].sort() };
}

/**
 * The languages a posting is written in. Each sentence piece of each paragraph is judged on
 * its own; a language (or close call) is kept when its pieces hold at least a quarter of the
 * detected characters, so a stray English line in a French posting does not count. A kept
 * sure language whose group shows any other member anywhere (franc reads some Danish
 * sentences as surely Bokmål) also gives that group's close call, so a speaker of the other
 * member is unknown rather than rejected. With 100 to 199 detected characters the result is
 * confident only when every sure piece agrees on one language, there is no close call, at
 * least 100 of those characters lead by MIN_SHORT_MARGIN, and it is not Danish or Norwegian.
 * Not confident when the text, or the part of it detected with confidence, is under 100
 * characters.
 */
export function detectPostingLanguages(text: string): PostingLanguages {
  if (text.trim().length < MIN_SHORT_TEXT) return notConfident();
  const sure = new Map<string, number>();
  const close = new Map<string, { members: Set<string>; chars: number }>();
  let detected = 0;
  /** Characters of the sure pieces that lead by MIN_SHORT_MARGIN. */
  let clear = 0;
  for (const paragraph of paragraphs(text)) {
    for (const piece of sentencePieces(paragraph)) {
      const call = callPiece(piece);
      if (call === null) continue;
      detected += piece.length;
      if ('sure' in call) {
        if (call.lead >= MIN_SHORT_MARGIN) clear += piece.length;
        sure.set(call.sure, (sure.get(call.sure) ?? 0) + piece.length);
        continue;
      }
      const key = call.group[0];
      const entry = close.get(key) ?? { members: new Set<string>(), chars: 0 };
      call.members.forEach((m) => entry.members.add(m));
      entry.chars += piece.length;
      close.set(key, entry);
    }
  }
  if (detected < MIN_TEXT) {
    const [code] = sure.keys();
    if (
      clear < MIN_SHORT_TEXT ||
      close.size > 0 ||
      sure.size !== 1 ||
      NEVER_SURE_SHORT.has(code)
    )
      return notConfident();
    return { codes: [code], closeCalls: [], confident: true };
  }
  const codes = [...sure]
    .filter(([, n]) => n / detected >= MIN_SHARE)
    .sort(([, a], [, b]) => b - a)
    .map(([code]) => code);
  const kept = new Map(
    [...close].filter(([, e]) => e.chars / detected >= MIN_SHARE),
  );
  for (const code of codes) {
    const group = GROUPS.find((g) => g.includes(code));
    if (!group) continue;
    const key = group[0];
    const seen = group.filter(
      (m) => m !== code && (sure.has(m) || close.get(key)?.members.has(m)),
    );
    if (seen.length === 0) continue;
    const entry = kept.get(key) ?? {
      members: new Set<string>(),
      chars:
        (close.get(key)?.chars ?? 0) +
        group.reduce((n, m) => n + (sure.get(m) ?? 0), 0),
    };
    [code, ...seen].forEach((m) => entry.members.add(m));
    kept.set(key, entry);
  }
  const closeCalls = [...kept.values()]
    .sort((a, b) => b.chars - a.chars)
    .map((e) => [...e.members].sort());
  return { codes, closeCalls, confident: true };
}
