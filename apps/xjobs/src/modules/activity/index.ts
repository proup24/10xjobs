export { ActivityModule } from './activity.module';
export {
  ActivityRepository,
  PrismaActivityRepository,
  type SearchesState,
} from './activity.repository';
export {
  COUNTED_CHANNEL,
  pausedBuildersCte,
  pausedScopesCte,
  SEARCH_SCOPES,
  scopeOfChannel,
  type SearchScope,
} from './activity.sql';
export { SearchesController } from './searches.controller';
export { SearchesModule } from './searches.module';
