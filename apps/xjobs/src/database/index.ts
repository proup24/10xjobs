export { DatabaseService } from './connection.service';
export {
  contract,
  createDatabaseClient,
  createReadOnlyDatabaseClient,
} from '@xjobs/database';
export type { DatabaseClient } from '@xjobs/database';
export { DatabaseModule } from './database.module';
export {
  checkViolationMessage,
  isCheckViolation,
  isRetryableTransactionError,
  isUniqueViolation,
  rethrowConflict,
} from './errors';
export type {
  Address,
  CollectionBatchRow,
  ContactRow,
  ProfileRow,
  ProfileSkillRow,
  QuerySearchBuilderRow,
  RawItemRow,
  RawItemSightingRow,
  NormalizedVersionRow,
  NormalizedJobRow,
  NormalizedJobSourceRow,
  RawItemVersionRow,
  ProfileQuerySearchBuilderRow,
  SearchSegmentRunRow,
  UserRow,
} from '@xjobs/database';
export { toStoredAddress } from '@xjobs/database';
