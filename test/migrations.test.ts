// Migrations and upgrades: migrationSql() as a migration file, as D1, Drizzle and Kysely run one,
// upgrade() after an analyzer or table change, and the ready-made runners. The examples in
// docs/migrations.md are these, so they are known to work.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { CompiledQuery, Kysely, SqliteDialect, sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { afterAll, describe, expect, it } from 'vitest';
import { defineSearchTable, META_TABLE, type SqlRunner, sqliteRunner } from '../src/index';
import { german } from '../src/languages/de';
import { spanish } from '../src/languages/es';

const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
const ROWS: [number, typeof spanish, string, string][] = [
  [1, spanish, 'Noches de verano', 'Las noches son largas'],
  [2, german, 'Sommernächte', 'Die Nacht ist noch jung'],
];
const stored = async (runner: SqlRunner, table = docs) => {
  const { sql: q, params } = table.readFingerprintSql();
  return (await runner.all(q, params))[0]?.value as string | undefined;
};
const fill = async (runner: SqlRunner) => {
  for (const [id, language, title, body] of ROWS) await runner.run(docs.insertSql(), docs.insertParams(id, language, [title, body]));
};
const found = async (runner: SqlRunner, query: string, language = spanish) => {
  const m = docs.match(query, language);
  return m ? (await runner.all('SELECT rowid FROM docs_fts WHERE docs_fts MATCH ?', [m])).map((r) => Number(r.rowid)) : [];
};
/** Applies a migration's statements one at a time, as Kysely and better-sqlite3 need. */
const migrateSqlite = (db: DatabaseSync, table = docs) => {
  for (const statement of table.migrationSql()) db.exec(statement);
};

describe('migrationSql', () => {
  it('creates the tables and records the fingerprint, with no parameters', async () => {
    const statements = docs.migrationSql();
    expect(statements.slice(0, 2)).toEqual(docs.createSql());
    expect(statements).toHaveLength(3);
    expect(statements.join('\n')).not.toContain('?');
    const db = new DatabaseSync(':memory:');
    migrateSqlite(db);
    const runner = sqliteRunner(db);
    expect(await stored(runner)).toBe(docs.fingerprint);
    expect(docs.status(await stored(runner))).toBe('current');
  });

  it('keeps single quotes in the fingerprint intact (the tokenizer has some)', async () => {
    const custom = defineSearchTable({ name: 'custom_fts', columns: ['body'], tokenizer: "unicode61 tokenchars '-_'" });
    const db = new DatabaseSync(':memory:');
    migrateSqlite(db, custom);
    expect(await stored(sqliteRunner(db), custom)).toBe(custom.fingerprint);
  });

  it('runs again without error: the table and the fingerprint row are created only if missing', () => {
    const db = new DatabaseSync(':memory:');
    migrateSqlite(db);
    expect(() => migrateSqlite(db)).not.toThrow();
  });

  it('keeps the fingerprint of a table that already exists, so stale stems stay stale', async () => {
    const db = new DatabaseSync(':memory:');
    for (const statement of docs.createSql()) db.exec(statement);
    const old = JSON.stringify({ ...JSON.parse(docs.fingerprint), analyzer: 'fts5-stem-0+snowball-3.0.0' });
    db.prepare(`INSERT INTO ${META_TABLE} (name, value) VALUES (?, ?)`).run(docs.name, old);
    migrateSqlite(db);
    expect(docs.status(await stored(sqliteRunner(db)))).toBe('stems');
  });
});

