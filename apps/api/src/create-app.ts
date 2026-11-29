import 'reflect-metadata';
import { localDeliveryWarning } from '@hookline/shared/destinations';
import { Logger, type LoggerService, type LogLevel } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import type { Express } from 'express';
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
  // Without a trusted proxy, a client's address is the socket's. With one, it is read
  // from X-Forwarded-For, as far back as there are proxies.
  if (config.trustedProxyHops > 0) {
    const express = app.getHttpAdapter().getInstance() as Express;
    express.set('trust proxy', config.trustedProxyHops);
  }
  configureBodyParsing(app, config);
  app.useGlobalFilters(new SafeExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  app.enableShutdownHooks();
  const warning = localDeliveryWarning(config.targetPolicy);
  if (warning) new Logger('Startup').warn(warning);
  return app;
}
