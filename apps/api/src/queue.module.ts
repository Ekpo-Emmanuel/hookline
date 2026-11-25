import { createDeliveryQueue, type DeliveryQueue } from '@hookline/queue';
import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { CONFIG, type Config } from './config.js';

const ERROR_LOG_INTERVAL_MS = 10_000;

@Injectable()
export class DeliveryQueueService implements OnApplicationShutdown {
  readonly queue: DeliveryQueue;
  private lastErrorLog = 0;

  constructor(@Inject(CONFIG) config: Config) {
    const logger = new Logger('Queue');
    this.queue = createDeliveryQueue({
      redisUrl: config.redisUrl,
      prefix: config.queuePrefix,
      // ioredis reports every reconnection attempt, so the log is rate limited.
      onError: (error) => {
        if (Date.now() - this.lastErrorLog < ERROR_LOG_INTERVAL_MS) return;
        this.lastErrorLog = Date.now();
        logger.warn(`Redis is not available: ${error.message}`);
      },
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }
}

@Global()
@Module({
  providers: [DeliveryQueueService],
  exports: [DeliveryQueueService],
})
export class QueueModule {}
