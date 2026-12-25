import { roleKeys } from '../../rules/role-key';
import type { Confidence } from '../../schema';
import { VERDICTS, type Verdict } from '../../schema/post-extraction';
import type { AssembledPost } from '../../services/post-assembler.service';
import type { GoldenCase, LabelKey } from '../golden';
import { missedLocation } from '../location-check';
import { missedRoleKind } from '../role-kind-check';
import {
  type CallStats,
  type EvalReport,
  type FactScores,
  scoreCase,
  summarize,
} from '../score';
import type { PostGoldenCase, PostGoldenRole } from './golden-posts';
import type { RoleKindRetry } from './role-kind-retry';

/** The bars slice 05's automatic emails wait for (spec "The golden set and the bar for slice 05"). */
export const POST_BARS = {
  wrongSends: 0,
  contactEmailExact: 1,
  hiringKept: 0.95,
} as const;
export type PostBarName = keyof typeof POST_BARS;

/** What the pipeline gave for a case: the assembled post, or the errors of a generation that never validated. */
export type PostResult = Pick<AssembledPost, 'doc'> | { failed: string[] };

/** One role's contact email, labelled and extracted, paired by role key (`pairRoles`). */
export interface RoleEmail {
  /** The labelled role's key, or the extracted one's when no label pairs with it. */
  roleKey: string;
  want: string | null;
  got: string | null;
}

/** One way a hiring case's contact addresses are wrong (see `emailMissesOf`). */
export type EmailMiss =
  | { kind: 'wrong'; roleKey: string; want: string; got: string }
  | { kind: 'lost'; address: string; roleKeys: string[] } // labelled role keys carrying it
  | { kind: 'new'; address: string; roleKeys: string[] }; // extracted role keys carrying it

export interface PostScore {
  /** The case's position in `cases.json` (0-based, as the owner numbers posts). */
  index: number | null;
  rawItemId: string;
  label: Verdict;
  verdictReviewed: boolean;
  /** The case is marked `borderline`: left out of the hiringKept and role fact bars. */
  borderline: boolean;
  /** Every labelled role reviewed, and at least one for a hiring label. */
  rolesReviewed: boolean;
  /** Verdict reviewed by the owner and, for hiring, every role too (absent `reviewedBy` is the owner). */
  ownerReviewed: boolean;
  got: { value: Verdict; confidence: Confidence } | null;
  /** The generation's last errors when it never validated; null otherwise. */
  failed: string[] | null;
  sureHiring: boolean;
  /** Sure hiring with at least one role email: what slice 05 would send to. */
  sendsEmail: boolean;
  /** Every role email extracted, in document order. */
  gotEmails: string[];
  /** Labelled hiring only: every role, paired by role key (`pairRoles`); null otherwise. */
  emails: RoleEmail[] | null;
  /** Labelled hiring only: the wrong, lost and new addresses; empty otherwise. */
  emailMisses: EmailMiss[];
  /**
   * Address-level: false when `emailMisses` is not empty (a wrong address on a
   * paired role, a labelled address no extracted role carries, or an extracted
   * address no labelled role has); null when no labelled and no extracted role
   * has an address (nothing to send to). The role count does not matter.
   */
  emailExact: boolean | null;
  /** Whether the labelled and extracted role counts differ, on a reviewed hiring case: a warning only. */
  roleCountMiss: boolean;
  roleCount: { want: number; got: number };
  /** Pairs whose labelled and extracted role keys differ: a warning, not a miss. */
  keyMismatches: { want: string; got: string }[];
  /** Listing fact scores of each reviewed labelled role that has an extracted pair, and a failed location result for each marked one without. */
  roleFacts: FactScores[];
  generatorCalls: number;
  costUsd: number;
}

const normEmail = (a: string | null): string | null =>
  a?.trim().toLowerCase() ?? null;

const sameEmail = (a: string | null, b: string | null): boolean =>
  normEmail(a) === normEmail(b);

