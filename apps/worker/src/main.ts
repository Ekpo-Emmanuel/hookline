import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module.js';

// No HTTP server. Queue processors arrive in Phase 2; until then the process
// boots the module and exits.
const app = await NestFactory.createApplicationContext(WorkerModule);
app.enableShutdownHooks();
