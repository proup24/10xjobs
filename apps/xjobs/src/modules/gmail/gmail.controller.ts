import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ApiSecurity, ApiTags } from '@nestjs/swagger';
import {
  ApiErrorResponses,
  ApiSuccessResponse,
  CurrentUser,
} from 'src/common/decorators';
import { UserGuard } from 'src/common/guards';
import { ENGINE_KEY_AND_BEARER } from 'src/swagger/security';
import { FinishGmailDto } from './dto/finish-gmail.dto';
import { GmailStartResponseDto } from './dto/gmail-start.response.dto';
import { GmailStatusResponseDto } from './dto/gmail-status.response.dto';
import {
  GmailConnectionService,
  type GmailStatus,
} from './services/gmail-connection.service';

@ApiTags('gmail')
// Both headers on every route: one requirement object, so they are ANDed and
// the global engine-key requirement is not dropped.
@ApiSecurity(ENGINE_KEY_AND_BEARER)
@ApiErrorResponses(
  HttpStatus.UNAUTHORIZED,
  HttpStatus.INTERNAL_SERVER_ERROR,
  HttpStatus.SERVICE_UNAVAILABLE,
)
@Controller('me/gmail')
@UseGuards(UserGuard)
export class GmailController {
  constructor(
    @Inject(GmailConnectionService)
    private readonly gmail: GmailConnectionService,
  ) {}

  @ApiSuccessResponse(GmailStartResponseDto, {
    description:
      "Google's consent URL for the user; 503 gmail_not_configured without the Gmail env",
  })
  @HttpCode(HttpStatus.OK)
  @Post('start')
  start(@CurrentUser() userId: string): { url: string } {
    this.requireConfigured();
    return this.gmail.start(userId);
  }

  @ApiSuccessResponse(GmailStatusResponseDto, {
    description:
      'Stores the connection from the code and state Google redirected with. 400 message: state_invalid, send_not_granted, no_refresh_token, no_email or google_refused',
  })
  @ApiErrorResponses(HttpStatus.BAD_REQUEST)
  @HttpCode(HttpStatus.OK)
  @Post('finish')
  finish(
    @CurrentUser() userId: string,
    @Body() body: FinishGmailDto,
  ): Promise<GmailStatus> {
    this.requireConfigured();
    return this.gmail.finish(userId, body.code, body.state);
  }

  @ApiSuccessResponse(GmailStatusResponseDto, {
    description: "The user's Gmail connection; never the token",
  })
  @Get()
  status(@CurrentUser() userId: string): Promise<GmailStatus> {
    this.requireConfigured();
    return this.gmail.status(userId);
  }

  @ApiSuccessResponse(GmailStatusResponseDto, {
    description:
      'Revokes the token at Google (best effort) and deletes the connection; answers status none',
  })
  @Delete()
  disconnect(@CurrentUser() userId: string): Promise<GmailStatus> {
    this.requireConfigured();
    return this.gmail.disconnect(userId);
  }

  private requireConfigured(): void {
    if (!this.gmail.configured)
      throw new ServiceUnavailableException('gmail_not_configured');
  }
}
