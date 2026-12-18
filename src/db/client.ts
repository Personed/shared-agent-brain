import { Database, type SQLQueryBindings } from "bun:sqlite";

export interface BrainDatabaseOptions {
  path: string;
  readConnections?: number;
  cacheSizeKib?: number;
  busyTimeoutMs?: number;
}

export type MigrationExecutor = {
  exec(sql: string): unknown;
  query(sql: string): { all(): unknown[] };
};

type Row = Record<string, unknown>;

const DEFAULT_READ_CONNECTIONS = 2;
const DEFAULT_CACHE_SIZE_KIB = 8192;
const DEFAULT_BUSY_TIMEOUT_MS = 5000;

export function run(db: Database, sql: string, params: SQLQueryBindings[] = []) {
  return db.query(sql).run(...params);
}

export function all<T = Row>(db: Database, sql: string, params: SQLQueryBindings[] = []) {
  return db.query(sql).all(...params) as T[];
}

export function get<T = Row>(db: Database, sql: string, params: SQLQueryBindings[] = []) {
  return db.query(sql).get(...params) as T | null;
}

function configure(db: Database, cacheSizeKib: number, busyTimeoutMs: number) {
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`PRAGMA busy_timeout = ${Math.trunc(busyTimeoutMs)}`);
  db.exec(`PRAGMA cache_size = -${Math.trunc(cacheSizeKib)}`);
  db.exec("PRAGMA wal_autocheckpoint = 1000");
}

export class BrainDatabase {
  readonly path: string;
  private readonly writer: Database;
  private readonly readers: Database[] = [];
  private readCursor = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: BrainDatabaseOptions) {
    this.path = options.path;
    this.writer = new Database(options.path, { create: true, readwrite: true });
    configure(
      this.writer,
      options.cacheSizeKib ?? DEFAULT_CACHE_SIZE_KIB,
      options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS,
    );

    const readerCount =
      options.path === ":memory:"
        ? 0
        : Math.max(0, options.readConnections ?? DEFAULT_READ_CONNECTIONS);
    for (let index = 0; index < readerCount; index += 1) {
      const reader = new Database(options.path, { readonly: true, create: false });
      configure(
        reader,
        options.cacheSizeKib ?? DEFAULT_CACHE_SIZE_KIB,
        options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS,
      );
      this.readers.push(reader);
    }
  }

  write<T>(operation: (db: Database) => T | Promise<T>): Promise<T> {
    const result = this.queue.then(() => operation(this.writer));
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  writeTransaction<T>(operation: (db: Database) => T): Promise<T> {
    return this.write((db) => {
      const transaction = db.transaction(() => operation(db));
      return transaction.immediate();
    });
  }

  read<T>(operation: (db: Database) => T): T {
    const reader = this.nextReader();
    return operation(reader);
  }

  migrate<T>(
    applyMigrations: (db: MigrationExecutor, migrationsDir?: string) => T,
    migrationsDir?: string,
  ): Promise<T> {
    return this.write((db) => applyMigrations(createMigrationExecutor(db), migrationsDir));
  }

  checkpointTruncate(): Promise<void> {
    return this.write((db) => {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    });
  }

  async close() {
    await this.queue.catch(() => undefined);
    if (this.writer.inTransaction) {
      this.writer.exec("ROLLBACK");
    }
    for (const reader of this.readers) {
      reader.close();
    }
    if (this.path !== ":memory:") {
      this.writer.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    }
    this.writer.close();
  }

  private nextReader() {
    if (this.readers.length === 0) {
      return this.writer;
    }
    const reader = this.readers[this.readCursor % this.readers.length];
    this.readCursor = (this.readCursor + 1) % this.readers.length;
    return reader ?? this.writer;
  }
}

export function createMigrationExecutor(db: Database): MigrationExecutor {
  return {
    exec(sql: string) {
      return db.exec(sql);
    },
    query(sql: string) {
      return db.query(sql);
    },
  };
}
