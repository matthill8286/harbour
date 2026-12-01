import { Global, Module } from '@nestjs/common';
import { AiAssistService } from './ai-assist.service';
import { FeaturesService } from './features.service';
import { UsageService } from './usage.service';

@Global()
@Module({
  providers: [UsageService, FeaturesService, AiAssistService],
  exports: [UsageService, FeaturesService, AiAssistService],
})
export class TenancyModule {}
