import { ApiProperty } from '@nestjs/swagger';

export class GmailStartResponseDto {
  @ApiProperty({
    description:
      "Google's consent URL to send the user to; valid for 10 minutes",
  })
  url!: string;
}
