import { ApiProperty } from '@nestjs/swagger';

export class SkillResponseDto {
  @ApiProperty({ example: 'nodejs', description: 'A tech_tags code' })
  technology!: string;

  @ApiProperty({ description: "On the profile's main stack" })
  isMain!: boolean;
}
