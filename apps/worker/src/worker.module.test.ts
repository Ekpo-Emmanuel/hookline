import 'reflect-metadata';
import { Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { WorkerModule } from './worker.module.js';

@Injectable()
class Dependency {}

@Injectable()
class Consumer {
  constructor(readonly dependency: Dependency) {}
}

@Module({ imports: [WorkerModule], providers: [Dependency, Consumer] })
class TestModule {}

describe('WorkerModule', () => {
  // Constructor injection by type only works if the compiler emits decorator
  // metadata, so this also guards the test toolchain.
  it('boots with constructor injection', async () => {
    const app = await NestFactory.createApplicationContext(TestModule);

    expect(app.get(Consumer).dependency).toBeInstanceOf(Dependency);

    await app.close();
  });
});
