import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { SEARCH_SCOPES, type SearchScope } from '../activity.sql';

export class ResumeSearchesDto {
  @ApiProperty({ enum: SEARCH_SCOPES, description: 'The searches to resume' })
  @IsIn(SEARCH_SCOPES)
  scope!: SearchScope;
}
