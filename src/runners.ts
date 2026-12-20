// Ready-made SqlRunners for the common SQLite clients, for rebuildStems() and upgrade(). Each takes
// the client itself and imports nothing, so the package keeps no runtime dependencies.
import type { SqlRunner, SqlValue } from './search';

/** A D1 prepared statement, as much of it as the runner uses. */
export interface D1StatementLike {
  bind(...values: SqlValue[]): D1StatementLike;
  all(): Promise<{ results: Record<string, unknown>[] }>;
  run(): Promise<unknown>;
}

/** A D1 database (`env.DB`), as much of it as the runner uses. */
export interface D1DatabaseLike {
  prepare(query: string): D1StatementLike;
  batch(statements: D1StatementLike[]): Promise<unknown>;
}

/** A Durable Object's storage (`ctx.storage`), as much of it as the runner uses. */
export interface DurableObjectStorageLike {
  sql: { exec(query: string, ...bindings: SqlValue[]): { toArray(): Record<string, unknown>[] } };
  transactionSync<T>(closure: () => T): T;
}

/**
 * A synchronous SQLite database: `node:sqlite`'s DatabaseSync, `better-sqlite3` or `bun:sqlite`.
 * The parameters are typed `never` so that each client's own parameter types are accepted.
 */
export interface SqliteDatabaseLike {
  prepare(query: string): { all(...params: never[]): unknown[]; run(...params: never[]): unknown };
  exec(query: string): unknown;
}

/** A runner for D1. Batches go through `batch()`, which D1 runs as one transaction. */
export function d1Runner(db: D1DatabaseLike): SqlRunner {
  const statement = (sql: string, params: readonly SqlValue[]) => db.prepare(sql).bind(...params);
  return {
    all: async (sql, params) => (await statement(sql, params).all()).results,
    run: (sql, params) => statement(sql, params).run(),
    batch: (list) => db.batch(list.map((s) => statement(s.sql, s.params))),
  };
}

/** A runner for a Durable Object's SQLite storage. Batches run in `transactionSync()`. */
export function durableObjectRunner(storage: DurableObjectStorageLike): SqlRunner {
  const exec = (sql: string, params: readonly SqlValue[]) => storage.sql.exec(sql, ...params).toArray();
  return {
    all: exec,
    run: exec,
    batch: (list) => storage.transactionSync(() => list.map((s) => exec(s.sql, s.params))),
  };
}

/**
 * A runner for a synchronous SQLite client: `node:sqlite`'s DatabaseSync, `better-sqlite3` or
 * `bun:sqlite`. Batches run in a transaction, rolled back if a statement fails.
 */
export function sqliteRunner(db: SqliteDatabaseLike): SqlRunner {
  const run = (sql: string, params: readonly SqlValue[]) => db.prepare(sql).run(...(params as never[]));
  return {
    all: (sql, params) => db.prepare(sql).all(...(params as never[])) as Record<string, unknown>[],
    run,
    batch: (list) => {
      db.exec('BEGIN');
      try {
        for (const s of list) run(s.sql, s.params);
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      db.exec('COMMIT');
    },
  };
}
