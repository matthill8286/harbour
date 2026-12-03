import { Global, Module } from '@nestjs/common';
import { LicensingService } from './licensing.service';
import { UsageReportService } from './usage-report.service';

@Global()
@Module({
  providers: [LicensingService, UsageReportService],
  exports: [LicensingService],
})
export class LicensingModule {}
