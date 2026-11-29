import { Controller, Get, HttpStatus, Inject, UseGuards } from '@nestjs/common';
import { ApiSecurity, ApiTags } from '@nestjs/swagger';
import {
  ApiErrorResponses,
  ApiSuccessResponse,
  CurrentUser,
} from 'src/common/decorators';
import { UserGuard } from 'src/common/guards';
import { ENGINE_KEY_AND_BEARER } from 'src/swagger/security';
import { SendingStatusResponseDto } from './dto/sending-status.response.dto';
import {
  type SendingStatus,
  SendingStatusService,
} from './services/sending-status.service';

/** Separate from `GmailController` so it answers without the Gmail env. */
@ApiTags('gmail')
@ApiSecurity(ENGINE_KEY_AND_BEARER)
@ApiErrorResponses(HttpStatus.UNAUTHORIZED, HttpStatus.INTERNAL_SERVER_ERROR)
@Controller('me/sending')
@UseGuards(UserGuard)
export class SendingController {
  constructor(
    @Inject(SendingStatusService)
    private readonly sending: SendingStatusService,
  ) {}

  @ApiSuccessResponse(SendingStatusResponseDto, {
    description:
      'Whether the setup would send: Gmail connection, pause, and missing template values. Answers without the Gmail env (gmail status none)',
  })
  @Get()
  status(@CurrentUser() userId: string): Promise<SendingStatus> {
    return this.sending.status(userId);
  }
}
