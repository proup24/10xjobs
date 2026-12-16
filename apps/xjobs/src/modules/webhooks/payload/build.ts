import { checkLines, type Labels } from '@xjobs/database/matches';
import { WEBHOOK_CONFIG } from '../config/webhooks.config';

/** What the payload is built from: one delivery's match, profile and job, as read from the database. */
export interface PayloadInput {
  profile: { id: string; position: string };
  /** Null only for an `emailed` delivery with no match (a hand send for a Junk role). */
  match: {
    id: string;
    /** `job_matches.checks`, as stored. */
    checks: unknown;
    unverified: boolean;
    /** `job_matches.stackMissing`; null when the stack check did not pass, or decided before it. */
    stackMissing: number | null;
    /** `job_matches.locationTier`; null on a match decided before tiers. */
    locationTier: 1 | 2 | 3 | 4 | null;
    /**
     * `job_matches.fitSources`: the raw items of the job's places that fit the profile, set only
     * when some but not all of a job's places fit; null (or unset) otherwise.
     */
    fitSources?: string[] | null;
    trigger: WebhookTrigger;
  } | null;
  /** The sent email of an `emailed` delivery (`email_sends`); unset or null otherwise. */
  email?: {
    address: string;
    sentAt: Date;
    source: 'auto' | 'hand';
    threadId: string | null;
  } | null;
  /** Why a `not_emailed` delivery's email did not go; unset or null otherwise. */
  notEmailed?: { reason: string } | null;
  job: {
    id: string;
    /** `normalized_jobs.kind`: a listing, or a role named in a social post. */
    kind: 'job' | 'post_role';
    title: string | null;
    companyName: string | null;
    companyUrl: string | null;
    postingUrl: string;
    applyUrl: string | null;
    postedAt: Date | null;
    firstSeenAt: Date;
    descriptionText: string | null;
    /**
     * `normalized_jobs.places` as stored (PlaceEntry[]: one per source, first seen first); null
     * (or unset) for a post role or a job not yet rebuilt with places.
     */
    places?: unknown;
  };
  /** The job's `job_facts.facts` document (raw, with codes); null when the job has no facts row. */
  facts: unknown;
  /** A post role's post, as stored; null for a listing. */
  post: {
    /** The post job's `postingUrl`. */
    url: string | null;
    /** The post job's `postSources.sources`. */
    sources: unknown;
    /** The role's `howToApply` in its post's current post extraction; null when missing. */
    howToApply: unknown;
  } | null;
}

export type WebhookTrigger = 'decision' | 'review' | 'emailed' | 'not_emailed';

export interface PayloadContext {
  deliveryId: string;
  createdAt: Date;
  /** `WEB_APP_URL`; null when unset. */
  webAppUrl: string | null;
}

