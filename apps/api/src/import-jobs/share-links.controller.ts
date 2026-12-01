import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { IsBoolean } from 'class-validator';
import { STAFF_ROLES } from '@vip/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { RateLimit } from '../rate-limit/rate-limit.guard';
import { ShareLinksService } from './share-links.service';

export class ShareLinkIndexingDto {
  @IsBoolean()
  allowIndexing!: boolean;
}

/** Staff make, change and turn off a job's public tracking link. */
@Controller('import-jobs/:id/share-link')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(...STAFF_ROLES)
export class ShareLinksController {
  constructor(private readonly links: ShareLinksService) {}

  @Get()
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.links.get(user, id);
  }

  @Post()
  @HttpCode(200)
  create(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.links.create(user, id);
  }

  @Patch()
  setIndexing(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ShareLinkIndexingDto,
  ) {
    return this.links.setIndexing(user, id, dto.allowIndexing);
  }

  @Delete()
  revoke(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.links.revoke(user, id);
  }
}

/** The public tracking page's data. No sign-in: the token in the address is the key. */
@Controller('public/track')
export class PublicTrackingController {
  constructor(private readonly links: ShareLinksService) {}

  @Get(':token')
  @RateLimit({ policy: 'publicTrackIp', by: 'ip' })
  @Header('Cache-Control', 'no-store')
  async view(
    @Param('token') token: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const view = await this.links.publicView(token);
    if (!view.allowIndexing) res.setHeader('X-Robots-Tag', 'noindex');
    return view;
  }
}
