import { z } from 'zod';
import { confidenceSchema } from './fact';

/** Every place a stored extraction may hold; v1–v4 openings may hold `worldwide`. */
export const placeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('worldwide') }),
  z.strictObject({ kind: z.literal('region'), code: z.string().min(1) }),
  z.strictObject({ kind: z.literal('country'), code: z.string().min(1) }),
  z.strictObject({
    kind: z.literal('city'),
    name: z.string().min(1),
    countryCode: z.string().nullable(),
    cityId: z.string().nullable(),
  }),
]);

/**
 * A region, country or city: every place a version 5 extraction holds.
 * "Anyone in the world" is a scope (`anywhere`), never a place.
 */
export const namedPlaceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('region'), code: z.string().min(1) }),
  z.strictObject({ kind: z.literal('country'), code: z.string().min(1) }),
  z.strictObject({
    kind: z.literal('city'),
    name: z.string().min(1),
    countryCode: z.string().nullable(),
    cityId: z.string().nullable(),
  }),
]);

/** Who can be hired for an opening's remote work. */
export const SCOPE_KINDS = [
  'anywhere',
  'stated',
  'hinted',
  'unstated',
] as const;

/**
 * An opening's hiring scope. `places` is non-empty exactly for `stated` and
 * `hinted` (checked by the document, so the model output stays a plain JSON
 * schema); `quote` is the words that set it, '' for `unstated`.
 */
export const scopeSchema = z.strictObject({
  kind: z.enum(SCOPE_KINDS),
  places: z.array(namedPlaceSchema),
  quote: z.string(),
});

export const utcOffset = z.number().min(-12).max(14);

export const timezoneSchema = z.strictObject({
  fromUtc: utcOffset,
  toUtc: utcOffset,
  label: z.string().min(1),
});

export const termSchema = z.strictObject({
  text: z.string().min(1),
  code: z.string().nullable(),
});

/** The contract's `SkillDomain` codes, the same values `query_search_builders.domain` uses. */
export const SKILL_DOMAINS = [
  'backend',
  'frontend',
  'fullstack',
  'mobile',
  'devops',
  'data',
  'ml',
  'security',
  'qa',
] as const;

/** The importance a requirement of each kind may have, inclusive. */
export const IMPORTANCE_BANDS = {
  main: [8, 10],
  must: [5, 9],
  nice: [1, 4],
} as const;

/** "3+ years" -> `{ min: 3, max: null }`; "3-5 years" -> `{ min: 3, max: 5 }`. */
export const rangeSchema = z.strictObject({
  min: z.number().nonnegative().nullable(),
  max: z.number().nonnegative().nullable(),
});

/** One technology the posting asks for. Requirements sharing a `group` are alternatives. */
export const requirementSchema = z.strictObject({
  technology: termSchema,
  kind: z.enum(['main', 'must', 'nice']),
  importance: z.number().int().min(1).max(10),
  domain: z.enum(SKILL_DOMAINS).nullable(),
  years: rangeSchema.nullable(),
  quote: z.string(),
  confidence: confidenceSchema,
  group: z.string().min(1).nullable(),
});

/** A group is satisfied when `min` of its members are. */
export const requirementGroupSchema = z.strictObject({
  id: z.string().min(1),
  min: z.number().int().min(1),
});

export const techStackSchema = z.strictObject({
  requirements: z.array(requirementSchema),
  groups: z.array(requirementGroupSchema),
});

export type Requirement = z.infer<typeof requirementSchema>;
export type RequirementGroup = z.infer<typeof requirementGroupSchema>;
export type TechStack = z.infer<typeof techStackSchema>;

export const languageSchema = z.strictObject({
  lang: z.string().regex(/^[a-z]{2}$/),
  level: z.enum(['native', 'fluent', 'working']),
  quote: z.string(),
});

export const salarySchema = z.strictObject({
  min: z.number().int().nullable(),
  max: z.number().int().nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  period: z.enum(['hour', 'day', 'month', 'year']),
});

export const workAuthorizationSchema = z.strictObject({
  requirements: z.array(
    z.strictObject({
      kind: z.enum(['work-permit', 'citizenship', 'residency', 'clearance']),
      place: z.string().min(1),
    }),
  ),
  sponsorship: z.enum(['yes', 'no', 'unstated']),
});
