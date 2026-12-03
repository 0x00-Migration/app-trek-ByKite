import { defineConfig } from '@mikro-orm/core';
import { AbstractSqlDriver, BaseSqliteConnection, SqlEntityManager, SqlMikroORM, SqlitePlatform } from '@mikro-orm/sql';
import { SqliteDialect, type Dialect } from 'kysely';
import Database from './better-sqlite3';

export * from '@mikro-orm/sql';
export const EntityManager = SqlEntityManager;

export class SqliteConnection extends BaseSqliteConnection {
  database!: Database;

  override createKyselyDialect(options?: Record<string, unknown>): Dialect {
    const dbName = (options?.dbName as string | undefined) ?? this.config.get('dbName');
    this.database = new Database(dbName, options as any);
    return new SqliteDialect({
      database: this.database as any,
      onCreateConnection: this.options.onCreateConnection ?? this.config.get('onCreateConnection'),
    });
  }

  override async executeDump(dump: string): Promise<void> {
    await this.ensureConnection();
    this.database.exec(dump);
  }

  override async getNativeClient(): Promise<Database> {
    await this.ensureConnection();
    return this.requireNativeClient(this.database);
  }
}

export class SqliteDriver extends AbstractSqlDriver {
  constructor(config: any) {
    super(config, new SqlitePlatform(), SqliteConnection as any, ['kysely']);
  }

  override getORMClass() {
    return SqliteMikroORM as any;
  }
}

export function defineSqliteConfig(options: any) {
  return defineConfig({ driver: SqliteDriver, ...options });
}

export class SqliteMikroORM extends SqlMikroORM {
  static override async init(options: any) {
    return super.init(defineSqliteConfig(options));
  }

  constructor(options: any) {
    super(defineSqliteConfig(options));
  }
}

export { SqliteMikroORM as MikroORM, defineSqliteConfig as defineConfig };
