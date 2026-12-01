import { Module } from '@nestjs/common';
import { WorkflowRoutesController } from './workflow-routes.controller';
import { WorkflowRoutesService } from './workflow-routes.service';
import { PredictionService } from './prediction.service';

@Module({
  controllers: [WorkflowRoutesController],
  providers: [WorkflowRoutesService, PredictionService],
  exports: [WorkflowRoutesService, PredictionService],
})
export class WorkflowModule {}
