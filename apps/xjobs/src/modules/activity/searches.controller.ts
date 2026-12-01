import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiSecurity, ApiTags } from '@nestjs/swagger';
import {
  ApiErrorResponses,
  ApiSuccessResponse,
  CurrentUser,
} from 'src/common/decorators';
import { UserGuard } from 'src/common/guards';
import { ENGINE_KEY_AND_BEARER } from 'src/swagger/security';
import { ActivityRepository, type SearchesStates } from './activity.repository';
import type { GmailState, SearchScope } from './activity.sql';
import { ResumeSearchesDto } from './dto/resume-searches.dto';
import { SearchesStateResponseDto } from './dto/searches-state.response.dto';

type ScopeView = { paused: boolean; lastActiveAt: string | null };
type SearchesView = Record<SearchScope, ScopeView> & {
  posts: ScopeView & { gmail: GmailState };
};

function view(states: SearchesStates): SearchesView {
  const scopeView = (scope: SearchScope): ScopeView => ({
    paused: states[scope].paused,
    lastActiveAt: states[scope].lastActiveAt?.toISOString() ?? null,
  });
  return {
    board: scopeView('board'),
    indeed: scopeView('indeed'),
    posts: { ...scopeView('posts'), gmail: states.posts.gmail },
  };
}

@ApiTags('searches')
// Both headers on every route: one requirement object, so they are ANDed and
// the global engine-key requirement is not dropped.
@ApiSecurity(ENGINE_KEY_AND_BEARER)
@ApiErrorResponses(HttpStatus.UNAUTHORIZED, HttpStatus.INTERNAL_SERVER_ERROR)
@Controller('me/searches')
@UseGuards(UserGuard)
export class SearchesController {
  constructor(
    private readonly activity: ActivityRepository,
    private readonly config: ConfigService<
      { SEARCH_PAUSE_AFTER_HOURS: number },
      true
    >,
  ) {}

  @ApiSuccessResponse(SearchesStateResponseDto, {
    description:
      "Per scope (board, indeed, posts): whether the user's searches are paused, and their last activity",
  })
  @Get()
  async state(@CurrentUser() userId: string): Promise<SearchesView> {
    return view(
      await this.activity.userStates(userId, new Date(), this.hours()),
    );
  }

  @ApiSuccessResponse(SearchesStateResponseDto, {
    description:
      "Resumes one scope of the user's searches; a scope that is not paused is left as is. Returns every scope's state after the resume",
  })
  @ApiErrorResponses(HttpStatus.BAD_REQUEST)
  @HttpCode(HttpStatus.OK)
  @Post('resume')
  async resume(
    @CurrentUser() userId: string,
    @Body() body: ResumeSearchesDto,
  ): Promise<SearchesView> {
    const now = new Date();
    await this.activity.resume(userId, body.scope, now);
    return view(await this.activity.userStates(userId, now, this.hours()));
  }

  private hours(): number {
    return this.config.get('SEARCH_PAUSE_AFTER_HOURS', { infer: true });
  }
}
