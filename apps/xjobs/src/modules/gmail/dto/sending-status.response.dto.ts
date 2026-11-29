import { ApiProperty } from '@nestjs/swagger';
import { GmailStatusResponseDto } from './gmail-status.response.dto';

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
}
