import { ApiProperty } from '@nestjs/swagger';

export class GmailStatusResponseDto {
  @ApiProperty({
    enum: ['none', 'connected', 'expired', 'revoked'],
    description:
      '`expired`: past `expiresAt` (testing-mode grants last 7 days); `revoked`: Google refused the token',
  })
  status!: 'none' | 'connected' | 'expired' | 'revoked';

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The connected Gmail address, normalized',
  })
  address!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  connectedAt!: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When the grant stops working; null outside testing mode',
  })
  expiresAt!: string | null;
}
