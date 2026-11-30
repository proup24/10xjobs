import { Inject, Injectable, Logger } from '@nestjs/common';
import { emailGateFields, emailSendingOn } from 'src/modules/processor';
import { EmailSendsRepository } from '../repositories/email-sends.repository';

/** What the kill switch is read from: `EMAIL_SENDING_KEY` and `PROCESSOR_EXTRACTION_MODEL`. */
export interface EmailGateSettings {
  sendingKey: string | undefined;
  extractionModel: string;
}
export const EMAIL_GATE_SETTINGS = Symbol('EMAIL_GATE_SETTINGS');

/** The engine's kill switch: on only when the env key matches the current gate key. */
@Injectable()
export class EmailGateService {
  private readonly logger = new Logger(EmailGateService.name);

  constructor(
    private readonly repo: EmailSendsRepository,
    @Inject(EMAIL_GATE_SETTINGS) private readonly settings: EmailGateSettings,
  ) {}

  /** Unset, empty or a different key means off: nothing sends anywhere. */
  on(): boolean {
    return emailSendingOn(
      this.settings.sendingKey,
      this.settings.extractionModel,
    );
  }

  /**
   * Writes the switch to email_runtime, which the SQL rules read. On: the gate fields,
   * firstOnAt once, and sendingSince on connected users that have none. Off: sendingOn false
   * only; the gate fields are kept (read only while on) as the record of the last pass.
   */
  async sync(): Promise<void> {
    const on = this.on();
    await this.repo.syncRuntime(
      on
        ? { on: true, gate: emailGateFields(this.settings.extractionModel) }
        : { on: false },
    );
    this.logger.log(`Email sending ${on ? 'on' : 'off'}`);
  }
}
