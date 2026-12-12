import { z } from 'zod';
import { stackIssues } from '../rules/stack';
import { LIST_NAMES } from '../vocab/lists';
import {
  type ExtractionDocumentV3,
  extractionDocumentV3Schema,
} from './extraction-v3';
import {
  type ExtractionDocumentV4,
  extractionDocumentV4Schema,
} from './extraction-v4';
import {
  type ExtractionDocumentV1,
  extractionDocumentV1Schema,
} from './extraction-v1';
import {
  type ExtractionDocumentV2,
  extractionDocumentV2Schema,
} from './extraction-v2';
import { confidenceSchema, decidedBySchema, factSchema } from './fact';
import {
  languageSchema,
  namedPlaceSchema,
  placeSchema,
  rangeSchema,
  salarySchema,
  scopeSchema,
  techStackSchema,
  termSchema,
  timezoneSchema,
  workAuthorizationSchema,
} from './shared';

/** Bump on any change to the document shape. Stored with each extraction. */
export const EXTRACTION_SCHEMA_VERSION = 5;

/**
 * The stored schema versions facts are built from: v5 is read as is, v4 and v3
 * (the same openings) are translated (`facts/rules/combine.ts`).
 */
export const FACTS_SCHEMA_VERSIONS: readonly number[] = [3, 4, 5];

/**
 * The schema versions a job is matchable on (`matcher.repository` `matchable()`):
 * the one before the current, whose facts are translated, then the current one.
 * Every one must be in `FACTS_SCHEMA_VERSIONS` (checked in extraction.spec).
 */
export const MATCHABLE_SCHEMA_VERSIONS = [4, 5] as const;

export { placeSchema };

/**
 * One set of terms people can apply on. `places` is where the work is done
 * (the office or site, for hybrid and onsite; empty for remote-only work);
 * `scope` is who can be hired for the remote work.
 */
export const openingSchema = z.strictObject({
  arrangements: z.array(z.string().min(1)).min(1),
  places: z.array(namedPlaceSchema),
  scope: scopeSchema,
  timezones: z.array(timezoneSchema),
  quote: z.string(),
  confidence: confidenceSchema,
  decidedBy: decidedBySchema,
});

/** Places that describe only the company (headquarters, offices, markets); display only. */
export const companyLocationSchema = z.strictObject({
  places: z.array(namedPlaceSchema),
  quote: z.string(),
});

const unmatchedSchema = z.strictObject({
  list: z.enum([...LIST_NAMES, 'cities']),
  text: z.string(),
  at: z.string(),
});

export const extractionDocumentSchema = z
  .strictObject({
    position: factSchema(
      z.strictObject({ roleKind: z.string().min(1), title: z.string() }),
    ),
    isSoftwareEngineeringRole: factSchema(z.boolean()),
    seniority: factSchema(z.string().min(1)),
    yearsRequired: factSchema(rangeSchema),
    arrangement: factSchema(z.string().min(1)),
    openings: z.array(openingSchema).min(1),
    companyLocation: companyLocationSchema,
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
      for (const issue of openingIssues(o)) {
        ctx.addIssue({ ...issue, path: ['openings', i, ...issue.path] });
      }
    });
  });

/**
 * Every place of a document, with its path: each opening's places and scope
 * places, then the company location's. The places are the document's own
 * objects, so a caller may set a city's id in place.
 */
export function documentPlaces(doc: {
  openings: readonly {
    places: readonly NamedPlace[];
    scope: { places: readonly NamedPlace[] };
  }[];
  companyLocation: { places: readonly NamedPlace[] };
}): { place: NamedPlace; path: string }[] {
  const out: { place: NamedPlace; path: string }[] = [];
  doc.openings.forEach((o, i) => {
    o.places.forEach((place, j) =>
      out.push({ place, path: `openings.${i}.places.${j}` }),
    );
    o.scope.places.forEach((place, j) =>
      out.push({ place, path: `openings.${i}.scope.places.${j}` }),
    );
  });
  doc.companyLocation.places.forEach((place, j) =>
    out.push({ place, path: `companyLocation.places.${j}` }),
  );
  return out;
}

/** An opening's cross-field problems, with paths relative to the opening. */
export function openingIssues(o: {
  scope: { kind: string; places: readonly unknown[] };
  timezones: readonly { fromUtc: number; toUtc: number }[];
}): { code: 'custom'; path: (string | number)[]; message: string }[] {
  const issues: {
    code: 'custom';
    path: (string | number)[];
    message: string;
  }[] = [];
  const placed = o.scope.kind === 'stated' || o.scope.kind === 'hinted';
  if (placed !== o.scope.places.length > 0) {
    issues.push({
      code: 'custom',
      path: ['scope', 'places'],
      message:
        'scope.places is non-empty exactly when kind is stated or hinted',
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

export type ExtractionDocument = z.infer<typeof extractionDocumentSchema>;

/** A stored `job_extractions.data`, read as the version it was written in. */
export type StoredDocument =
  | { version: 5; document: ExtractionDocument }
  | { version: 4; document: ExtractionDocumentV4 }
  | { version: 3; document: ExtractionDocumentV3 }
  | { version: 2; document: ExtractionDocumentV2 }
  | { version: 1; document: ExtractionDocumentV1 };

/** Reads stored `data` as v5, then v4, v3, v2 and v1 for old rows; null when none reads it. */
export function parseStoredDocument(data: unknown): StoredDocument | null {
  const v5 = extractionDocumentSchema.safeParse(data);
  if (v5.success) return { version: 5, document: v5.data };
  const v4 = extractionDocumentV4Schema.safeParse(data);
  if (v4.success) return { version: 4, document: v4.data };
  const v3 = extractionDocumentV3Schema.safeParse(data);
  if (v3.success) return { version: 3, document: v3.data };
  const v2 = extractionDocumentV2Schema.safeParse(data);
  if (v2.success) return { version: 2, document: v2.data };
  const v1 = extractionDocumentV1Schema.safeParse(data);
  if (v1.success) return { version: 1, document: v1.data };
  return null;
}
/** Any stored place, `worldwide` included (v1–v4 and facts). */
export type Place = z.infer<typeof placeSchema>;
/** A region, country or city: the places a v5 document holds. */
export type NamedPlace = z.infer<typeof namedPlaceSchema>;
export type Opening = z.infer<typeof openingSchema>;
export type CompanyLocation = z.infer<typeof companyLocationSchema>;
export type Term = z.infer<typeof termSchema>;
export type { Requirement, RequirementGroup, TechStack } from './shared';
export type UnmatchedTerm = z.infer<typeof unmatchedSchema>;
