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
import { defineSearchTable, META_TABLE, type SqliteDatabaseLike, type SqlRunner, sqliteRunner } from '../src/index';
import { german } from '../src/languages/de';
import { spanish } from '../src/languages/es';
import { french } from '../src/languages/fr';
import { fingerprintOf } from '../src/search';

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
    expect(await docs.upgrade(runner, { languages })).toEqual({ status: 'current', rows: 0, more: false });
  });

  it('rebuilds the stems after an analyzer change, and records the new fingerprint', async () => {
    const { db, runner } = await setUp();
    // What an older analyzer left: another fingerprint, and stems that no longer match.
    const old = JSON.stringify({ ...JSON.parse(docs.fingerprint), analyzer: 'fts5-stem-0+snowball-3.0.0' });
    db.prepare(`UPDATE ${META_TABLE} SET value = ? WHERE name = ?`).run(old, docs.name);
    db.exec("UPDATE docs_fts SET title_stem = '', body_stem = ''");
    expect(await found(runner, 'noche')).toEqual([]);
    expect(await docs.upgrade(runner, { languages, batchSize: 1 })).toEqual({ status: 'stems', rows: 2, more: false });
    expect(await found(runner, 'noche')).toEqual([1]);
    expect(await found(runner, 'Nächte', german)).toEqual([2]);
    expect(await docs.upgrade(runner, { languages })).toEqual({ status: 'current', rows: 0, more: false });
  });

  it('rebuilds the stems of a table that has no fingerprint', async () => {
    const { db, runner } = await setUp();
    db.exec(`DELETE FROM ${META_TABLE}`);
    expect(await docs.upgrade(runner, { languages })).toEqual({ status: 'stems', rows: 2, more: false });
    expect(await stored(runner)).toBe(docs.fingerprint);
  });

  it('changes nothing when only a new table will do', async () => {
    const { runner } = await setUp();
    const wider = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body', 'summary'] });
    expect(await wider.upgrade(runner, { languages })).toEqual({ status: 'table', rows: 0, more: false });
    expect(await stored(runner)).toBe(docs.fingerprint);
  });

  it('is current after dropping the table and running the new migration, as the docs say', async () => {
    const { db, runner } = await setUp();
    const wider = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body', 'summary'] });
    for (const sql of docs.dropSql()) db.exec(sql);
    for (const sql of wider.migrationSql()) db.exec(sql);
    expect(await stored(runner)).toBe(wider.fingerprint);
    expect(await wider.upgrade(runner, { languages })).toEqual({ status: 'current', rows: 0, more: false });
  });

  it('drops a table on a database with no fingerprint table yet', () => {
    const db = new DatabaseSync(':memory:');
    for (const sql of docs.dropSql()) db.exec(sql);
    expect(db.prepare(`SELECT count(*) AS n FROM ${META_TABLE}`).get()).toEqual({ n: 0 });
  });
});