describe('upgrade', () => {
  const setUp = async () => {
    const db = new DatabaseSync(':memory:');
    migrateSqlite(db);
    const runner = sqliteRunner(db);
    await fill(runner);
    return { db, runner };
  };
  const languages = [spanish, german];

  it('does nothing when the index is current', async () => {
    const { runner } = await setUp();
    expect(await docs.upgrade(runner, { languages })).toEqual({ status: 'current', rows: 0 });
  });

  it('rebuilds the stems after an analyzer change, and records the new fingerprint', async () => {
    const { db, runner } = await setUp();
    // What an older analyzer left: another fingerprint, and stems that no longer match.
    const old = JSON.stringify({ ...JSON.parse(docs.fingerprint), analyzer: 'fts5-stem-0+snowball-3.0.0' });
    db.prepare(`UPDATE ${META_TABLE} SET value = ? WHERE name = ?`).run(old, docs.name);
    db.exec("UPDATE docs_fts SET title_stem = '', body_stem = ''");
    expect(await found(runner, 'noche')).toEqual([]);
    expect(await docs.upgrade(runner, { languages, batchSize: 1 })).toEqual({ status: 'stems', rows: 2 });
    expect(await found(runner, 'noche')).toEqual([1]);
    expect(await found(runner, 'Nächte', german)).toEqual([2]);
    expect(await docs.upgrade(runner, { languages })).toEqual({ status: 'current', rows: 0 });
  });

  it('rebuilds the stems of a table that has no fingerprint', async () => {
    const { db, runner } = await setUp();
    db.exec(`DELETE FROM ${META_TABLE}`);
    expect(await docs.upgrade(runner, { languages })).toEqual({ status: 'stems', rows: 2 });
    expect(await stored(runner)).toBe(docs.fingerprint);
  });

  it('changes nothing when only a new table will do', async () => {
    const { runner } = await setUp();
    const wider = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body', 'summary'] });
    expect(await wider.upgrade(runner, { languages })).toEqual({ status: 'table', rows: 0 });
    expect(await stored(runner)).toBe(docs.fingerprint);
  });

  it('is current after dropping the table and running the new migration, as the docs say', async () => {
    const { db, runner } = await setUp();
    const wider = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body', 'summary'] });
    for (const sql of docs.dropSql()) db.exec(sql);
    for (const sql of wider.migrationSql()) db.exec(sql);
    expect(await stored(runner)).toBe(wider.fingerprint);
    expect(await wider.upgrade(runner, { languages })).toEqual({ status: 'current', rows: 0 });
  });

  it('drops a table on a database with no fingerprint table yet', () => {
    const db = new DatabaseSync(':memory:');
    for (const sql of docs.dropSql()) db.exec(sql);
    expect(db.prepare(`SELECT count(*) AS n FROM ${META_TABLE}`).get()).toEqual({ n: 0 });
  });
});

describe('sqliteRunner', () => {
  it('runs a batch in a transaction, and rolls it back if a statement fails', async () => {
    for (const db of [new DatabaseSync(':memory:'), new Database(':memory:')]) {
      db.exec('CREATE TABLE t (n INTEGER NOT NULL)');
      const runner = sqliteRunner(db);
      await runner.batch?.([{ sql: 'INSERT INTO t VALUES (?)', params: [1] }]);
      expect(() => runner.batch?.([
        { sql: 'INSERT INTO t VALUES (?)', params: [2] },
        { sql: 'INSERT INTO t VALUES (?)', params: [null] },
      ])).toThrow();
      expect((await runner.all('SELECT n FROM t', [])).map((r) => r.n)).toEqual([1]);
    }
  });
});

describe('Drizzle', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fts5-stem-drizzle-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('applies the migration with its statement breakpoints, then upgrades through $client', async () => {
    // What `drizzle-kit generate --custom` creates, filled in as docs/migrations.md shows.
    mkdirSync(join(dir, 'meta'));
    writeFileSync(join(dir, '0000_search.sql'), docs.migrationSql().map((s) => `${s};`).join('\n--> statement-breakpoint\n'));
    const journal = { version: '7', dialect: 'sqlite', entries: [{ idx: 0, version: '6', when: 1, tag: '0000_search', breakpoints: true }] };
    writeFileSync(join(dir, 'meta', '_journal.json'), JSON.stringify(journal));
    const db = drizzle(new Database(':memory:'));
    migrate(db, { migrationsFolder: dir });
    const runner = sqliteRunner(db.$client);
    await fill(runner);
    expect(await docs.upgrade(runner, { languages: [spanish, german] })).toEqual({ status: 'current', rows: 0 });
    expect(await found(runner, 'noche')).toEqual([1]);
  });
});

describe('Kysely', () => {
  it('applies the migration one statement at a time, then upgrades through a CompiledQuery runner', async () => {
    const db = new Kysely<Record<string, never>>({ dialect: new SqliteDialect({ database: new Database(':memory:') }) });
    const statements = docs.migrationSql();
    const migrator = new Migrator({
      db,
      provider: {
        getMigrations: async () => ({
          '0001_search': {
            up: async (k) => {
              for (const s of statements) await sql.raw(s).execute(k);
            },
            down: async (k) => {
              for (const s of docs.dropSql()) await sql.raw(s).execute(k);
            },
          },
        }),
      },
    });
    const { error, results } = await migrator.migrateToLatest();
    expect(error).toBeUndefined();
    expect(results?.map((r) => r.status)).toEqual(['Success']);
    const runner: SqlRunner = {
      all: async (q, params) => (await db.executeQuery<Record<string, unknown>>(CompiledQuery.raw(q, [...params]))).rows,
      run: (q, params) => db.executeQuery(CompiledQuery.raw(q, [...params])),
    };
    await fill(runner);
    expect(await docs.upgrade(runner, { languages: [spanish, german] })).toEqual({ status: 'current', rows: 0 });
    expect(await found(runner, 'noche')).toEqual([1]);
    await db.destroy();
  });
});