/** Role keys by normalised address, for the roles that have one. */
function keysByAddress<T>(
  roles: Keyed<T>[],
  emailOf: (item: T) => string | null,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const { key, item } of roles) {
    const address = normEmail(emailOf(item));
    if (address === null) continue;
    out.set(address, [...(out.get(address) ?? []), key]);
  }
  return out;
}

const byKey = <T>(items: T[], keys: string[]): { key: string; item: T }[] =>
  items
    .map((item, i) => ({ key: keys[i], item }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

type Keyed<T> = { key: string; item: T };
/** A labelled and an extracted role, at least one there; `key` is the label's, else the extracted one's. */
type RolePair<W, G> = { key: string; want?: Keyed<W>; got?: Keyed<G> };

/** Share of the two keys' words they have in common (0 to 1). */
const keyOverlap = (a: string, b: string): number => {
  const x = new Set(a.split('-'));
  const y = new Set(b.split('-'));
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / new Set([...x, ...y]).size;
};

/**
 * Pairs labelled and extracted roles (both sorted by key): equal keys first,
 * then the closest keys by shared words, then what is left by key order. Pairing
 * by order alone shifts every pair when one key sorts elsewhere ("180-recruitment-
 * consultant" against "recruitment-consultant"). Pairs come out in key order.
 */
function pairRoles<W, G>(want: Keyed<W>[], got: Keyed<G>[]): RolePair<W, G>[] {
  const pairs: RolePair<W, G>[] = [];
  let w = [...want];
  let g = [...got];
  const take = (a: Keyed<W>, b: Keyed<G>): void => {
    pairs.push({ key: a.key, want: a, got: b });
    w = w.filter((x) => x !== a);
    g = g.filter((x) => x !== b);
  };
  for (const a of want) {
    const b = g.find((x) => x.key === a.key);
    if (b) take(a, b);
  }
  for (;;) {
    let best: { a: Keyed<W>; b: Keyed<G>; score: number } | null = null;
    for (const a of w)
      for (const b of g) {
        const score = keyOverlap(a.key, b.key);
        if (score > 0 && (best === null || score > best.score))
          best = { a, b, score };
      }
    if (best === null) break;
    take(best.a, best.b);
  }
  const rest = Math.max(w.length, g.length);
  for (let i = 0; i < rest; i++) {
    const a = w[i];
    const b = g[i];
    pairs.push({ key: (a ?? b).key, want: a, got: b });
  }
  return pairs.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

const LABEL_KEYS: readonly LabelKey[] = [
  'arrangement',
  'contractType',
  'isSoftwareEngineeringRole',
];

/**
 * A reviewed role as a listing golden case, so `scoreCase` scores its facts.
 * The three drafted facts go in `drafted` as reviewed: the role's review covers them.
 */
function roleCase(id: string, role: PostGoldenRole): GoldenCase {
  const drafted: GoldenCase['drafted'] = {};
  for (const key of LABEL_KEYS)
    if (role.facts[key] !== undefined)
      drafted[key] = { value: role.facts[key], reviewed: true };
  return {
    id,
    input: { title: role.title, description: '' },
    expected: role.facts,
    drafted,
    ...(role.locationCheck ? { locationCheck: role.locationCheck } : {}),
    ...(role.roleKindCheck ? { roleKindCheck: true as const } : {}),
  };
}

/**
 * Scores one post case. Roles are paired by role key (`roleKeys` of the
 * labelled titles, the document's `roleKey`s) with `pairRoles`. On a labelled
 * hiring case, emails are scored by address (`emailMisses`). A pair whose two
 * addresses differ is wrong. A labelled address on no extracted role is lost.
 * An extracted address on no labelled role is new. An extra or split role with
 * no address, or with a labelled one, is not a miss. On a reviewed case, a
 * different role count is only a warning. A pair whose keys differ is a
 * warning too (titles vary), and its facts are still scored. Role facts are
 * scored only on reviewed labelled roles with a pair. A failed generation
 * extracts nothing: it is not kept, and every labelled address is lost.
 */
export function scorePost(
  c: PostGoldenCase,
  got: PostResult,
  extra: Partial<CallStats> & { index?: number } = {},
): PostScore {
  const doc = 'doc' in got ? got.doc : null;
  const label = c.verdict.value;
  const extracted = doc?.roles ?? [];
  const sureHiring =
    doc?.verdict.value === 'hiring' && doc.verdict.confidence === 'sure';

  const gotEmails = extracted.flatMap((r) =>
    r.howToApply.email === null ? [] : [r.howToApply.email],
  );

  const wantRoles = byKey(c.roles, roleKeys(c.roles.map((r) => r.title)));
  const gotRoles = byKey(
    extracted,
    extracted.map((r) => r.roleKey),
  );
  const pairs = pairRoles(wantRoles, gotRoles);

  const rolesReviewed =
    c.roles.every((r) => r.reviewed) &&
    (label !== 'hiring' || c.roles.length > 0);
  const roleCountMiss =
    label === 'hiring' && rolesReviewed && c.roles.length !== extracted.length;
  let emails: RoleEmail[] | null = null;
  let emailExact: boolean | null = null;
  const emailMisses: EmailMiss[] = [];
  if (label === 'hiring') {
    emails = pairs.map(({ key, want, got: g }) => ({
      roleKey: key,
      want: want?.item.contactEmail ?? null,
      got: g?.item.howToApply.email ?? null,
    }));
    for (const e of emails)
      if (e.want !== null && e.got !== null && !sameEmail(e.want, e.got))
        emailMisses.push({
          kind: 'wrong',
          roleKey: e.roleKey,
          want: e.want,
          got: e.got,
        });
    const labelled = keysByAddress(wantRoles, (r) => r.contactEmail);
    const extractedBy = keysByAddress(gotRoles, (r) => r.howToApply.email);
    for (const [address, roleKeys] of labelled)
      if (!extractedBy.has(address))
        emailMisses.push({ kind: 'lost', address, roleKeys });
    for (const [address, roleKeys] of extractedBy)
      if (!labelled.has(address))
        emailMisses.push({ kind: 'new', address, roleKeys });
    emailExact =
      labelled.size === 0 && extractedBy.size === 0
        ? null
        : emailMisses.length === 0;
  }
  const keyMismatches = pairs.flatMap(({ want, got: g }) =>
    want && g && want.key !== g.key ? [{ want: want.key, got: g.key }] : [],
  );

  const roleFacts = pairs.flatMap(({ want, got: g }): FactScores[] => {
    if (!want?.item.reviewed) return [];
    const labelled = roleCase(
      `${extra.index ?? c.rawItemId}:${want.key}`,
      want.item,
    );
    if (g) return [scoreCase(g.item.facts, labelled)];
    // A marked role Claude did not extract still counts, as a failed location check.
    const location = missedLocation(labelled);
    const roleKindCheck = missedRoleKind(labelled);
    return location || roleKindCheck
      ? [
          {
            caseId: labelled.id,
            facts: {},
            drafts: {},
            requirements: null,
            required: null,
            location,
            roleKindCheck,
            generatorCalls: 0,
            costUsd: 0,
          },
        ]
      : [];
  });

  const byOwner = (x: { reviewed: boolean; reviewedBy?: string }): boolean =>
    x.reviewed && (x.reviewedBy ?? 'owner') === 'owner';

  return {
    index: extra.index ?? null,
    rawItemId: c.rawItemId,
    label,
    verdictReviewed: c.verdict.reviewed,
    borderline: c.borderline === true,
    rolesReviewed,
    ownerReviewed:
      byOwner(c.verdict) &&
      c.roles.every(byOwner) &&
      (label !== 'hiring' || c.roles.length > 0),
    got: doc
      ? { value: doc.verdict.value, confidence: doc.verdict.confidence }
      : null,
    failed: 'failed' in got ? got.failed : null,
    sureHiring,
    sendsEmail: sureHiring && gotEmails.length > 0,
    gotEmails,
    emails,
    emailMisses,
    emailExact,
    roleCountMiss,
    roleCount: { want: c.roles.length, got: extracted.length },
    keyMismatches,
    roleFacts,
    generatorCalls: extra.generatorCalls ?? 0,
    costUsd: extra.costUsd ?? 0,
  };
}

export interface PostBar {
  /** wrongSends: a count; the others: a share, null when no case is scored. */
  value: number | null;
  threshold: number;
  /** Cases the bar is computed over. */
  scored: number;
  /** Cases whose unreviewed label the bar uses; any one fails the bar. */
  blockedBy: (number | string)[];
  pass: boolean;
}

/** One reason a case counts against a bar (or did not generate). */
export interface PostFailure {
  index: number | string;
  /** `roleKey` is a warning: titles vary, so another key in a pair is not a miss. */
  bar: PostBarName | 'generation' | 'roleKey' | 'roleFacts' | 'roleCount';
  reason: string;
}

type Outcome = { sure: number; unsure: number };
/** Per label: what the cases came out as, by confidence, and how many failed. */
export type PostConfusion = Record<
  Verdict,
  Record<Verdict, Outcome> & { failed: number }
>;

export interface PostEvalReport {
  cases: number;
  confusion: PostConfusion;
  /** Unsure verdicts, by the case's label. */
  unsureByLabel: Record<Verdict, number>;
  bars: Record<PostBarName, PostBar>;
  /** Cases whose labels the owner reviewed (see `PostScore.ownerReviewed`). */
  ownerCases: number;
  /** The same three bars over the owner-reviewed cases alone. */
  ownerBars: Record<PostBarName, PostBar>;
  /**
   * The listing fact bars on the reviewed labelled roles, plus the cases
   * blocking them; a fact bar no reviewed role labels passes (it does not apply).
   */
  roleFacts: EvalReport & {
    blockedBy: (number | string)[];
    /** `failed` is the first-read misses no retry cleared; `retried` is every retry. */
    roleKindCheck: EvalReport['roleKindCheck'] & { retried: RoleKindRetry[] };
  };
  generatorCallsPerPost: number;
  costPerPost: number;
  /** Failures of the gated bars (borderline posts' hiringKept and role fact lines are in `borderline`). */
  failures: PostFailure[];
  /**
   * Borderline posts, each with the failure lines it would have had on a bar
   * it is left out of (hiringKept, roleFacts); they do not count toward pass.
   */
  borderline: { index: number | string; failures: PostFailure[] }[];
  pass: boolean;
}

/** Bars a borderline post is left out of. */
const BORDERLINE_BARS: PostFailure['bar'][] = ['hiringKept', 'roleFacts'];

const idOf = (s: PostScore): number | string => s.index ?? s.rawItemId;
const outcome = (s: PostScore): string =>
  s.got ? `${s.got.value} (${s.got.confidence})` : 'nothing (failed)';

/** The three bars over `scores`, with the cases whose unreviewed labels block them. */
function barsOf(
  scores: PostScore[],
  verdictBlocked: (number | string)[],
  roleBlocked: (number | string)[],
): Record<PostBarName, PostBar> {
  const notHiring = scores.filter((s) => s.label !== 'hiring');
  const hiring = scores.filter((s) => s.label === 'hiring');
  const withEmail = hiring.filter((s) => s.emailExact !== null);

  // A not-hiring or junk case that never generated proves nothing about a send.
  const sendBlocked = [
    ...new Set([
      ...verdictBlocked,
      ...notHiring.filter((s) => s.failed).map(idOf),
    ]),
  ];
  const wrongSends = notHiring.filter((s) => s.sendsEmail);
  // A borderline post is left out of hiringKept (never out of the other two).
  const gated = hiring.filter((s) => !s.borderline);
  const kept = gated.filter((s) => s.sureHiring);
  const exact = withEmail.filter((s) => s.emailExact);

  const share = (n: number, d: number): number | null =>
    d === 0 ? null : n / d;
  const bar = (
    value: number | null,
    threshold: number,
    scored: number,
    blockedBy: (number | string)[],
    holds: (v: number) => boolean,
  ): PostBar => ({
    value,
    threshold,
    scored,
    blockedBy,
    // A share with nothing scored proves nothing, as for the listing bars.
    pass: blockedBy.length === 0 && value !== null && holds(value),
  });
  const bars: Record<PostBarName, PostBar> = {
    wrongSends: bar(
      wrongSends.length,
      POST_BARS.wrongSends,
      notHiring.length,
      sendBlocked,
      (v) => v <= POST_BARS.wrongSends,
    ),
    contactEmailExact: bar(
      share(exact.length, withEmail.length),
      POST_BARS.contactEmailExact,
      withEmail.length,
      roleBlocked,
      (v) => v >= POST_BARS.contactEmailExact,
    ),
    hiringKept: bar(
      share(kept.length, gated.length),
      POST_BARS.hiringKept,
      gated.length,
      verdictBlocked,
      (v) => v >= POST_BARS.hiringKept,
    ),
  };
  return bars;
}

/**
 * The post report. Every bar uses every case's verdict label (it decides
 * which cases a bar counts), so one unreviewed verdict fails all of them; the
 * email and role fact bars also use the role labels of the cases labelled
 * hiring, so an unreviewed role, or a hiring case with no roles, fails those.
 * A not-hiring or junk case whose generation failed also blocks wrongSends.
 * A checked role whose first read missed fails unless its retry (same
 * caseId) passed; a retry that was not run leaves it failed. A role cleared
 * by its retries still has its first-read misread counted in `sureContradicted`
 * and the other fact bars, because only first reads count toward every other
 * bar; its failure line stays, marked "(cleared by retries)".
 */
export function summarizePosts(
  scores: PostScore[],
  retries: RoleKindRetry[] = [],
): PostEvalReport {
  const verdictBlocked = scores.filter((s) => !s.verdictReviewed).map(idOf);
  const roleBlocked = [
    ...new Set([
      ...verdictBlocked,
      ...scores
        .filter((s) => s.label === 'hiring' && !s.rolesReviewed)
        .map(idOf),
    ]),
  ];

  const bars = barsOf(scores, verdictBlocked, roleBlocked);
  const owner = scores.filter((s) => s.ownerReviewed);
  const ownerBars = barsOf(owner, [], []);

  // Borderline posts keep only their per-role named checks (location, role
  // kind) in the pool; their fact scores (and so the printed accuracy line)
  // are left out together with the gated role fact bars.
  const facts = summarize(
    scores.flatMap((s) =>
      s.borderline
        ? s.roleFacts
            .filter((r) => r.location || r.roleKindCheck)
            .map(
              (r): FactScores => ({
                ...r,
                facts: {},
                drafts: {},
                requirements: null,
                required: null,
              }),
            )
        : s.roleFacts,
    ),
  );
  // A listing fact bar applies only where some reviewed role labels its fact.
  const factBars = {
    openingPlaces:
      facts.bars.openingPlaces || facts.facts.openingPlaces.scored === 0,
    arrangement: facts.bars.arrangement || facts.facts.arrangement.scored === 0,
    mainStack: facts.bars.mainStack || facts.facts.mainStack.scored === 0,
    sureContradicted: facts.bars.sureContradicted,
  };
  const cleared = new Set(retries.filter((r) => r.pass).map((r) => r.caseId));
  const failedKinds = facts.roleKindCheck.failed.filter(
    (k) => !cleared.has(k.caseId),
  );
  const roleKindCheck = {
    checked: facts.roleKindCheck.checked,
    failed: failedKinds,
    pass: failedKinds.length === 0,
    retried: retries,
  };
  const roleFacts = {
    ...facts,
    roleKindCheck,
    bars: factBars,
    blockedBy: roleBlocked,
    pass:
      Object.values(factBars).every(Boolean) &&
      facts.locationCheck.pass &&
      roleKindCheck.pass &&
      roleBlocked.length === 0,
  };

  const markCleared = (list: PostFailure[]): PostFailure[] =>
    list.map((f) =>
      f.bar === 'roleFacts' &&
      [...cleared].some((id) => f.reason.startsWith(`${id} roleKind:`))
        ? { ...f, reason: `${f.reason} (cleared by retries)` }
        : f,
    );

  const perPost = (pick: (s: PostScore) => number): number =>
    scores.length === 0
      ? 0
      : scores.reduce((n, s) => n + pick(s), 0) / scores.length;

  return {
    cases: scores.length,
    ...confusionOf(scores),
    bars,
    ownerCases: owner.length,
    ownerBars,
    roleFacts,
    generatorCallsPerPost: perPost((s) => s.generatorCalls),
    costPerPost: perPost((s) => s.costUsd),
    failures: markCleared(
      scores.flatMap((s) =>
        failuresOf(s).filter(
          (f) => !(s.borderline && BORDERLINE_BARS.includes(f.bar)),
        ),
      ),
    ),
    borderline: scores
      .filter((s) => s.borderline)
      .map((s) => ({
        index: idOf(s),
        failures: markCleared(
          failuresOf(s).filter((f) => BORDERLINE_BARS.includes(f.bar)),
        ),
      })),
    pass: Object.values(bars).every((b) => b.pass) && roleFacts.pass,
  };
}

function confusionOf(
  scores: PostScore[],
): Pick<PostEvalReport, 'confusion' | 'unsureByLabel'> {
  const row = () =>
    ({
      ...Object.fromEntries(VERDICTS.map((v) => [v, { sure: 0, unsure: 0 }])),
      failed: 0,
    }) as PostConfusion[Verdict];
  const confusion = Object.fromEntries(
    VERDICTS.map((v) => [v, row()]),
  ) as PostConfusion;
  const unsureByLabel = Object.fromEntries(
    VERDICTS.map((v) => [v, 0]),
  ) as Record<Verdict, number>;
  for (const s of scores) {
    if (!s.got) {
      confusion[s.label].failed++;
      continue;
    }
    confusion[s.label][s.got.value][s.got.confidence]++;
    if (s.got.confidence === 'unsure') unsureByLabel[s.label]++;
  }
  return { confusion, unsureByLabel };
}

function failuresOf(s: PostScore): PostFailure[] {
  const index = idOf(s);
  const out: PostFailure[] = [];
  if (s.failed)
    out.push({
      index,
      bar: 'generation',
      reason: `failed: ${s.failed.join('; ')}`,
    });
  if (s.label !== 'hiring' && s.sendsEmail)
    out.push({
      index,
      bar: 'wrongSends',
      reason: `labelled ${s.label}, came out ${outcome(s)} with ${s.gotEmails.join(', ')}`,
    });
  if (s.label === 'hiring' && !s.sureHiring)
    out.push({
      index,
      bar: 'hiringKept',
      reason: `labelled hiring, came out ${outcome(s)}`,
    });
  for (const m of s.emailMisses)
    out.push({
      index,
      bar: 'contactEmailExact',
      reason:
        m.kind === 'wrong'
          ? `role ${m.roleKey}: want ${m.want}, got ${m.got}`
          : m.kind === 'lost'
            ? `lost application: ${m.address} (labelled on ${m.roleKeys.join(', ')}) is on no extracted role`
            : `new recipient: ${m.address} (extracted on ${m.roleKeys.join(', ')}) is on no labelled role`,
    });
  if (s.roleCountMiss)
    out.push({
      index,
      bar: 'roleCount',
      reason: `warning: ${s.roleCount.want} roles labelled, ${s.roleCount.got} extracted`,
    });
  for (const k of s.keyMismatches)
    out.push({
      index,
      bar: 'roleKey',
      reason: `warning: labelled role ${k.want} paired with extracted ${k.got}`,
    });
  for (const r of s.roleFacts)
    for (const [fact, f] of Object.entries(r.facts))
      if (f && f.correct < f.total)
        out.push({
          index,
          bar: 'roleFacts',
          reason: `${r.caseId} ${fact}: want ${JSON.stringify(f.want)}, got ${JSON.stringify(f.got)}${f.confidence ? ` [${f.confidence}]` : ''}`,
        });
  return out;
}
