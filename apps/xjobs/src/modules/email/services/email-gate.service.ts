import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type EmailGateSettings,
  emailGateFields,
  emailSendingOn,
} from 'src/modules/processor';
import { EmailSendsRepository } from '../repositories/email-sends.repository';

export type { EmailGateSettings };
export const EMAIL_GATE_SETTINGS = Symbol('EMAIL_GATE_SETTINGS');

/** The engine's kill switch: on only when the env key matches the current gate key. */
@Injectable()
export class EmailGateService {
  private readonly logger = new Logger(EmailGateService.name);
  /** The state the last sync logged; null before the first. */
  private logged: boolean | null = null;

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
   * Logs the state on the first sync and when it changes, not on every sweep.
   */
  async sync(): Promise<void> {
    const on = this.on();
    await this.repo.syncRuntime(
      on
        ? { on: true, gate: emailGateFields(this.settings.extractionModel) }
        : { on: false },
    );
    if (this.logged === on) return;
    this.logged = on;
    this.logger.log(`Email sending ${on ? 'on' : 'off'}`);
  }
}
