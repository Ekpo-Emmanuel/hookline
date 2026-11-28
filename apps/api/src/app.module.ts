import { type DynamicModule, Global, Module } from '@nestjs/common';
import { CONFIG, type Config } from './config.js';
import { DatabaseModule } from './database.module.js';
import { IngestModule } from './ingest/ingest.module.js';
import { LimitsModule } from './limits.js';
import { ManagementModule } from './management.module.js';
import { QueueModule } from './queue.module.js';

@Global()
@Module({})
class ConfigModule {
  static register(config: Config): DynamicModule {
    return {
      module: ConfigModule,
      providers: [{ provide: CONFIG, useValue: config }],
      exports: [CONFIG],
    };
  }
}

@Module({})
export class AppModule {
  static register(config: Config): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfigModule.register(config),
        DatabaseModule,
        QueueModule,
        LimitsModule,
        ManagementModule,
        IngestModule,
      ],
    };
  }
}
