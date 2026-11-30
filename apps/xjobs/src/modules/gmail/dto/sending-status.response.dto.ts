import { ApiProperty } from '@nestjs/swagger';
import { GmailStatusResponseDto } from './gmail-status.response.dto';

export class BurstDto {
  @ApiProperty({ description: 'Counted sends in the last 24 hours' })
  last24h!: number;

  @ApiProperty({
    description: 'The 7 days before, averaged per day, rounded up',
  })
  usualDaily!: number;
}

export class NoResumeProfileDto {
  @ApiProperty()
  profileId!: string;

  @ApiProperty()
  label!: string;
}

export class SendingStatusResponseDto {
  @ApiProperty({ type: GmailStatusResponseDto })
  gmail!: GmailStatusResponseDto;

  @ApiProperty()
  paused!: boolean;

  @ApiProperty({ enum: ['user', 'burst'], nullable: true })
  pausedReason!: 'user' | 'burst' | null;

  @ApiProperty({
    enum: ['name', 'linkedin'],
    isArray: true,
    description:
      'Placeholders the sending templates use that have no value: a blank name, no LinkedIn contact',
  })
  missing!: Array<'name' | 'linkedin'>;

  @ApiProperty({ description: 'The kill switch: false means nothing sends' })
  sendingOn!: boolean;

  @ApiProperty({
    description:
      'The kill switch was ever on; a role seen before that never emails',
  })
  everOn!: boolean;

  @ApiProperty({
    type: () => BurstDto,
    nullable: true,
    description: 'Set while paused by the burst guard',
  })
  burst!: BurstDto | null;

  @ApiProperty({
    type: () => NoResumeProfileDto,
    isArray: true,
    description:
      'Published profiles without a resume that a held email is waiting on',
  })
  noResume!: NoResumeProfileDto[];
}
