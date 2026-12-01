import {
  Controller,
  HttpCode,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { STAFF_ROLES } from '@vip/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { documentUpload, requireUpload } from '../common/upload';
import { DocumentReaderService } from './document-reader.service';

/**
 * Reads a document before a job exists, to fill in the new job form. The file
 * is not stored: staff upload it to the job once the job is made.
 */
@Controller('documents')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(...STAFF_ROLES)
export class DocumentPreviewController {
  constructor(private readonly reader: DocumentReaderService) {}

  @Post('read')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', documentUpload))
  read(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.reader.preview(user, requireUpload(file));
  }
}
