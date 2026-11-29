import { Inject, Injectable } from '@nestjs/common';
import { DEFAULT_TEMPLATE, usedPlaceholders } from '@xjobs/email';
import { SendingStatusRepository } from '../repositories/sending-status.repository';
import {
  GmailConnectionService,
  type GmailStatus,
} from './gmail-connection.service';

export interface SendingStatus {
  gmail: GmailStatus;
  paused: boolean;
  pausedReason: 'user' | 'burst' | null;
  /** Placeholders a template of the user's uses that have no value yet. */
  missing: Array<'name' | 'linkedin'>;
}

/** What the banner needs to know about whether the user's setup would send. */
@Injectable()
export class SendingStatusService {
  constructor(
    @Inject(GmailConnectionService)
    private readonly gmail: GmailConnectionService,
    @Inject(SendingStatusRepository)
    private readonly repo: SendingStatusRepository,
  ) {}

  async status(userId: string): Promise<SendingStatus> {
    const [gmail, inputs] = await Promise.all([
      this.gmail.status(userId),
      this.repo.read(userId),
    ]);
    const templates = inputs.templates.length
      ? inputs.templates
      : [DEFAULT_TEMPLATE];
    const used = new Set(templates.flatMap((t) => usedPlaceholders(t)));
    const missing: SendingStatus['missing'] = [];
    if (used.has('name') && !inputs.name?.trim()) missing.push('name');
    if (used.has('linkedin') && !inputs.hasLinkedin) missing.push('linkedin');
    return {
      gmail,
      paused: inputs.paused,
      pausedReason: inputs.paused ? inputs.pausedReason : null,
      missing,
    };
  }
}
