import { z } from 'zod';
import { stackIssues } from '../../processor/rules/stack';
import {
  openingSchema,
  placeSchema,
  type Place,
} from '../../processor/schema/extraction';
import { confidenceSchema } from '../../processor/schema/fact';
import {
  SCOPE_KINDS,
  languageSchema,
  rangeSchema,
  salarySchema,
  techStackSchema,
  timezoneSchema,
  workAuthorizationSchema,
} from '../../processor/schema/shared';

export type FactSource = 'description' | 'linkedin';
export type Timezone = z.infer<typeof timezoneSchema>;
/** A processor place: a city carries `{ name, countryCode | null, cityId | null }`. */
export type ResolvedPlaceOrCity = Place;

export interface SourcedFact<T> {
  value: T | null;
  confidence: 'sure' | 'unsure';
  source: FactSource;
  quote: string;
}

const factSourceSchema = z.enum(['description', 'linkedin']);

const sourcedFactSchema = <T extends z.ZodType>(value: T) =>
  z.strictObject({
    value: value.nullable(),
    confidence: confidenceSchema,
    source: factSourceSchema,
    quote: z.string(),
  });

export { SCOPE_KINDS };
export type ScopeKind = (typeof SCOPE_KINDS)[number];

/** Who can be hired for the opening's remote work. */
export const hiringScopeSchema = z.strictObject({
  kind: z.enum(SCOPE_KINDS),
  /** Non-empty exactly for `stated` and `hinted`; never worldwide. */
  places: z.array(placeSchema),
  /** The words that set the scope; '' for `unstated`. */
  quote: z.string(),
});
export type HiringScope = z.infer<typeof hiringScopeSchema>;

/**
 * The processor opening, with where each part came from in place of who decided it:
 * its arrangement, its places and its scope can come from different sources.
 * `confidence` describes the description-sourced parts; a part from the listing is sure.
 */
const factOpeningSchema = openingSchema.omit({ decidedBy: true }).extend({
  places: z.array(placeSchema),
  scope: hiringScopeSchema,
  /**
   * The listing's places on a remote-only opening whose description left the scope
   * `unstated`: where the listing says the job is, never a hiring limit. Empty
   * everywhere else; facts stored before it read as empty.
   */
  listedPlaces: z.array(placeSchema).default([]),
  arrangementSource: factSourceSchema,
  placesSource: factSourceSchema,
  scopeSource: factSourceSchema,
});

/** An opening's cross-field problems, with paths relative to the opening. */
function factOpeningIssues(o: {
  scope: HiringScope;
  timezones: readonly { fromUtc: number; toUtc: number }[];
}): { code: 'custom'; path: (string | number)[]; message: string }[] {
  const issues: {
    code: 'custom';
    path: (string | number)[];
    message: string;
  }[] = [];
  const hasPlaces = o.scope.kind === 'stated' || o.scope.kind === 'hinted';
  if (hasPlaces !== o.scope.places.length > 0) {
    issues.push({
      code: 'custom',
      path: ['scope', 'places'],
      message:
        'scope.places is non-empty exactly when kind is stated or hinted',
    });
  }
  if (o.scope.places.some((p) => p.kind === 'worldwide')) {
    issues.push({
      code: 'custom',
      path: ['scope', 'places'],
      message: 'scope.places never contains worldwide',
    });
  }
  o.timezones.forEach((tz, j) => {
    if (tz.fromUtc > tz.toUtc) {
      issues.push({
        code: 'custom',
        path: ['timezones', j, 'fromUtc'],
        message: 'fromUtc must be <= toUtc',
      });
    }
  });
  return issues;
}

/** A salary whose currency may be unknown (dropped by `cleanCurrency`); amounts are kept. */
const factSalarySchema = salarySchema.extend({
  currency: salarySchema.shape.currency.nullable(),
});

export const jobFactsDocumentSchema = z
  .strictObject({
    version: z.number().int().positive(),
    position: sourcedFactSchema(
      z.strictObject({ roleKind: z.string().min(1), title: z.string() }),
    ),
    isSoftwareEngineeringRole: sourcedFactSchema(z.boolean()),
    seniority: sourcedFactSchema(z.string().min(1)),
    yearsRequired: sourcedFactSchema(rangeSchema),
    contractType: sourcedFactSchema(z.string().min(1)),
    /** Display only: the matcher never reads it. */
    engagement: sourcedFactSchema(z.string().min(1)),
    /** Display only: the matcher never reads it. */
    contractMonths: sourcedFactSchema(z.number().positive()),
    requiredLanguages: sourcedFactSchema(z.array(languageSchema)),
    workAuthorization: sourcedFactSchema(workAuthorizationSchema),
    techStack: sourcedFactSchema(techStackSchema),
    arrangement: sourcedFactSchema(z.string().min(1)),
    openings: z.array(factOpeningSchema).min(1),
    salary: sourcedFactSchema(factSalarySchema),
    closed: z.boolean(),
    /**
     * One per entry of the job's `places` list, in order, with the place it resolved to:
     * which source each place came from. Empty when the job has no list (one place, read
     * from its columns); facts stored before the list existed read as empty.
     */
    listingPlaces: z
      .array(
        z.strictObject({
          rawItemId: z.string(),
          place: placeSchema.nullable(),
        }),
      )
      .default([]),
    /** Display only: places that describe the company, never the job's location. */
    companyLocation: z.strictObject({
      places: z.array(placeSchema),
      quote: z.string(),
    }),
    /** Detected from the description text by code; never from a model. */
    postingLanguages: z.strictObject({
      /** ISO 639-1. */
      codes: z.array(z.string().length(2)),
      /** Sets of close relatives the detector could not tell apart, each sorted. */
      closeCalls: z.array(z.array(z.string().length(2)).min(1)).default([]),
      confident: z.boolean(),
    }),
  })
  .superRefine((doc, ctx) => {
    const years = doc.yearsRequired.value;
    if (years?.min != null && years.max != null && years.max < years.min) {
      ctx.addIssue({
        code: 'custom',
        path: ['yearsRequired', 'value', 'max'],
        message: 'max must be >= min',
      });
    }
    if (doc.techStack.value) {
      for (const issue of stackIssues(doc.techStack.value)) {
        ctx.addIssue({
          code: 'custom',
          path: ['techStack', 'value', ...issue.path],
          message: issue.message,
        });
      }
    }
    doc.openings.forEach((o, i) => {
      for (const issue of factOpeningIssues(o)) {
        ctx.addIssue({ ...issue, path: ['openings', i, ...issue.path] });
      }
    });
  });

/** The facts the matcher reads, combined from the description and the listing. */
export type JobFactsDocument = z.infer<typeof jobFactsDocumentSchema>;
export type FactOpening = z.infer<typeof factOpeningSchema>;
export type FactSalary = z.infer<typeof factSalarySchema>;