describe('a rebuild that stops part way', () => {
  const languages = [spanish, german];
  const N = 10;
  /** Ten rows whose stems an older analyzer left empty, and that analyzer's fingerprint. */
  const setUp = async (table = docs, id = (i: number): number | bigint => i, runnerOf = sqliteRunner) => {
    const db = new DatabaseSync(':memory:');
    migrateSqlite(db, table);
    const runner = runnerOf(db);
    for (let i = 1; i <= N; i++) await runner.run(table.insertSql(), table.insertParams(id(i), i % 2 ? spanish : german, ['Noches', 'Nächte']));
    const expected = db.prepare('SELECT title_stem, body_stem FROM docs_fts ORDER BY rowid').all();
    const old = JSON.stringify({ ...JSON.parse(table.fingerprint), analyzer: 'fts5-stem-0+snowball-3.0.0' });
    await runner.run(`UPDATE ${META_TABLE} SET value = ? WHERE name = ?`, [old, table.name]);
    db.exec("UPDATE docs_fts SET title_stem = '', body_stem = ''");
    const done = () => Number(db.prepare("SELECT count(*) AS n FROM docs_fts WHERE title_stem <> ''").get()?.n);
    const stems = () => db.prepare('SELECT title_stem, body_stem FROM docs_fts ORDER BY rowid').all();
    return { db, runner, old, done, stems, expected };
  };

  for (const [maxRows, batchSize, calls] of [[4, 3, [4, 4, 2]], [5, 5, [5, 5, 0]], [1, 100, [...Array(N).fill(1), 0]], [N + 1, 4, [N]]] as const) {
    it(`goes through ${N} rows, ${maxRows} a call in batches of ${batchSize}`, async () => {
      const { runner, stems, expected } = await setUp();
      const rows: number[] = [];
      for (;;) {
        const result = await docs.upgrade(runner, { languages, maxRows, batchSize });
        expect(result.status).toBe('stems');
        rows.push(result.rows);
        expect(docs.status(await stored(runner))).toBe(result.more ? 'stems' : 'current');
        if (!result.more) break;
      }
      expect(rows).toEqual(calls);
      expect(stems()).toEqual(expected);
      expect(await stored(runner)).toBe(docs.fingerprint);
      expect(await docs.upgrade(runner, { languages })).toEqual({ status: 'current', rows: 0, more: false });
    });
  }

  for (const withBatch of [true, false]) {
    it(`goes on from the last whole batch after a crash (${withBatch ? 'batch' : 'run'})`, async () => {
      const { runner, stems, expected } = await setUp();
      // Fails partway through the third batch, as a Worker that ran out of queries would.
      let left = withBatch ? 2 : 11;
      const spend = <T>(query: () => T): T => {
        if (!left--) throw new Error('out of queries');
        return query();
      };
      const failing: SqlRunner = withBatch
        ? { ...runner, batch: (list) => spend(() => runner.batch?.(list)) }
        : { all: runner.all, run: (q, params) => spend(() => runner.run(q, params)) };
      await expect(docs.upgrade(failing, { languages, batchSize: 4 })).rejects.toThrow('out of queries');
      expect(docs.status(await stored(runner))).toBe('stems');
      // Eight rows were done and recorded: the next call has two left.
      expect(await docs.upgrade(runner, { languages, batchSize: 4 })).toEqual({ status: 'stems', rows: 2, more: false });
      expect(stems()).toEqual(expected);
    });
  }

  it('starts over with restart, or when it was rebuilding to another version', async () => {
    const { db, runner, old, done, stems, expected } = await setUp();
    await docs.upgrade(runner, { languages, maxRows: 6 });
    expect(done()).toBe(6);
    expect(await docs.rebuildStems(runner, { languages, restart: true })).toEqual({ rows: N, more: false });
    // Another version of the package got half way: none of its rows count.
    const other = JSON.stringify({ ...JSON.parse(docs.fingerprint), analyzer: undefined, tag: undefined, rebuild: { to: old, after: 6 } });
    db.prepare(`UPDATE ${META_TABLE} SET value = ? WHERE name = ?`).run(other, docs.name);
    db.exec("UPDATE docs_fts SET title_stem = '', body_stem = ''");
    expect(await docs.upgrade(runner, { languages })).toEqual({ status: 'stems', rows: N, more: false });
    expect(stems()).toEqual(expected);
  });

  it('is `table`, not a rebuild to go on with, when the columns changed in between', async () => {
    const { runner } = await setUp();
    await docs.upgrade(runner, { languages, maxRows: 6 });
    const wider = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body', 'summary'] });
    expect(await wider.upgrade(runner, { languages })).toEqual({ status: 'table', rows: 0, more: false });
  });

  it('keeps rows written and deleted while it is part way', async () => {
    const { runner } = await setUp();
    await docs.upgrade(runner, { languages, maxRows: 6 });
    await runner.run(docs.insertSql(), docs.insertParams(-3, spanish, ['Playas', '']));
    await runner.run(docs.insertSql(), docs.insertParams(2, spanish, ['Playas', '']));
    await runner.run(docs.insertSql(), docs.insertParams(9, spanish, ['Playas', '']));
    await runner.run(docs.deleteSql(), [6]);
    expect(await docs.upgrade(runner, { languages })).toEqual({ status: 'stems', rows: 4, more: false });
    expect((await found(runner, 'playa')).sort((a, b) => a - b)).toEqual([-3, 2, 9]);
    expect((await found(runner, 'noche')).sort((a, b) => a - b)).toEqual([1, 3, 5, 7]);
  });

  it('keeps every digit of a large rowid', async () => {
    const big = 2n ** 62n;
    // A client that reads integers as bigint, as node:sqlite does when asked.
    const bigints = (db: SqliteDatabaseLike) =>
      sqliteRunner({
        exec: (q) => db.exec(q),
        prepare: (q) => {
          const statement = (db as DatabaseSync).prepare(q);
          statement.setReadBigInts(true);
          return statement;
        },
      });
    const { runner, done } = await setUp(docs, (i) => big + BigInt(i), bigints);
    for (const n of [4, 8, 10]) {
      await docs.upgrade(runner, { languages, maxRows: 4 });
      expect(done()).toBe(n);
    }
    expect(docs.status(await stored(runner))).toBe('current');
  });

  // An application writing rows between a batch's read and its write, as an asynchronous client allows.
  it('leaves a row that changed since it was read as it is', async () => {
    const { db, runner } = await setUp();
    const write = db.prepare(docs.insertSql());
    let once = true;
    const racing: SqlRunner = {
      ...runner,
      all: async (q, params) => {
        const rows = await runner.all(q, params);
        if (once && q.includes('ORDER BY')) {
          once = false;
          write.run(...docs.insertParams(1, spanish, ['Montañas', '']));
          write.run(...docs.insertParams(3, german, ['Noches', 'Nächte'])); // only its language
          write.run(...docs.insertParams(5, spanish, ['noches', 'Nächte'])); // only its case
        }
        return rows;
      },
    };
    const expected = [1, 3, 5].map((id) => ({ 1: ['Montañas', ''], 3: ['Noches', 'Nächte'], 5: ['noches', 'Nächte'] })[id]);
    await docs.upgrade(racing, { languages });
    expect(docs.status(await stored(runner))).toBe('current');
    const rows = db.prepare('SELECT rowid, title, title_stem, lang FROM docs_fts WHERE rowid IN (1, 3, 5) ORDER BY rowid').all();
    expect(rows.map((x) => x.title)).toEqual(expected.map((x) => x?.[0]));
    expect(rows.map((x) => x.title_stem)).toEqual([spanish, german, spanish].map((l, i) => docs.stemValues(l, expected[i] as string[])[0]));
    expect(await found(runner, 'montaña')).toEqual([1]);
  });

  it('rebuilds rows with nulls, odd characters and no language', async () => {
    const { db, runner } = await setUp();
    const texts = [null, '', 'a\0noches', '\ud800 noches', ' noches ', "no'ches \\ %", 'cafe\u0301 noches'];
    for (const [i, t] of texts.entries()) await runner.run(docs.insertSql(), docs.insertParams(100 + i, spanish, [t, t]));
    await runner.run('INSERT INTO docs_fts (rowid, title, body, lang) VALUES (200, 42, 1.5, NULL)', []);
    db.exec("UPDATE docs_fts SET title_stem = 'old'");
    await docs.rebuildStems(runner, { languages, restart: true });
    expect(db.prepare("SELECT rowid FROM docs_fts WHERE title_stem = 'old'").all()).toEqual([]);
  });

  for (const withBatch of [true, false]) {
    it(`is never current for either version while it holds both's stems, wherever it fails (${withBatch ? 'batch' : 'run'})`, async () => {
      // The other version: the same table with untagged stems.
      const before = defineSearchTable({ name: docs.name, columns: docs.columns, tag: false });
      for (const batchSize of [3, 5, 100]) {
        for (let at = 0; ; at++) {
          const { db, runner } = await setUp();
          await before.rebuildStems(runner, { languages, restart: true });
          let left = at;
          const spend = <T>(query: () => T): T => {
            if (!left--) throw new Error('out of queries');
            return query();
          };
          const failing: SqlRunner = {
            all: (q, params) => spend(() => runner.all(q, params)),
            run: (q, params) => spend(() => runner.run(q, params)),
            ...(withBatch && { batch: (list) => spend(() => runner.batch?.(list)) }),
          };
          const failed = await docs.upgrade(failing, { languages, batchSize }).then(() => false, () => true);
          const tagged = Number(db.prepare("SELECT count(*) AS n FROM docs_fts WHERE title_stem GLOB 'es*' OR title_stem GLOB 'de*'").get()?.n);
          const now = await stored(runner);
          if (before.status(now) === 'current') expect(tagged).toBe(0);
          if (docs.status(now) === 'current') expect(tagged).toBe(N);
          // Whatever was recorded, each version can take the table over.
          for (const table of [before, docs]) {
            await table.upgrade(runner, { languages });
            const { title_stem } = db.prepare('SELECT title_stem FROM docs_fts WHERE rowid = 1').get() as { title_stem: string };
            expect(title_stem).toBe(table.stemValues(spanish, ['Noches', ''])[0]);
          }
          if (!failed) break;
        }
      }
    });
  }

  it('restart with maxRows, then calls without it', async () => {
    const { runner } = await setUp();
    await docs.upgrade(runner, { languages });
    const results = [await docs.rebuildStems(runner, { languages, maxRows: 6, restart: true })];
    while (results.at(-1)?.more) results.push(await docs.rebuildStems(runner, { languages, maxRows: 6 }));
    expect(results.map((x) => x.rows)).toEqual([6, 4]);
  });

  it('rebuildStems refuses a table that needs creating again', async () => {
    const { runner } = await setUp();
    const other = defineSearchTable({ name: docs.name, columns: docs.columns, tokenizer: 'unicode61' });
    const before = await stored(runner);
    for (const restart of [true, false]) await expect(other.rebuildStems(runner, { languages, restart })).rejects.toThrow(/new table/);
    expect(await stored(runner)).toBe(before);
  });

  it('refuses maxRows for ids it cannot record', async () => {
    const { runner } = await setUp();
    const dates: SqlRunner = { ...runner, all: async (q, params) => (await runner.all(q, params)).map((r) => ('id' in r ? { ...r, id: new Date(0) } : r)) };
    await expect(docs.upgrade(dates, { languages, maxRows: 4 })).rejects.toThrow(/maxRows/);
  });
});

