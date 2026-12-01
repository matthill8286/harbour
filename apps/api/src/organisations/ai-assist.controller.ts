import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { IsBoolean } from 'class-validator';
import { STAFF_ROLES } from '@vip/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { AiAssistService } from '../tenancy/ai-assist.service';

export class UpdateAiAssistDto {
  @IsBoolean()
  enabled!: boolean;
}

/**
 * Whether this workspace sends job details to the model. It is off until an
 * Admin turns it on, and each change is written to the audit log.
 */
@Controller('organisation/ai-assist')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AiAssistController {
  constructor(
    private readonly assist: AiAssistService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Roles(...STAFF_ROLES)
  get(@CurrentUser() user: AuthUser) {
    return this.assist.status(user.organisationId);
  }

  @Patch()
  @Roles('ADMIN')
  async update(@CurrentUser() user: AuthUser, @Body() dto: UpdateAiAssistDto) {
    await this.assist.setEnabled(user.organisationId, dto.enabled);
    void this.audit.record(user, {
      action: dto.enabled ? 'AI_ASSIST_ENABLED' : 'AI_ASSIST_DISABLED',
      entityType: 'Organisation',
      entityId: user.organisationId,
    });
    return this.assist.status(user.organisationId);
  }
}
