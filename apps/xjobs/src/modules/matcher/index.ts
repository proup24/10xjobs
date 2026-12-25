export type {
  CheckCounts,
  MatchCheckKind,
} from './check/check-runs.repository';
export { MATCH_CHECKS } from './check/check.config';
export { ScheduledMatchCheck } from './check/scheduled-check';
export { MATCHER_VERSION } from './config/matcher.config';
export { MatcherModule } from './matcher.module';
export {
  MatcherRepository,
  type MatchCandidate,
  type StoredMatch,
} from './repositories/matcher.repository';
export {
  MatchRequestsRepository,
  type ClaimedRequest,
  type RequestKind,
} from './requests/match-requests.repository';
export { MATCH_REQUESTS } from './requests/requests.config';
export { MatcherService, type MatchOutcome } from './services/matcher.service';
export type { Decision, MatchContext } from './rules/decide';
export type { Check, MatchJob, MatchProfile } from './rules/types';