describe('output versions', () => {
  const languages = [spanish, german, french];
  // As another version of the package would have stored it, with some languages' stems different.
  const from = (outputVersions: Record<string, number> | undefined, more = {}) =>
    JSON.stringify({ ...JSON.parse(docs.fingerprint), analyzer: 'fts5-stem-4+snowball-3.3.0', languages: outputVersions, ...more });
  /** One row per language, one in two and one in none, all with their stems emptied. */
  const setUp = async (fingerprint: string) => {
    const db = new DatabaseSync(':memory:');
    migrateSqlite(db);
    const runner = sqliteRunner(db);
    for (const [i, l] of [spanish, german, french, [spanish, french], null].entries()) await runner.run(docs.insertSql(), docs.insertParams(i + 1, l, ['Noches', '']));
    db.prepare(`UPDATE ${META_TABLE} SET value = ? WHERE name = ?`).run(fingerprint, docs.name);
    db.exec("UPDATE docs_fts SET title_stem = 'old'");
    const rebuilt = () => db.prepare("SELECT rowid FROM docs_fts WHERE title_stem <> 'old' ORDER BY rowid").all().map((r) => Number(r.rowid));
    return { runner, rebuilt };
  };

  it('rebuilds only the rows in languages whose stems changed', async () => {
    const { runner, rebuilt } = await setUp(from({ es: 2 }));
    expect(await docs.upgrade(runner, { languages })).toEqual({ status: 'stems', rows: 2, more: false });
    expect(rebuilt()).toEqual([1, 4]);
    expect(await stored(runner)).toBe(docs.fingerprint);
  });

  it('goes on with the same languages when it stopped part way', async () => {
    const { runner, rebuilt } = await setUp(from({ es: 2 }));
    const rows: number[] = [];
    for (let more = true; more; ) {
      const result = await docs.upgrade(runner, { languages, maxRows: 2, batchSize: 1 });
      rows.push(result.rows);
      more = result.more;
    }
    expect(rows).toEqual([1, 1, 0]);
    expect(rebuilt()).toEqual([1, 4]);
  });

  it('only records the fingerprint when no language changed', async () => {
    const { runner, rebuilt } = await setUp(from({}));
    // Not one row is rebuilt, so a language left out of the list doesn't matter.
    expect(await docs.upgrade(runner, { languages: [] })).toEqual({ status: 'stems', rows: 0, more: false });
    expect(rebuilt()).toEqual([]);
    expect(await stored(runner)).toBe(docs.fingerprint);
  });

  it("rebuilds rows in a language of the application's own, whatever changed", async () => {
    const own = { ...spanish, code: 'xx', name: 'Own', outputVersion: undefined as never };
    for (const [versions, expected] of [[{}, [6]], [{ de: 2 }, [2, 6]]] as const) {
      const { runner, rebuilt } = await setUp(from(versions));
      await runner.run(docs.insertSql(), docs.insertParams(6, own, ['Noches', '']));
      await runner.run("UPDATE docs_fts SET title_stem = 'old' WHERE rowid = 6", []);
      expect(await docs.upgrade(runner, { languages: [german, own] })).toEqual({ status: 'stems', rows: expected.length, more: false });
      expect(rebuilt()).toEqual(expected);
    }
  });

  it('keeps to the changed languages after failing in the first batch', async () => {
    const { runner, rebuilt } = await setUp(from({ es: 2 }));
    let left = 2;
    const failing: SqlRunner = {
      all: runner.all,
      run: (q, params) => {
        if (!left--) throw new Error('out of queries');
        return runner.run(q, params);
      },
    };
    await expect(docs.upgrade(failing, { languages })).rejects.toThrow('out of queries');
    expect(rebuilt()).toEqual([1]);
    expect(await docs.upgrade(runner, { languages: [spanish, french] })).toEqual({ status: 'stems', rows: 2, more: false });
    expect(rebuilt()).toEqual([1, 4]);
  });

  it('needs the languages of the rows it rebuilds, and no others', async () => {
    const { runner } = await setUp(from({ es: 2 }));
    await expect(docs.upgrade(runner, { languages: [spanish] })).rejects.toThrow(/"fr"/);
    expect(await docs.upgrade(runner, { languages: [spanish, french] })).toEqual({ status: 'stems', rows: 2, more: false });
  });

  it('rebuilds every row when it cannot tell, or when more than the languages changed', async () => {
    for (const fingerprint of [from(undefined), from({ es: 2 }, { tag: false })]) {
      const { runner, rebuilt } = await setUp(fingerprint);
      expect(await docs.upgrade(runner, { languages })).toEqual({ status: 'stems', rows: 5, more: false });
      // The row in no language has no stems.
      expect(rebuilt()).toEqual([1, 2, 3, 4, 5]);
    }
  });

  it('rebuildStems rebuilds every row, even after an upgrade that stopped part way', async () => {
    const { runner, rebuilt } = await setUp(from({ es: 2 }));
    expect(await docs.upgrade(runner, { languages, maxRows: 1 })).toEqual({ status: 'stems', rows: 1, more: true });
    expect(await docs.rebuildStems(runner, { languages })).toEqual({ rows: 5, more: false });
    expect(rebuilt()).toEqual([1, 2, 3, 4, 5]);
  });

  it('knows what changed from one release to a later one, and leaves the first fingerprints as they were', () => {
    const table = { columns: ['body'] };
    const at = (analyzer: string, versions: Record<string, number>) => fingerprintOf({ tag: true }, table, analyzer, versions);
    const first = at('fts5-stem-3+snowball-3.2.1', {});
    // What 0.1.0-alpha.8 and earlier recorded.
    expect(first.fingerprint).toBe('{"analyzer":"fts5-stem-3+snowball-3.2.1","tag":true,"columns":["body"]}');
    const second = at('fts5-stem-4+snowball-3.2.1', { es: 2 });
    const third = at('fts5-stem-5+snowball-3.3.0', { es: 2, de: 2, fr: 3 });
    expect(second.status(first.fingerprint)).toBe('stems');
    expect(second.changed(first.fingerprint)).toEqual(new Set(['es']));
    expect(third.changed(second.fingerprint)).toEqual(new Set(['de', 'fr']));
    expect(third.changed(first.fingerprint)).toEqual(new Set(['es', 'de', 'fr']));
    // An older version put back.
    expect(first.changed(third.fingerprint)).toEqual(new Set(['es', 'de', 'fr']));
    // Before output versions: no telling.
    expect(third.changed('{"analyzer":"fts5-stem-2+snowball-3.2.1","tag":true,"columns":["body"]}')).toBeNull();
    expect(third.changed(null)).toBeNull();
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
    expect(await docs.upgrade(runner, { languages: [spanish, german] })).toEqual({ status: 'current', rows: 0, more: false });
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
    expect(await docs.upgrade(runner, { languages: [spanish, german] })).toEqual({ status: 'current', rows: 0, more: false });
    expect(await found(runner, 'noche')).toEqual([1]);
    await db.destroy();
  });
});
