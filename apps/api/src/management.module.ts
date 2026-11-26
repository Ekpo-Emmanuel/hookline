import { Module } from '@nestjs/common';
import { ApiKeysController } from './api-keys/api-keys.controller.js';
import { ApiKeysService } from './api-keys/api-keys.service.js';
import { ManagementGuard, SignedInUserGuard } from './management.guard.js';
import { DashboardController } from './dashboard/dashboard.controller.js';
import { OnboardingGuard } from './dashboard/onboarding.guard.js';
import { WorkspacesService } from './dashboard/workspaces.service.js';
import { DeliveriesController } from './deliveries/deliveries.controller.js';
import { DeliveriesService } from './deliveries/deliveries.service.js';
import { ReplayService } from './deliveries/replay.service.js';
import { DestinationsController } from './destinations/destinations.controller.js';
import { DestinationsService } from './destinations/destinations.service.js';
import { EventsController } from './events/events.controller.js';
import { EventsService } from './events/events.service.js';
import { RoutesController } from './routes/routes.controller.js';
import { RoutesService } from './routes/routes.service.js';
import { SourcesController } from './sources/sources.controller.js';
import { SourcesService } from './sources/sources.service.js';

@Module({
  controllers: [
    SourcesController,
    DestinationsController,
    RoutesController,
    EventsController,
    DeliveriesController,
    DashboardController,
    ApiKeysController,
  ],
  providers: [
    ManagementGuard,
    OnboardingGuard,
    WorkspacesService,
    SourcesService,
    DestinationsService,
    RoutesService,
    EventsService,
    DeliveriesService,
    ReplayService,
    SignedInUserGuard,
    ApiKeysService,
  ],
})
export class ManagementModule {}
