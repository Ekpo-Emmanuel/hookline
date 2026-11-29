import { localDeliveryWarning } from '@hookline/shared/destinations';
import {
  type DynamicModule,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { CONFIG, type Config } from './config.js';
import { startDeliveryRuntime } from './delivery/delivery-runtime.js';

@Injectable()
export class DeliveryService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Delivery');
  private runtime: ReturnType<typeof startDeliveryRuntime> | undefined;

  constructor(@Inject(CONFIG) private readonly config: Config) {}

  onApplicationBootstrap(): void {
    const warning = localDeliveryWarning(this.config.targetPolicy);
    if (warning) this.logger.warn(warning);
    this.runtime = startDeliveryRuntime(this.config, {
      log: (message) => {
        this.logger.log(message);
      },
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.runtime?.stop();
  }
}

@Module({})
export class WorkerModule {
  static register(config: Config): DynamicModule {
    return {
      module: WorkerModule,
      providers: [{ provide: CONFIG, useValue: config }, DeliveryService],
      exports: [DeliveryService],
    };
  }
}