export interface WebhookPayloadV1 {
  version: 1;
  event: 'match.qualified' | 'post.applied' | 'test';
  deliveryId: string;
  createdAt: string;
  profile: { id: string; position: string; label: string | null };
  trigger: WebhookTrigger;
  /** Null only for a `post.applied` of a hand send that has no match. */
  match: {
    id: string;
    unverified: boolean;
    /**
     * How many of the job's main and must technologies you do not have, on a stack pass; null
     * when the stack check did not pass, or the match was decided before the count.
     */
    stackMissing: number | null;
    /**
     * The job's main and must technologies you do not have, labelled, in reading order (a group
     * reads "C# or .NET"); empty when none, or when the match has no stack detail.
     */
    missing: string[];
    /**
     * The location tier: 1 open anywhere, or open to where you live or can work, or a hybrid or
     * onsite fit; 2 region not stated or not recognised; 3 limited to one of your OK-too places
     * (the form may ask for work authorization); 4 anything else (not qualified on location);
     * null decided before tiers.
     */
    locationTier: 1 | 2 | 3 | 4 | null;
    reasons: {
      check: string;
      outcome: 'pass' | 'fail' | 'unknown';
      summary: string;
    }[];
  } | null;
  /** The email sent for a `post.applied`; null in every other payload. */
  email: {
    address: string;
    sentAt: string;
    source: 'auto' | 'hand';
    threadId: string | null;
  } | null;
  job: {
    id: string;
    /** Where the job was found: a job board listing, or a role named in a social post. */
    source: 'job_board' | 'social_post';
    title: string | null;
    company: { name: string | null; url: string | null };
    /**
     * When only some of the job's places fit the profile, `postingUrl` and `applyUrl` are the
     * earliest posted fitting place's; otherwise the job's.
     */
    postingUrl: string;
    applyUrl: string | null;
    postedAt: string | null;
    firstSeenAt: string;
    /** Every place the role is posted in, first seen first; empty when the job has no places list. */
    places: PayloadPlace[];
    locations: { arrangement: string | null; places: string[] }[] | null;
    seniority: string | null;
    contractType: string | null;
    salary: {
      min: number | null;
      max: number | null;
      currency: string | null;
      period: string | null;
    } | null;
    techStack: string[] | null;
    languages: string[] | null;
    description: string | null;
  };
  /** The social post a post role was found in; null for a listing. */
  post: {
    url: string | null;
    /** Who wrote the post (a share's original author); null when unknown. */
    author: PostPerson | null;
    /** Who shared it, in the order the shares were seen. */
    sharers: PostPerson[];
    howToApply: { kinds: string[]; email: string | null; links: string[] };
    /** Always false: a rescued post sends no webhook. */
    rescued: false;
    /** Why the application email did not go (trigger `not_emailed`); null otherwise. */
    notEmailed: { reason: string } | null;
  } | null;
  links: { match: string | null };
}

export interface PayloadPlace {
  /** The posting's location text, as the source gave it. */
  location: string | null;
  applyUrl: string | null;
  postingUrl: string;
  closed: boolean;
}

export interface PostPerson {
  name: string | null;
  /** Their LinkedIn profile or company page. */
  url: string | null;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null =>
  typeof v === 'string' && v !== '' ? v : null;
/** The facts' "not stated" sentinel is an unknown, so it is null in the payload. */
const known = (v: unknown): string | null => {
  const s = str(v);
  return s === 'unstated' ? null : s;
};
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => str(x) !== null) : [];
const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/** A stored place entry, with what the payload and the fitting-place choice read. */
interface StoredPlace extends PayloadPlace {
  rawItemId: string;
  postedAt: string | null;
  firstSeenAt: string;
}

/** `normalized_jobs.places`, keeping the well-formed entries; empty when null. */
function storedPlaces(v: unknown): StoredPlace[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((e) => {
    if (!isObject(e)) return [];
    const rawItemId = str(e.rawItemId);
    const postingUrl = str(e.postingUrl);
    const firstSeenAt = str(e.firstSeenAt);
    if (!rawItemId || !postingUrl || !firstSeenAt) return [];
    return [
      {
        rawItemId,
        location: str(e.location),
        applyUrl: str(e.applyUrl),
        postingUrl,
        closed: e.closed === true,
        postedAt: str(e.postedAt),
        firstSeenAt,
      },
    ];
  });
}

/**
 * The place a user's automation applies through: of the places that fit the profile
 * (`fitSources`), an open one before a closed one, then the earliest posted (no posted
 * time last), then the earliest first seen. Null when the match has no fitting sources
 * or none of them is listed.
 */
function fittingPlace(
  places: StoredPlace[],
  fitSources: string[] | null | undefined,
): StoredPlace | null {
  if (!fitSources || fitSources.length === 0) return null;
  const fit = new Set(fitSources);
  const time = (v: string | null) => (v ? Date.parse(v) : Infinity);
  const [first] = places
    .filter((p) => fit.has(p.rawItemId))
    .sort(
      (a, b) =>
        Number(a.closed) - Number(b.closed) ||
        time(a.postedAt) - time(b.postedAt) ||
        time(a.firstSeenAt) - time(b.firstSeenAt),
    );
  return first ?? null;
}

