export { EMAIL_CONFIG } from './config/email.config';
export { EmailModule } from './email.module';
export {
  EmailSendsRepository,
  type Claim,
  type ClaimOutcome,
  type RuntimeState,
  type SendInput,
  type SentContent,
} from './repositories/email-sends.repository';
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
