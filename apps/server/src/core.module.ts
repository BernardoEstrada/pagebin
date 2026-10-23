import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { type AppConfig, CONFIG, loadConfig } from './config/config.js';
import { Signer } from './common/crypto.js';
import { DATABASE, type Database, openDatabase } from './db/database.js';
import { LocalDiskDriver, STORAGE } from './storage/storage.js';

/** Infrastructure shared by every feature: config, database, blob storage, token signer. */
@Global()
@Module({
  providers: [
    { provide: CONFIG, useFactory: () => loadConfig() },
    {
      provide: DATABASE,
      inject: [CONFIG],
      useFactory: (config: AppConfig) => openDatabase(config.database, config.migrateOnStart),
    },
    { provide: STORAGE, inject: [CONFIG], useFactory: (config: AppConfig) => new LocalDiskDriver(config.storage.localPath) },
    { provide: Signer, inject: [CONFIG], useFactory: (config: AppConfig) => new Signer(config.sessionSecret) },
  ],
  exports: [CONFIG, DATABASE, STORAGE, Signer],
})
export class CoreModule implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  async onApplicationShutdown() {
    await this.database.close();
  }
}
