import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Logger } from '@nestjs/common';
import { createClient } from '@libsql/client';
import { drizzle as drizzleLibsql, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { migrate as migrateLibsql } from 'drizzle-orm/libsql/migrator';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import type { AppConfig } from '../config/config.js';
import * as pgSchema from './schema.pg.js';
import * as sqliteSchema from './schema.sqlite.js';

export type Schema = typeof sqliteSchema;

/**
 * Repositories are written once against the SQLite types. At runtime the Postgres
 * database and schema objects are used instead; both dialects share the same
 * query-builder surface for everything this app does (select/insert/update/delete/returning).
 */
export type Db = LibSQLDatabase<Schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface Database {
  db: Db;
  t: Schema;
  dialect: 'sqlite' | 'postgres';
  /** Cheap connectivity check for /api/health. */
  ping(): Promise<void>;
  close(): Promise<void>;
}

export const DATABASE = Symbol('DATABASE');

const migrationsRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'drizzle');
const logger = new Logger('Database');

export async function openDatabase(config: AppConfig['database'], migrate: boolean): Promise<Database> {
  if (config.dialect === 'postgres') {
    const pool = new pg.Pool({ connectionString: config.url, max: 10 });
    const db = drizzlePg(pool, { schema: pgSchema });
    if (migrate) {
      await migratePg(db, { migrationsFolder: join(migrationsRoot, 'pg') });
      logger.log('Postgres migrations applied');
    }
    return {
      db: db as unknown as Db,
      t: pgSchema as unknown as Schema,
      dialect: 'postgres',
      ping: async () => {
        await pool.query('select 1');
      },
      close: () => pool.end(),
    };
  }

  const isMemory = config.path === ':memory:';
  if (!isMemory) mkdirSync(dirname(config.path), { recursive: true });
  const client = createClient({ url: isMemory ? ':memory:' : `file:${config.path}` });
  if (!isMemory) await client.execute('PRAGMA journal_mode = WAL');
  const db = drizzleLibsql(client, { schema: sqliteSchema });
  if (migrate) {
    await migrateLibsql(db, { migrationsFolder: join(migrationsRoot, 'sqlite') });
    logger.log(`SQLite migrations applied (${isMemory ? 'in-memory' : config.path})`);
  }
  return {
    db,
    t: sqliteSchema,
    dialect: 'sqlite',
    ping: async () => {
      await client.execute('select 1');
    },
    close: async () => client.close(),
  };
}
