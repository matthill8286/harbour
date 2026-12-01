import { Module } from '@nestjs/common';
import { AiAssistController } from './ai-assist.controller';
import { OrganisationsController } from './organisations.controller';
import { OrganisationsService } from './organisations.service';
import { TermsService } from './terms.service';

@Module({
  controllers: [OrganisationsController, AiAssistController],
  providers: [OrganisationsService, TermsService],
})
export class OrganisationsModule {}