/** A fact's value, or null when the fact is missing or JSON null. */
function factValue(facts: unknown, field: string): unknown {
  if (!isObject(facts)) return null;
  const fact = facts[field];
  return isObject(fact) ? (fact.value ?? null) : null;
}

const labelOf = (list: Labels[keyof Labels], code: string): string =>
  list.find((o) => o.value === code)?.label ?? code;

function placeName(place: unknown, labels: Labels): string | null {
  if (!isObject(place)) return null;
  switch (place.kind) {
    case 'worldwide':
      return 'Worldwide';
    case 'region': {
      const code = str(place.code);
      return code && labelOf(labels.regions, code);
    }
    case 'country': {
      const code = str(place.code);
      return code && labelOf(labels.countries, code);
    }
    case 'city': {
      const id = str(place.cityId);
      const known = id && labels.cities.find((c) => c.value === id)?.label;
      return known || str(place.name);
    }
    default:
      return null;
  }
}

/**
 * An opening's places as the payload has always meant them: its office places, then who it
 * hires remotely (a stated or hinted scope's places; a scope open anywhere reads as a
 * worldwide place). Facts built before scopes held the remote places in `places` already.
 */
function openingPlaces(o: Record<string, unknown>): unknown[] {
  const office = Array.isArray(o.places) ? o.places : [];
  const scope = isObject(o.scope) ? o.scope : null;
  if (!scope) return office;
  if (scope.kind === 'anywhere') return [...office, { kind: 'worldwide' }];
  if (
    (scope.kind === 'stated' || scope.kind === 'hinted') &&
    Array.isArray(scope.places)
  )
    return [...office, ...scope.places];
  return office;
}

/** One entry per arrangement of each opening; null when the job's openings are unknown. */
function locations(facts: unknown, labels: Labels) {
  const openings = isObject(facts) ? facts.openings : null;
  if (!Array.isArray(openings)) return null;
  return openings.flatMap((o) => {
    if (!isObject(o) || !Array.isArray(o.arrangements)) return [];
    const places = [
      ...new Set(
        openingPlaces(o)
          .map((p) => placeName(p, labels))
          .filter((p): p is string => p !== null),
      ),
    ];
    return o.arrangements
      .filter((a): a is string => typeof a === 'string')
      .map((arrangement) => ({
        arrangement: known(arrangement),
        places,
      }));
  });
}

function salary(facts: unknown): WebhookPayloadV1['job']['salary'] {
  const v = factValue(facts, 'salary');
  if (!isObject(v)) return null;
  return {
    min: num(v.min),
    max: num(v.max),
    currency: str(v.currency),
    period: str(v.period),
  };
}

/**
 * The stack check's `detail.missing` (StackDetail: tag codes, "a or b" for a group, raw text for
 * an uncoded requirement), each code replaced by its label.
 */
function missingLabels(checks: unknown, labels: Labels): string[] {
  if (!Array.isArray(checks)) return [];
  const stack = checks.find((c) => isObject(c) && c.rule === 'stack');
  const detail = isObject(stack) ? stack.detail : null;
  if (!isObject(detail) || !Array.isArray(detail.missing)) return [];
  const label = (code: string) =>
    labels.techs.find((t) => t.value === code)?.label ?? code;
  return detail.missing.flatMap((m) =>
    typeof m === 'string' ? [m.split(' or ').map(label).join(' or ')] : [],
  );
}

function techStack(facts: unknown): string[] | null {
  const v = factValue(facts, 'techStack');
  if (!isObject(v) || !Array.isArray(v.requirements)) return null;
  const names = v.requirements.flatMap((r) => {
    const t = isObject(r) && isObject(r.technology) ? r.technology : null;
    const name = t && (str(t.code) ?? str(t.text));
    return name ? [name] : [];
  });
  return [...new Set(names)];
}

