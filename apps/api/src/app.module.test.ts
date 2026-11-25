import { randomBytes } from 'node:crypto';
import { Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { AppModule } from './app.module.js';
import { loadConfig } from './config.js';

const config = loadConfig({
  // The pool connects lazily, so booting needs no database.
  DATABASE_URL: 'postgres://localhost/unused',
  // Nothing listens here. The queue must not stop the application from booting.
  REDIS_URL: 'redis://127.0.0.1:1',
  ADMIN_API_KEY: randomBytes(32).toString('hex'),
  SECRET_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  PUBLIC_BASE_URL: 'http://localhost:3000',
});

@Injectable()
class Dependency {}

@Injectable()
class Consumer {
  constructor(readonly dependency: Dependency) {}
}

@Module({ imports: [AppModule.register(config)], providers: [Dependency, Consumer] })
class TestModule {}

describe('AppModule', () => {
  // Constructor injection by type only works if the compiler emits decorator
  // metadata, so this also guards the test toolchain.
  it('boots with constructor injection', async () => {
    const app = await NestFactory.createApplicationContext(TestModule);

    expect(app.get(Consumer).dependency).toBeInstanceOf(Dependency);

    await app.close();
  });
});
