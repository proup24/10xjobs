import { ApiProperty } from '@nestjs/swagger';

export class SearchScopeStateResponseDto {
  @ApiProperty({
    description:
      "Whether the user's searches of this scope that only they need are paused",
  })
  paused!: boolean;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      "The user's latest activity in this scope, or null when there is none",
  })
  lastActiveAt!: string | null;
}

export class SearchesStateResponseDto {
  @ApiProperty({
    type: SearchScopeStateResponseDto,
    description: 'LinkedIn job board searches',
  })
  board!: SearchScopeStateResponseDto;

  @ApiProperty({
    type: SearchScopeStateResponseDto,
    description: 'Indeed searches',
  })
  indeed!: SearchScopeStateResponseDto;

  @ApiProperty({
    type: SearchScopeStateResponseDto,
    description: 'Social post searches',
  })
  posts!: SearchScopeStateResponseDto;
}
