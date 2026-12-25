#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/7859a21d4d12b49d13d394911ffee63a0233a06de52b0871c6c01c279be9ed7d/contract';
import endContract from '../../snapshots/7859a21d4d12b49d13d394911ffee63a0233a06de52b0871c6c01c279be9ed7d/contract.json' with { type: 'json' };
import startContract from '../../snapshots/7859a21d4d12b49d13d394911ffee63a0233a06de52b0871c6c01c279be9ed7d/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  rawSql,
} from '@prisma/orm-postgres/migration';

// The input trigger runs only when a statement names an input column (UPDATE OF), so a sighting
// that writes only seen times does not run it. The function is unchanged. UPDATE OF fires when a
// column is named in the SET list, changed or not: it fires at least as often as a real change,
// provided no other trigger changes these columns (none does: the other BEFORE triggers on
// normalized_jobs set nothing). The list is JOB_FACT_INPUT_COLUMNS plus places, expiresAt and
// factsInputVersion. The contract does not change, so the `db` ref keeps its hash and gains the
// invariant.

const inputTrigger = String.raw`DROP TRIGGER IF EXISTS normalized_jobs_input_version ON public.normalized_jobs;
CREATE TRIGGER normalized_jobs_input_version
  BEFORE UPDATE OF "workplaceType", "countryCode", "regionCode", "city", "geoId", "location",
    "salaryMin", "salaryMax", "salaryCurrency", "salaryPeriod", "salaryProvidedByEmployer",
    "experienceLevel", "contractType", "descriptionText", "places", "expiresAt", "factsInputVersion"
  ON public.normalized_jobs
  FOR EACH ROW EXECUTE FUNCTION public.normalized_jobs_input_version();`;


export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      rawSql({
        id: 'triggers.normalized_jobs_input_version_columns',
        invariantId: 'input-trigger-columns',
        label:
          'normalized_jobs_input_version runs only when an input column is named',
        operationClass: 'data',
        target: {
          id: 'postgres',
          details: {
            schema: 'public',
            objectType: 'table',
            name: 'normalized_jobs',
          },
        },
        precheck: [],
        execute: [
          {
            description:
              'normalized_jobs_input_version runs only when an input column is named',
            sql: inputTrigger,
          },
        ],
        postcheck: [],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
