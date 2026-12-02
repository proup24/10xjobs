import { Inject, Injectable } from '@nestjs/common';
import { DEFAULT_TEMPLATE, isBlank, requiredPlaceholders } from '@xjobs/email';
import { SendingStatusRepository } from '../repositories/sending-status.repository';
import {
  GmailConnectionService,
  type GmailStatus,
} from './gmail-connection.service';

export interface SendingStatus {
  gmail: GmailStatus;
  paused: boolean;
  pausedReason: 'user' | null;
  /** Placeholders a template of the user's uses that have no value yet. */
  missing: Array<'name' | 'linkedin'>;
  /** The engine's kill switch: false means nothing sends anywhere. */
  sendingOn: boolean;
  /** The kill switch was ever on (email_runtime.firstOnAt set). */
  everOn: boolean;
  /** Published profiles without a resume that a held email is waiting on. */
  noResume: Array<{ profileId: string; label: string }>;
}

/** Reads the kill switch (`emailSendingOn` over the env key); a token so the gmail module needs not import the email one. */
export const SENDING_ON = Symbol('SENDING_ON');

/** What the banner needs to know about whether the user's setup would send. */
@Injectable()
export class SendingStatusService {
  constructor(
    @Inject(GmailConnectionService)
    private readonly gmail: GmailConnectionService,
    @Inject(SendingStatusRepository)
    private readonly repo: SendingStatusRepository,
    @Inject(SENDING_ON) private readonly sendingOn: () => boolean,
  ) {}

  async status(userId: string): Promise<SendingStatus> {
    const [gmail, inputs] = await Promise.all([
      this.gmail.status(userId),
      this.repo.read(userId),
    ]);
    const templates = inputs.templates.length
      ? inputs.templates
      : [DEFAULT_TEMPLATE];
    const used = new Set(templates.flatMap((t) => requiredPlaceholders(t)));
    const missing: SendingStatus['missing'] = [];
    if (used.has('name') && isBlank(inputs.name)) missing.push('name');
    if (used.has('linkedin') && !inputs.hasLinkedin) missing.push('linkedin');
    return {
      gmail,
      paused: inputs.paused,
      pausedReason: inputs.paused ? inputs.pausedReason : null,
      missing,
      sendingOn: this.sendingOn(),
      everOn: inputs.everOn,
      noResume: inputs.noResume,
    };
  }
}
