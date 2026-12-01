import { Module } from '@nestjs/common';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { WorkflowModule } from '../workflow/workflow.module';
import { ImportJobsModule } from '../import-jobs/import-jobs.module';
import { BriefingService } from './briefing.service';

@Module({
  imports: [WorkflowModule, ImportJobsModule],
  controllers: [DashboardController],
  providers: [DashboardService, BriefingService],
})
export class DashboardModule {}
