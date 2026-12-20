// The package as installed from JSR, on Deno (`deno add`) or Bun (`bunx jsr add`): the release
// workflow runs it after publishing, from a folder holding this file, fingerprint.mjs and the
// fixtures, next to the install. JSR builds what Bun installs itself, from the TypeScript source, so
// the last line, the analyzer fingerprints, is compared with the npm build's
// (compare-hashes.mjs).
import { createAnalyzer, defineSearchTable, findLanguage } from '@mmcintosh/fts5-stem';
import { languages } from '@mmcintosh/fts5-stem/all';
import { spanish } from '@mmcintosh/fts5-stem/es';
import { defineMysqlTable } from '@mmcintosh/fts5-stem/mysql';
import { definePostgresTable } from '@mmcintosh/fts5-stem/postgres';
import { spanishStopWords } from '@mmcintosh/fts5-stem/stopwords';
import { fingerprints } from './fingerprint.mjs';

const runtime = globalThis.Bun ? `bun ${Bun.version}` : `deno ${Deno.version.deno}`;
let failed = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};

check('languages', languages.length, 45);
check('Spanish stems, tagged', createAnalyzer(findLanguage('es', languages)).analyzeText('Las noches de verano'), 'eslas esnoch esde esveran');
check('stop words', spanishStopWords.has('de'), true);

// FTS5 in the runtime's SQLite, through the package's table.
const { exec, run, all } = globalThis.Bun
  ? await import('bun:sqlite').then(({ Database }) => {
      const db = new Database(':memory:');
      return { exec: (sql) => db.exec(sql), run: (sql, a) => db.query(sql).run(...a), all: (sql, a) => db.query(sql).all(...a) };
    })
  : await import('node:sqlite').then(({ DatabaseSync }) => {
      const db = new DatabaseSync(':memory:');
      return { exec: (sql) => db.exec(sql), run: (sql, a) => db.prepare(sql).run(...a), all: (sql, a) => db.prepare(sql).all(...a) };
    });
const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
for (const sql of docs.migrationSql()) exec(sql);
run(docs.insertSql(), docs.insertParams(1, spanish, ['Las noches de verano', 'Cuentos']));
run(docs.insertSql(), docs.insertParams(2, spanish, ['El día', 'Sol y playa']));
check('FTS5 search', all('SELECT rowid FROM docs_fts WHERE docs_fts MATCH ?', [docs.match('noche', spanish)]).map((r) => r.rowid), [1]);

check('PostgreSQL query', definePostgresTable({ name: 'docs', columns: ['title'] }).match('noches', spanish), "('noches':AB | 'esnoch':CD)");
check('MySQL query', defineMysqlTable({ name: 'docs', columns: ['title'] }).match('noches', spanish), '+(0wnoches 0sesnoch)');

console.log(`${runtime}, from JSR: ${failed ? `${failed} FAILED` : 'all passed'}`);
if (failed) throw new Error(`${failed} checks failed`);
console.log(JSON.stringify(fingerprints(createAnalyzer, languages)));
