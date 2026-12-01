import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { STAFF_ROLES } from '@vip/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { UpdateDraftsService } from './update-drafts.service';

export class SendUpdateDraftDto {
  /** The wording staff changed. Left out, the draft is sent as written. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  body?: string;
}

/** The customer updates Harbour drafted for a job, for staff to send or dismiss. */
@Controller('import-jobs/:id/update-drafts')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(...STAFF_ROLES)
export class UpdateDraftsController {
  constructor(private readonly drafts: UpdateDraftsService) {}

  @Get()
  pending(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.drafts.pending(user, id);
  }

  @Post(':draftId/send')
  @HttpCode(200)
  send(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('draftId') draftId: string,
    @Body() dto: SendUpdateDraftDto,
  ) {
    return this.drafts.send(user, id, draftId, dto.body);
  }

  @Post(':draftId/dismiss')
  @HttpCode(200)
  dismiss(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('draftId') draftId: string,
  ) {
    return this.drafts.dismiss(user, id, draftId);
  }
}