function languages(facts: unknown): string[] | null {
  const v = factValue(facts, 'requiredLanguages');
  if (!Array.isArray(v)) return null;
  return v.flatMap((l) => {
    const lang = isObject(l) ? str(l.lang) : null;
    return lang ? [lang] : [];
  });
}

function person(v: unknown): PostPerson | null {
  if (!isObject(v)) return null;
  const p = { name: str(v.name), url: str(v.profileUrl) };
  return p.name || p.url ? p : null;
}

/**
 * The post's people, by the web app's rule (post details): each source is a plain post or a
 * share of `original`. The author is the first known original's author (or plain post's own
 * author); every share adds its sharer.
 */
function postOf(
  post: NonNullable<PayloadInput['post']>,
): NonNullable<WebhookPayloadV1['post']> {
  let author: PostPerson | null = null;
  const sharers: PostPerson[] = [];
  for (const s of Array.isArray(post.sources) ? post.sources : []) {
    if (!isObject(s)) continue;
    if (isObject(s.original)) {
      const sharer = person(s.author);
      if (sharer) sharers.push(sharer);
      author ??= person(s.original.author);
    } else {
      author ??= person(s.author);
    }
  }
  const how = isObject(post.howToApply) ? post.howToApply : {};
  return {
    url: post.url,
    author,
    sharers,
    howToApply: {
      kinds: strings(how.kinds),
      email: str(how.email),
      links: strings(how.links),
    },
    rescued: false,
    notEmailed: null,
  };
}

/**
 * The trigger, checked against what its shape needs: a decision or review has a match; an
 * emailed one has its email; a not_emailed one has its reason. A match-less input is only an
 * emailed (hand send) or not_emailed one. Anything else is a bug, never a fallback.
 */
function triggerOf(input: PayloadInput, test: boolean): WebhookTrigger {
  const { match } = input;
  const trigger =
    match?.trigger ??
    (input.email ? 'emailed' : input.notEmailed ? 'not_emailed' : null);
  if (trigger === null) throw new Error('payload input has no match or email');
  if (test && trigger !== 'decision')
    throw new Error('a test payload needs a decision match');
  if ((trigger === 'decision' || trigger === 'review') && !match)
    throw new Error(`a ${trigger} payload needs its match`);
  if (trigger === 'emailed' && !input.email)
    throw new Error('an emailed payload needs its email');
  if (trigger === 'not_emailed' && !input.notEmailed)
    throw new Error('a not_emailed payload needs its reason');
  return trigger;
}

