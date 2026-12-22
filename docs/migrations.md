# Migrations and upgrades

A search table is an FTS5 virtual table, plus a small table, `fts5_stem_meta`, that records its fingerprint: the analyzer version, the tokenizer and the columns its stems were built with. If your project manages its schema with migrations, create both in a migration. After each upgrade of this package, call `upgrade()`, which rebuilds the stems in place if the analyzer changed.

The examples use this table; use the same options as in your application:

```ts
import { defineSearchTable } from 'fts5-stem';

const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
```

## The migration

`migrationSql()` gives the statements that create the two tables and record the fingerprint, as literal SQL with no parameters. Generate the migration once and commit it: a migration shouldn't change after it has run. This script prints it in the form each tool expects:

```js
// scripts/search-migration.mjs: prints the migration that creates the search table.
//   node scripts/search-migration.mjs           Wrangler (D1)
//   node scripts/search-migration.mjs drizzle   Drizzle
//   node scripts/search-migration.mjs json      Kysely, or anything else: a list of statements
import { defineSearchTable } from 'fts5-stem';

const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
const statements = docs.migrationSql();
const format = process.argv[2];
if (format === 'json') console.log(JSON.stringify(statements, null, 2));
else console.log(statements.map((s) => `${s};`).join(format === 'drizzle' ? '\n--> statement-breakpoint\n' : '\n'));
```

Every statement creates only what is missing, and a fingerprint already recorded is kept, so the migration is also safe on a database where the table exists: its stems keep the status they have.

### D1, with Wrangler

```sh
npx wrangler d1 migrations create <database> create_search   # creates migrations/000N_create_search.sql
node scripts/search-migration.mjs > migrations/000N_create_search.sql
npx wrangler d1 migrations apply <database> --local           # then --remote
```

