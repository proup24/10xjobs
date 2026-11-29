import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** What Google's redirect carried, relayed by the web app's `/api/gmail/callback`. */
export class FinishGmailDto {
  @ApiProperty({ description: "Google's authorization code" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  code!: string;

  @ApiProperty({
    description: 'The `state` from the start URL, as Google returned it',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  state!: string;
}
