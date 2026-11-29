import 'reflect-metadata';
import { Injectable, Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { createWorkerEnvironment } from './testing/worker-env.js';
import { DeliveryService, WorkerModule } from './worker.module.js';

@Injectable()
class Consumer {
  constructor(readonly delivery: DeliveryService) {}
}

describe('WorkerModule', () => {
  /** Starts and stops a worker, and returns what it warned about. */
  async function warnings(overrides: NodeJS.ProcessEnv) {
    const env = await createWorkerEnvironment();
    const warned = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    let prefix: string | undefined;
    try {
      // Inside the try: a configuration that is refused must not leave things open.
      const config = env.config(overrides);
      prefix = config.queuePrefix;
      const app = await NestFactory.createApplicationContext(WorkerModule.register(config));
      await app.close();
      return warned.mock.calls.map(([message]) => String(message));
    } finally {
      warned.mockRestore();
      if (prefix) await env.deleteQueueKeys(prefix);
      await env.close();
    }
  }

  const allowance = (messages: string[]) =>
    messages.filter((message) => message.includes('LOCAL-ONLY ALLOWANCE'));

  it('warns loudly at startup while the delivery allowance is on', async () => {
    const messages = await warnings({
      LOCAL_ONLY_DELIVERY_HOSTS: 'sink:4000',
      PUBLIC_BASE_URL: 'http://localhost:3000',
    });

    expect(allowance(messages)).toHaveLength(1);
    expect(allowance(messages)[0]).toContain('sink:4000');
  });

  it('says nothing about it while it is off', async () => {
    expect(allowance(await warnings({}))).toEqual([]);
  });

  it('will not start with the allowance and a public address that is not local', async () => {
    await expect(warnings({ LOCAL_ONLY_DELIVERY_HOSTS: 'sink:4000' })).rejects.toThrow(
      'PUBLIC_BASE_URL must be on',
    );
  });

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