function build(
  test: boolean,
  input: PayloadInput,
  labels: Labels,
  ctx: PayloadContext,
): WebhookPayloadV1 {
  const { job, match, profile, facts } = input;
  const trigger = triggerOf(input, test);
  const event = test
    ? 'test'
    : trigger === 'emailed'
      ? 'post.applied'
      : 'match.qualified';
  let description = job.descriptionText?.slice(
    0,
    WEBHOOK_CONFIG.maxDescriptionChars,
  );
  // Do not end on half of a surrogate pair.
  if (description && /[\uD800-\uDBFF]$/.test(description))
    description = description.slice(0, -1);
  const places = storedPlaces(job.places);
  const fitting = fittingPlace(places, match?.fitSources);
  return {
    version: 1,
    event,
    deliveryId: ctx.deliveryId,
    createdAt: ctx.createdAt.toISOString(),
    profile: {
      id: profile.id,
      position: profile.position,
      label:
        labels.positions.find((o) => o.value === profile.position)?.label ??
        null,
    },
    trigger,
    match: match && {
      id: match.id,
      unverified: match.unverified,
      stackMissing: match.stackMissing,
      missing: missingLabels(match.checks, labels),
      locationTier: match.locationTier,
      reasons: checkLines(match.checks, labels).map(({ rule, mark, text }) => ({
        check: rule,
        outcome: mark,
        summary: text,
      })),
    },
    email: input.email
      ? {
          address: input.email.address,
          sentAt: input.email.sentAt.toISOString(),
          source: input.email.source,
          threadId: input.email.threadId,
        }
      : null,
    job: {
      id: job.id,
      source: job.kind === 'post_role' ? 'social_post' : 'job_board',
      title: job.title,
      company: { name: job.companyName, url: job.companyUrl },
      postingUrl: fitting ? fitting.postingUrl : job.postingUrl,
      applyUrl: fitting?.applyUrl ?? job.applyUrl,
      postedAt: job.postedAt?.toISOString() ?? null,
      firstSeenAt: job.firstSeenAt.toISOString(),
      places: places.map(({ location, applyUrl, postingUrl, closed }) => ({
        location,
        applyUrl,
        postingUrl,
        closed,
      })),
      locations: locations(facts, labels),
      seniority: known(factValue(facts, 'seniority')),
      contractType: known(factValue(facts, 'contractType')),
      salary: salary(facts),
      techStack: techStack(facts),
      languages: languages(facts),
      description: description || null,
    },
    post:
      job.kind === 'post_role'
        ? {
            ...postOf(
              input.post ?? { url: null, sources: null, howToApply: null },
            ),
            notEmailed: input.notEmailed ?? null,
          }
        : null,
    links: {
      // A post role opens on the Social posts page; a listing on the job board.
      match: ctx.webAppUrl
        ? `${ctx.webAppUrl.replace(/\/+$/, '')}${job.kind === 'post_role' ? '/posts' : '/'}?job=${job.id}`
        : null,
    },
  };
}

/** The `match.qualified` (or, for an `emailed` delivery, `post.applied`) body, snapshotted at a delivery's first send attempt. */
export function buildMatchPayload(
  input: PayloadInput,
  labels: Labels,
  ctx: PayloadContext,
): WebhookPayloadV1 {
  return build(false, input, labels, ctx);
}

const NIL = '00000000-0000-0000-0000-000000000000';

/** Shown when the user has no qualified match to sample. */
const EXAMPLE_INPUT: PayloadInput = {
  profile: { id: NIL, position: 'backend_engineer' },
  match: {
    id: NIL,
    unverified: false,
    stackMissing: 0,
    locationTier: 1,
    trigger: 'decision',
    checks: [
      {
        rule: 'location',
        outcome: 'pass',
        reason: 'hires in EMEA, which includes where you live or can work (MA)',
      },
    ],
  },
  job: {
    id: NIL,
    kind: 'job',
    title: 'Senior Backend Engineer (example)',
    companyName: 'Example Co',
    companyUrl: 'https://example.com',
    postingUrl: 'https://example.com/jobs/1',
    applyUrl: 'https://example.com/jobs/1/apply',
    postedAt: new Date('2026-11-16T09:00:00Z'),
    firstSeenAt: new Date('2026-11-16T10:00:00Z'),
    descriptionText: 'This is an example listing sent by your test delivery.',
  },
  facts: {
    seniority: { value: 'senior' },
    contractType: { value: 'full_time' },
    salary: {
      value: { min: 80000, max: 100000, currency: 'EUR', period: 'year' },
    },
    techStack: {
      value: {
        requirements: [
          { technology: { code: 'node', text: 'Node.js' } },
          { technology: { code: 'postgres', text: 'PostgreSQL' } },
        ],
      },
    },
    requiredLanguages: { value: [{ lang: 'en', level: 'fluent' }] },
    openings: [
      {
        arrangements: ['remote'],
        places: [{ kind: 'region', code: 'EUROPE' }],
      },
    ],
  },
  post: null,
};

/** The `test` body: the user's latest qualified match as the sample, else a fixed example job. */
export function buildTestPayload(
  sample: PayloadInput | null,
  labels: Labels,
  ctx: PayloadContext,
): WebhookPayloadV1 {
  return build(true, sample ?? EXAMPLE_INPUT, labels, ctx);
}
