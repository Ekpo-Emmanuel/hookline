import { createDatabase, type Database } from '@hookline/db';
import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { CONFIG, type Config } from './config.js';

export const DATABASE = Symbol('DATABASE');

@Injectable()
export class DatabaseConnection implements OnApplicationShutdown {
  readonly db: Database;
  private readonly pool: ReturnType<typeof createDatabase>['pool'];

  constructor(@Inject(CONFIG) config: Config) {
    const { db, pool } = createDatabase(config.databaseUrl);
    // Without a listener, an error on an idle connection ends the process.
    pool.on('error', (error) => {
      new Logger('Database').error(`Idle connection failed: ${error.message}`);
    });
    this.db = db;
    this.pool = pool;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}

@Global()
@Module({
  providers: [
    DatabaseConnection,
    {
      provide: DATABASE,
      useFactory: (connection: DatabaseConnection) => connection.db,
      inject: [DatabaseConnection],
    },
  ],
  exports: [DATABASE],
})
export class DatabaseModule {}
