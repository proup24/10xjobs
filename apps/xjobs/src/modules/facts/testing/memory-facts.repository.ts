import {
  FactsRepository,
  type FactsInputs,
  type SavedFacts,
} from '../repositories/facts.repository';

/** In-memory FactsRepository for unit tests. */
export class MemoryFactsRepository extends FactsRepository {
  inputs = new Map<string, FactsInputs>();
  /** The saved rows; `builtAt` as epoch ms. */
  rows = new Map<string, Omit<SavedFacts, 'builtAt'> & { builtAt: number }>();
  conflictsByJob = new Map<string, SavedFacts['conflicts']>();
  /** Counts saves so tests can see a write that changed nothing. */
  saves = 0;

  loadInputs(jobId: string): Promise<FactsInputs | null> {
    return Promise.resolve(this.inputs.get(jobId) ?? null);
  }

  current(
    jobId: string,
  ): Promise<{ factsHash: string; factsVersion: number } | null> {
    const row = this.rows.get(jobId);
    return Promise.resolve(
      row ? { factsHash: row.factsHash, factsVersion: row.factsVersion } : null,
    );
  }

  save(row: SavedFacts): Promise<boolean> {
    const job = this.inputs.get(row.jobId);
    if (
      job?.inputVersion !== row.inputVersion ||
      job.extractionId !== row.extractionId
    )
      return Promise.resolve(false);
    this.saves += 1;
    this.rows.set(row.jobId, { ...row, builtAt: row.builtAt.getTime() });
    this.conflictsByJob.set(row.jobId, row.conflicts);
    return Promise.resolve(true);
  }
}
