import type {
  CityChangeResult,
  VocabRepository,
} from 'src/modules/processor/repositories/vocab.repository';

/** A change `db:vocab cities` makes to one city. */
export type CityChange =
  | { action: 'approve' | 'reject'; code: string }
  | { action: 'alias'; code: string; spelling: string };

export interface CityChangeDeps {
  vocab: Pick<VocabRepository, 'approveCity' | 'rejectCity' | 'aliasCity'>;
}

/** Approves, rejects or aliases a city. */
export function changeCity(
  change: CityChange,
  { vocab }: CityChangeDeps,
): Promise<CityChangeResult> {
  return change.action === 'alias'
    ? vocab.aliasCity(change.code, change.spelling)
    : change.action === 'approve'
      ? vocab.approveCity(change.code)
      : vocab.rejectCity(change.code);
}
