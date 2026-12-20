// speed.mjs LANG: how long FTS5 and PostgreSQL take to find the 10 best rows for each MIRACL dev
// question, on the tables rank.mjs loaded (run it first, with the same POSTGRES_URL). Each question
// is searched requiring all words and any word, with stop words left out, ranked by rank() with the
// title weighing 5 times the body. Times are measured in this process, so PostgreSQL's include the
// round trip to the server. Writes results/LANG-speed.txt.
import { readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { defineSearchTable, findLanguage } from '../../dist/index.js';
import { definePostgresTable } from '../../dist/postgres.js';
import { languages } from '../../dist/all.js';

const L = process.argv[2] ?? 'es';
const DATA = `${process.env.MIRACL_WORK ?? new URL('../miracl/work', import.meta.url).pathname}/data/${L}`;
const WORK = new URL('work', import.meta.url).pathname;
const RESULTS = new URL('results', import.meta.url).pathname;
const language = languages.find((l) => l.code === L) ?? findLanguage(L);
// A dynamic import: the harness runs on every language, so it wants whichever list matches.
const stop = (await import('../../dist/stopwords.js'))[`${language.name.toLowerCase()}StopWords`];
const questions = readFileSync(`${DATA}/topics-dev.tsv`, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => l.split('\t')[1]);

const fts = defineSearchTable({ name: 'docs', columns: ['title', 'body'] });
const table = definePostgresTable({ name: `bench_${L}`, columns: ['title', 'body'], idType: 'text' });
const db = new DatabaseSync(`${WORK}/${L}.db`, { readOnly: true });
const client = new pg.Client({ connectionString: process.env.POSTGRES_URL });
await client.connect();
const passages = (await client.query(`SELECT count(*) AS n FROM ${table.name}`)).rows[0].n;
const weights = { title: 5 };
const ftsTop = db.prepare(`SELECT rowid FROM docs WHERE docs MATCH ? ORDER BY ${fts.rank({ weights })} LIMIT 10`);
const pgTop = `SELECT id FROM ${table.name} WHERE search @@ $1::tsquery ORDER BY ${table.rank({ weights })} DESC LIMIT 10`;

const stats = (a) => {
  const s = a.slice().sort((x, y) => x - y);
  const at = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(1);
  return `median ${at(0.5)} ms, p90 ${at(0.9)}, p99 ${at(0.99)}, max ${s.at(-1).toFixed(1)}`;
};
const lines = [`== ${L}: ${questions.length} dev questions, ${passages} passages, top 10 by rank(), stop words left out`];
for (const mode of ['all', 'any']) {
  const options = { mode, stopWords: stop };
  const times = { fts: [], pg: [] };
  // Once to warm the caches, then measured.
  for (const round of [0, 1]) {
    for (const q of questions) {
      const m = fts.match(q, language, options);
      const t = table.match(q, language, options);
      let start = performance.now();
      if (m) ftsTop.all(m);
      if (round) times.fts.push(performance.now() - start);
      start = performance.now();
      if (t) await client.query(pgTop, [t]);
      if (round) times.pg.push(performance.now() - start);
    }
  }
  lines.push(`${mode} words: FTS5 ${stats(times.fts)}; PostgreSQL ${stats(times.pg)}`);
}
await client.end();
console.log(lines.join('\n'));
writeFileSync(`${RESULTS}/${L}-speed.txt`, `${lines.join('\n')}\n`);