D1's default export refuses a database with a virtual table. A newer export mode includes FTS5 tables, but its file can't be imported back into D1 ([Import and export data](https://developers.cloudflare.com/d1/best-practices/import-export-data/), [changelog](https://developers.cloudflare.com/changelog/post/2026-11-12-d1-export-virtual-tables/)).

### Drizzle

Drizzle's schema can't describe an FTS5 table, so the migration is a custom one. Drizzle runs one statement at a time, split at its `--> statement-breakpoint` lines, which the script adds:

```sh
npx drizzle-kit generate --custom --name=create_search   # creates drizzle/000N_create_search.sql
node scripts/search-migration.mjs drizzle > drizzle/000N_create_search.sql
```

Then apply it as your other migrations (`drizzle-kit migrate`, or `migrate()` at startup).

**`drizzle-kit push` drops tables that aren't in your schema**: the search table, its FTS5 shadow tables and `fts5_stem_meta`, with everything indexed (checked with drizzle-kit 0.31.11). If you use push, exclude them in `drizzle.config.ts`:

```ts
export default {
  // …
  tablesFilter: ['!docs_fts*', '!fts5_stem_meta'],
};
```

For `upgrade()`, the runner takes Drizzle's own client, `db.$client`: `d1Runner(db.$client)` with the D1 driver, `sqliteRunner(db.$client)` with `better-sqlite3`.

### Kysely

Kysely also runs one statement at a time. Paste the statements (`node scripts/search-migration.mjs json`) into the migration:

```ts
import { type Kysely, sql } from 'kysely';

// docs.migrationSql(), when this migration was written.
const statements = [
  'CREATE TABLE IF NOT EXISTS fts5_stem_meta …',
  'CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(…)',
  'INSERT INTO fts5_stem_meta (name, value) VALUES (…) ON CONFLICT (name) DO NOTHING',
];

export async function up(db: Kysely<unknown>) {
  for (const s of statements) await sql.raw(s).execute(db);
}

// docs.dropSql(), when this migration was written: the table, and its recorded fingerprint.
const dropStatements = [
  'DROP TABLE IF EXISTS docs_fts',
  'CREATE TABLE IF NOT EXISTS fts5_stem_meta …',
  "DELETE FROM fts5_stem_meta WHERE name = 'docs_fts'",
];

export async function down(db: Kysely<unknown>) {
  for (const s of dropStatements) await sql.raw(s).execute(db);
}
```

The runner for `upgrade()` passes the SQL and its parameters to Kysely as they are:

```ts
import { CompiledQuery } from 'kysely';

const runner = {
  all: async (sql, params) => (await db.executeQuery(CompiledQuery.raw(sql, [...params]))).rows,
  run: (sql, params) => db.executeQuery(CompiledQuery.raw(sql, [...params])),
};
```

The tests run it with Kysely's `SqliteDialect`.

### Durable Objects

A Durable Object's SQLite has no migration tool: create the tables when the object starts, then upgrade. A new table has no fingerprint yet, so `upgrade()` records it, after rebuilding its (zero) rows.

```ts
import { durableObjectRunner } from 'fts5-stem';

constructor(ctx, env) {
  super(ctx, env);
  ctx.blockConcurrencyWhile(async () => {
    for (const sql of docs.createSql()) ctx.storage.sql.exec(sql);
    await docs.upgrade(durableObjectRunner(ctx.storage), { languages: [spanish, german] });
  });
}
```

## The word list

If you [correct typos](../README.md#typos), the word list needs three more tables, created after the search table. `createSql()` gives their statements, also with no parameters, so add them to the script above:

```js
import { defineSearchTable, defineWordList } from 'fts5-stem';

const words = defineWordList(docs);
const statements = [...docs.migrationSql(), ...words.createSql()];
```

Like the others, they create only what is missing. With the default names the tables are `docs_fts_words`, `docs_fts_words_fts` and `docs_fts_words_vocab`, which the `tablesFilter` above already covers. The list starts empty: fill it with `refresh()` once the rows are in, and then from time to time, for example from a scheduled handler. Searches can run while it works.

`dropSql()` removes them. If you drop the search table and create it again, the word list can stay: call `refresh()` after refilling the table.

## PostgreSQL, MySQL and MariaDB

`definePostgresTable()` (from `fts5-stem/postgres`) and `defineMysqlTable()` (from `fts5-stem/mysql`) have the same `migrationSql()`, `upgrade()`, `status()` and `dropSql()`, and record their fingerprint in a `fts5_stem_meta` table of their own database. Generate the migration the same way, with the table's own options, and run its statements in order, one at a time:

```js
import { defineMysqlTable } from 'fts5-stem/mysql';

const docs = defineMysqlTable({ name: 'docs_search', columns: ['title', 'body'], weights: { title: 3 } });
console.log(docs.migrationSql().map((s) => `${s};`).join('\n'));
```

After an upgrade, pass `postgresRunner(client)` (node-postgres or PGlite) or `mysqlRunner(connection)` (mysql2) to `upgrade()`. A rebuild there rewrites each row's `tsvector`, or its search text, in place. For the MySQL table, changing `weights` also gives `stems`: the rebuild writes the columns as many times as the new weights say.

## After an upgrade of this package

```ts
import { d1Runner } from 'fts5-stem';

const { status, rows } = await docs.upgrade(d1Runner(env.DB), { languages: [spanish, german] });
```

A release that changes what is stored, the stems or, on PostgreSQL and MySQL, how words are written, says so at the top of its changelog entry. `upgrade()` then rebuilds in place, and where only some languages' stems changed, it rewrites only the rows in those; until it has, searches still run, and only the words whose stems or folding changed can be missed. Chinese, Japanese and Thai are split into words by the runtime's `Intl.Segmenter`, so a runtime upgrade can also split a few words differently: `rebuildStems()` with `restart: true` brings the index in line.

`languages` lists every language the rows use. What `status` means:

- `current`: nothing to do.
- `stems`: the analyzer changed (on PostgreSQL and MySQL, also the form of the tsvector or search text), an earlier rebuild wasn't finished, or no fingerprint was recorded. `upgrade()` has rebuilt in place the stems of every row that needed it, from its text and recorded languages, and recorded the new fingerprint. `rows` says how many this call rebuilt.
- `table`: the tokenizer or the columns changed, and `upgrade()` changed nothing: only a new table will do. Write a new migration that drops the table and its recorded fingerprint (the statements of `dropSql()`) and creates it again (the new `migrationSql()`), then refill it from your data.

A Worker has no hook that runs on deploy: call `upgrade()` from an admin route or a scheduled handler. [examples/d1-demo](../examples/d1-demo) has an admin route that rebuilds its stems.

### Large tables

`upgrade()` reads and writes `batchSize` rows at a time (100 by default) and records how far it got with each batch. If a call is cut short, by a query limit, a crash or a deploy, the next one goes on from there. `maxRows` stops a call after that many rows, and `more` in the result says whether to call again:

```ts
export default {
  // Every few minutes, from a cron trigger. Once the index is current, a call costs one query.
  async scheduled(event, env) {
    const { more } = await docs.upgrade(d1Runner(env.DB), { languages: [spanish, german], maxRows: 2000 });
    if (more) console.log('More rows to rebuild: going on at the next run');
  },
};
```

On D1, each batch is two queries, a read and one `batch()`, and a Worker request may run 50 queries on the Free plan and 1,000 on Paid ([D1's limits](https://developers.cloudflare.com/d1/platform/limits/)). At the default `batchSize`, `maxRows: 2000` stays within the Free plan's limit, and `maxRows: 40000` within Paid's, with some to spare for the request's own queries.

Until the last row is done, `status()` says `stems`, and rows not yet reached keep their old stems. Rows can be added, changed and deleted in the meantime, as long as that is done with the new version of the package: a row changed while its batch is being worked out keeps the stems it was written with. If the old version was put back for a while after a rebuild had begun, and wrote rows or ran `upgrade()` or `rebuildStems()`, start over with `restart: true`.

Pass `restart: true` to one call only. With `maxRows`, the calls after it go on without it; a call that always passes it starts over each time, and never finishes.

Run one rebuild of a table at a time. Two at once, both rebuilding to the same version, only repeat work, but `rebuildStems()`, or any call with `restart: true`, must have the table to itself, and two versions of the package that take turns on a table each start over.

`maxRows` counts every row gone through, also those left as they are because their language didn't change. Rows in a language of your own are always rebuilt when the analyzer version changes: their words go through this package's normalization too.

`rebuildStems()` rebuilds every row, also when the status is `current`, and goes on from where an unfinished rebuild stopped, unless `restart` is true. When the status is `table`, it throws.

### A table of your own

If you use `createAnalyzer()` and keep the stems in a table of your own, store each language's `outputVersion` with them. It is raised whenever that language's stems change, so after an upgrade of this package only the languages whose number differs need indexing again:

```ts
const { outputVersion } = createAnalyzer(spanish);
if (stored.es !== outputVersion) await reindex('es'); // your own
```

`ANALYZER_VERSION` changes when any language's does. It also names the Snowball release, so it can change while every language's stems stay as they were.

### Runners

The ready-made runners are `d1Runner(env.DB)`, `durableObjectRunner(ctx.storage)` and `sqliteRunner(db)` for `node:sqlite`, `better-sqlite3` and `bun:sqlite`. For another client, a runner is two functions: `all(sql, params)` returns rows as objects, and `run(sql, params)` runs a statement. An optional third, `batch(statements)`, runs a list of `{ sql, params }` in one transaction; with it, a word list's `refresh()` writes only what changed to the list's index, instead of filling the index again.
