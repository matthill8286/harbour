import { Module } from '@nestjs/common';
import { ImportJobsController } from './import-jobs.controller';
import { ImportJobsService } from './import-jobs.service';
import { JobFilesController } from './job-files.controller';
import { JobFilesService } from './job-files.service';
import { DocumentPreviewController } from './document-preview.controller';
import { DocumentReaderService } from './document-reader.service';
import { UpdateDraftsController } from './update-drafts.controller';
import { UpdateDraftsService } from './update-drafts.service';
import { TrackingModule } from '../tracking/tracking.module';
import { RouteTemplatesModule } from '../routes/route-templates.module';
import { WorkflowModule } from '../workflow/workflow.module';

@Module({
  imports: [TrackingModule, RouteTemplatesModule, WorkflowModule],
  controllers: [
    ImportJobsController,
    JobFilesController,
    DocumentPreviewController,
    UpdateDraftsController,
  ],
  providers: [
    ImportJobsService,
    JobFilesService,
    DocumentReaderService,
    UpdateDraftsService,
  ],
  exports: [ImportJobsService, DocumentReaderService, UpdateDraftsService],
})
export class ImportJobsModule {}
