import { ApiProperty } from '@nestjs/swagger';
import { GmailStatusResponseDto } from './gmail-status.response.dto';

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

  @ApiProperty({ enum: ['user'], nullable: true })
  pausedReason!: 'user' | null;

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
    type: () => NoResumeProfileDto,
    isArray: true,
    description:
      'Published profiles without a resume that a held email is waiting on',
  })
  noResume!: NoResumeProfileDto[];
}
