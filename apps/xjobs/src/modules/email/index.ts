export { EMAIL_CONFIG } from './config/email.config';
export { EmailModule } from './email.module';
export {
  EmailSendsRepository,
  type Claim,
  type ClaimOutcome,
  type DraftInput,
  type HoldReason,
  type OtherLanguages,
  type RuntimeState,
  type SendInput,
  type SentContent,
  type TranslationInput,
} from './repositories/email-sends.repository';
export {
  EmailDraftService,
  type DraftOutcome,
  type DraftResult,
} from './services/email-draft.service';
export {
  EMAIL_GATE_SETTINGS,
  EmailGateService,
  type EmailGateSettings,
} from './services/email-gate.service';
export {
  EMAIL_CLOCK,
  EmailSendService,
  type EmailSendOutcome,
  type EmailSendResult,
} from './services/email-send.service';
