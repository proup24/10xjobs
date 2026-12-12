import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiSecurity, ApiTags } from '@nestjs/swagger';
import {
  ApiErrorResponses,
  ApiSuccessResponse,
  CurrentUser,
} from 'src/common/decorators';
import { UserGuard } from 'src/common/guards';
import { pauseTicks } from 'src/infrastructure/jobs/steps/collect/pause-ticks';
import { ENGINE_KEY_AND_BEARER } from 'src/swagger/security';
import { ActivityRepository, type SearchesStates } from './activity.repository';
import type { GmailState, SearchScope } from './activity.sql';
import { ResumeSearchesDto } from './dto/resume-searches.dto';
import { SearchesStateResponseDto } from './dto/searches-state.response.dto';

type ScopeView = {
  paused: boolean;
  lastActiveAt: string | null;
  newMatches: number;
  newMatchesSince: string | null;
  ticks: number;
};
type SearchesView = Record<SearchScope, ScopeView> & {
  posts: ScopeView & { gmail: GmailState };
};

function view(states: SearchesStates): SearchesView {
  const scopeView = (scope: SearchScope): ScopeView => ({
    paused: states[scope].paused,
    lastActiveAt: states[scope].lastActiveAt?.toISOString() ?? null,
    newMatches: states[scope].newMatches,
    newMatchesSince: states[scope].newMatchesSince?.toISOString() ?? null,
    ticks: states[scope].ticks,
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
  constructor(private readonly activity: ActivityRepository) {}

  @ApiSuccessResponse(SearchesStateResponseDto, {
    description:
      "Per scope (board, indeed, posts): whether the user's searches are paused, their last activity, the new matches since the pause clock started and the clean ticks counted since",
  })
  @Get()
  async state(@CurrentUser() userId: string): Promise<SearchesView> {
    return view(
      await this.activity.userStates(userId, new Date(), pauseTicks()),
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
    return view(await this.activity.userStates(userId, now, pauseTicks()));
  }
}
