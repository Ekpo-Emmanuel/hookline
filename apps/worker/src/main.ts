import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { loadConfig } from './config.js';
import { WorkerModule } from './worker.module.js';

// No HTTP server: the worker consumes the delivery queue and sweeps Postgres.
const app = await NestFactory.createApplicationContext(
  WorkerModule.register(loadConfig(process.env)),
);
// On SIGTERM and SIGINT, DeliveryService finishes or releases running deliveries.
app.enableShutdownHooks();
