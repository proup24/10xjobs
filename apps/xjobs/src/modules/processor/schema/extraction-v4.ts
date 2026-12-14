import { z } from 'zod';
import { stackIssues } from '../rules/stack';
import { LIST_NAMES } from '../vocab/lists';
import { confidenceSchema, decidedBySchema, factSchema } from './fact';
import {
  languageSchema,
  placeSchema,
  rangeSchema,
  salarySchema,
  techStackSchema,
  timezoneSchema,
  workAuthorizationSchema,
} from './shared';

/**
 * The extraction document as stored at schema version 4, kept to read
 * `job_extractions.data` rows written before version 5 replaced each opening's
 * `placeStrictness` with a hiring scope. Nothing writes this shape any more;
 * facts translate it (`facts/rules/scope.ts`).
 */

/** Every strictness a stored v1–v4 extraction may hold. */
export const PLACE_STRICTNESS = [
  'limit',
  'label',
  'mention',
  'implied',
  'unstated',
] as const;

export const openingV4Schema = z.strictObject({
  arrangements: z.array(z.string().min(1)).min(1),
  places: z.array(placeSchema),
  placeStrictness: z.enum(PLACE_STRICTNESS),
  timezones: z.array(timezoneSchema),
  quote: z.string(),
  confidence: confidenceSchema,
  decidedBy: decidedBySchema,
});

const unmatchedSchema = z.strictObject({
  list: z.enum([...LIST_NAMES, 'cities']),
  text: z.string(),
  at: z.string(),
});

export const extractionDocumentV4Schema = z
  .strictObject({
    position: factSchema(
      z.strictObject({ roleKind: z.string().min(1), title: z.string() }),
    ),
    isSoftwareEngineeringRole: factSchema(z.boolean()),
    seniority: factSchema(z.string().min(1)),
    yearsRequired: factSchema(rangeSchema),
    arrangement: factSchema(z.string().min(1)),
    openings: z.array(openingV4Schema).min(1),
    contractType: factSchema(z.string().min(1)),
    engagement: factSchema(z.string().min(1)),
    contractMonths: factSchema(z.number().positive()),
    salary: factSchema(salarySchema),
    techStack: factSchema(techStackSchema),
    requiredLanguages: factSchema(z.array(languageSchema)),
    workAuthorization: factSchema(workAuthorizationSchema),
    junkFlags: factSchema(
      z.array(z.strictObject({ code: z.string().min(1), quote: z.string() })),
    ),
    unmatched: z.array(unmatchedSchema),
    truncated: z.boolean(),
    models: z.strictObject({ generator: z.string().min(1) }),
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
      if ((o.placeStrictness === 'unstated') !== (o.places.length === 0)) {
        ctx.addIssue({
          code: 'custom',
          path: ['openings', i, 'placeStrictness'],
          message: 'placeStrictness is unstated exactly when places is empty',
        });
      }
      o.timezones.forEach((tz, j) => {
        if (tz.fromUtc > tz.toUtc) {
          ctx.addIssue({
            code: 'custom',
            path: ['openings', i, 'timezones', j, 'fromUtc'],
            message: 'fromUtc must be <= toUtc',
          });
        }
      });
    });
  });

export type ExtractionDocumentV4 = z.infer<typeof extractionDocumentV4Schema>;
export type OpeningV4 = z.infer<typeof openingV4Schema>;
