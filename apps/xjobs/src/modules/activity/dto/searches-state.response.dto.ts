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

  @ApiProperty({
    description:
      'New matches the user has had in this scope since the pause clock started (0 when none)',
  })
  newMatches!: number;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'When the pause clock started (the first new match not yet acted on), or null when there is none',
  })
  newMatchesSince!: string | null;

  @ApiProperty({
    description:
      'Successful weekday collection ticks counted since the clock started',
  })
  ticks!: number;
}

export class PostsStateResponseDto extends SearchScopeStateResponseDto {
  @ApiProperty({
    enum: ['none', 'sending', 'expired', 'paused'],
    description:
      "The user's Gmail sending: none (not connected), sending, expired (revoked or token expired) or paused (sending settings paused)",
  })
  gmail!: 'none' | 'sending' | 'expired' | 'paused';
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
    type: PostsStateResponseDto,
    description: 'Social post searches',
  })
  posts!: PostsStateResponseDto;
}
