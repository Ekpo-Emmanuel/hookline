import 'reflect-metadata';
import type { LoggerService, LogLevel } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import type { Config } from './config.js';
import { configureBodyParsing } from './configure-body-parsing.js';
import { SafeExceptionFilter } from './safe-exception.filter.js';

/** Used by main.ts and by tests, so that tests exercise the real configuration. */
export async function createApp(config: Config, logger?: LoggerService | LogLevel[] | false) {
  // NestJS types its options as a class but takes a plain object, which this rule
  // rejects.
  /* eslint-disable @typescript-eslint/no-unsafe-class-instance-assignment */
  const app = await NestFactory.create(AppModule.register(config), {
    // Parsers are registered per path, so that ingest keeps the exact bytes.
    bodyParser: false,
    ...(logger === undefined ? {} : { logger }),
  });
  /* eslint-enable @typescript-eslint/no-unsafe-class-instance-assignment */
  configureBodyParsing(app, config);
  app.useGlobalFilters(new SafeExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  app.enableShutdownHooks();
  return app;
}
