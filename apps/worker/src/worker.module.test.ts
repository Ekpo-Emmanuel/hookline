import 'reflect-metadata';
import { Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { createWorkerEnvironment } from './testing/worker-env.js';
import { DeliveryService, WorkerModule } from './worker.module.js';

@Injectable()
class Consumer {
  constructor(readonly delivery: DeliveryService) {}
}

describe('WorkerModule', () => {
  // Constructor injection by type only works if the compiler emits decorator
  // metadata, so this also guards the test toolchain.
  it('boots, starts delivering and shuts down', async () => {
    const env = await createWorkerEnvironment();
    const config = env.config();

    @Module({ imports: [WorkerModule.register(config)], providers: [Consumer] })
    class TestModule {}

    const app = await NestFactory.createApplicationContext(TestModule);

    expect(app.get(Consumer).delivery).toBeInstanceOf(DeliveryService);

    await app.close();
    await env.deleteQueueKeys(config.queuePrefix);
    await env.close();
  });
});
