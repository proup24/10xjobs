export { normalizeForQuote, quoteFinder } from './rules/validate';
export {
  PROCESSOR_CHANNELS,
  PROCESSOR_CONFIG,
  type ProcessorConfig,
} from './config/processor.config';
export {
  PROCESSOR_CLOCK,
  ProcessorGuard,
} from './services/processor-guard.service';
export {
  createProcessorService,
  ProcessorBlockedError,
  ProcessorService,
  type ProcessOutcome,
} from './services/processor.service';
export { ProcessorModule } from './processor.module';
export {
  AutoSilenceService,
  POST_AUTO_SILENCE,
} from './services/auto-silence.service';
export {
  AutoSilenceRepository,
  PrismaAutoSilenceRepository,
  type AutoSilenceCandidate,
} from './repositories/auto-silence.repository';
export {
  type Claim,
  ProcessorRepository,
  hasLinkedInSourceSql,
  linkedInJobIds,
  type ReprocessFilter,
} from './repositories/processor.repository';
export { ExtractionModel } from './models/types';
export {
  CLAUDE_BIN,
  checkClaudeCall,
  checkClaudeInstalled,
  claudeBin,
  describeFailure,
  hasClaudeCredential,
  NO_CLAUDE_CREDENTIAL,
} from './models/claude/startup';
export {
  emailGateEvalLine,
  emailGateFields,
  emailGateKey,
  emailGateSettingsFrom,
  type EmailGateSettings,
  emailSendingOn,
} from './services/email-gate';
export { createClaudeExtractionModel } from './models/claude-extraction.model';
export {
  ClaudeAuthError,
  ModelOutputError,
  TransientModelError,
  UsageLimitError,
} from './models/errors';
