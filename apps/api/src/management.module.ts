import { Module } from '@nestjs/common';
import { AdminGuard } from './admin.guard.js';
import { DestinationsController } from './destinations/destinations.controller.js';
import { DestinationsService } from './destinations/destinations.service.js';
import { RoutesController } from './routes/routes.controller.js';
import { RoutesService } from './routes/routes.service.js';
import { SourcesController } from './sources/sources.controller.js';
import { SourcesService } from './sources/sources.service.js';

@Module({
  controllers: [SourcesController, DestinationsController, RoutesController],
  providers: [AdminGuard, SourcesService, DestinationsService, RoutesService],
})
export class ManagementModule {}
