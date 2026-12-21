// rank.mjs LANG: how InnoDB's relevance orders the rows defineMysqlTable finds, against FTS5's bm25
// with the package's default weights, on MIRACL dev questions (nDCG@10 and Recall@100); then how long
// each engine takes to find the 10 best rows, requiring all words and any word.
//
// It runs after bench/postgres/rank.mjs, and builds on it: the same passages (every passage judged
// for a dev question, and others chosen by a hash of their id, up to PASSAGES, default 250,000), the
// same questions, FTS5's scores from bench/postgres/results/LANG.json, and its FTS5 database for the
// timings. Each question is searched in `any` mode for ranking, with the language's stop words left
// out, as match() does. The title weighs 5 times the body in FTS5, and is written 3 times in
// MySQL ({ weights: { title: 3 } }), which ranked best of 1, 3, 5 and 10 times.
//
// Needs a MySQL or MariaDB server: MYSQL_URL, for example mysql://root:t@127.0.0.1:3306/t. Writes
// results/LANG.txt and LANG.json. REUSE=1 ranks on the table a run before loaded.
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import readline from 'node:readline';
import { createGunzip } from 'node:zlib';
import mysql from 'mysql2/promise';
import { defineSearchTable, findLanguage } from '../../dist/index.js';
import { defineMysqlTable } from '../../dist/mysql.js';
import { languages } from '../../dist/all.js';

const L = process.argv[2] ?? 'es';
const PASSAGES = Number(process.env.PASSAGES ?? 250000);
const DATA = `${process.env.MIRACL_WORK ?? new URL('../miracl/work', import.meta.url).pathname}/data/${L}`;
const PG = new URL('../postgres/', import.meta.url).pathname;
const RESULTS = new URL('results', import.meta.url).pathname;
const language = languages.find((l) => l.code === L) ?? findLanguage(L);
// A dynamic import: the harness runs on every language, so it wants whichever list matches.
const stop = (await import('../../dist/stopwords.js'))[`${language.name.toLowerCase()}StopWords`];
const t0 = Date.now();

// Dev questions with at least one relevant passage, and their judgments, as bench/postgres reads them.
const qrels = new Map();
for (const line of readFileSync(`${DATA}/qrels-dev.tsv`, 'utf8').split('\n').filter(Boolean)) {
  const [q, , d, rel] = line.split('\t');
  if (!qrels.has(q)) qrels.set(q, new Map());
  qrels.get(q).set(d, Number(rel));
}
const allQuestions = readFileSync(`${DATA}/topics-dev.tsv`, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => l.split('\t'));
const topics = allQuestions.filter(([q]) => [...(qrels.get(q)?.values() ?? [])].some((v) => v > 0));
const judged = new Set([...qrels.values()].flatMap((m) => [...m.keys()]));
const fts5 = JSON.parse(readFileSync(`${PG}results/${L}.json`, 'utf8'));
const base = 'FTS5 bm25 (rank() default)';
if (fts5.questions !== topics.length) throw new Error(`bench/postgres/results/${L}.json has ${fts5.questions} questions, not ${topics.length}`);

// FNV-1a of the id, for a sample that doesn't depend on the file's order.
const hash = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h / 4294967296;
};
let total = 0;
const ids = [];
const rl = readline.createInterface({ input: createReadStream(`${DATA}/docs-sampled.jsonl.gz`).pipe(createGunzip()) });
for await (const line of rl) {
  total++;
  ids.push(JSON.parse(line).docid);
}
const share = (PASSAGES - judged.size) / (total - judged.size);
const keep = new Set(ids.filter((d) => judged.has(d) || hash(d) < share));
if (keep.size !== fts5.passages) throw new Error(`${keep.size} passages, but bench/postgres ranked ${fts5.passages}`);
console.log(`${L}: ${topics.length} dev questions, ${keep.size} of ${total} passages`);

const table = defineMysqlTable({ name: `bench_${L}`, columns: ['title', 'body'], idType: 'VARCHAR(64)', weights: { title: 3 } });
const connection = await mysql.createConnection({ uri: process.env.MYSQL_URL, charset: 'utf8mb4', allowPublicKeyRetrieval: true });
const [[server]] = await connection.query('SELECT version() AS v, @@innodb_buffer_pool_size AS pool');
if (process.env.REUSE !== '1') {
  for (const sql of table.dropSql()) await connection.query(sql);
  for (const sql of table.createSql()) await connection.query(sql);
  // Loading first and indexing after is faster than indexing each row.
  await connection.query(`ALTER TABLE ${table.name} DROP INDEX ${table.name}_search`);
  let batch = [];
  const flush = async () => {
    if (batch.length) await connection.query(`INSERT INTO ${table.name} VALUES ?`, [batch]);
    batch = [];
  };
  const docs = readline.createInterface({ input: createReadStream(`${DATA}/docs-sampled.jsonl.gz`).pipe(createGunzip()) });
  for await (const line of docs) {
    const d = JSON.parse(line);
    if (!keep.has(d.docid)) continue;
    batch.push(table.insertParams(d.docid, language, [d.title, d.text]));
    if (batch.length === 500) await flush();
  }
  await flush();
  await connection.query(`ALTER TABLE ${table.name} ADD FULLTEXT KEY ${table.name}_search (search)`);
  await connection.query(`OPTIMIZE TABLE ${table.name}`);
}
console.log(`loaded in ${((Date.now() - t0) / 1000).toFixed(0)} s`);

const top = (n) => `SELECT id FROM ${table.name} WHERE ${table.matchSql()} ORDER BY ${table.rank()} DESC, id LIMIT ${n}`;
const ranked = [];
for (const [, question] of topics) {
  const q = table.match(question, language, { mode: 'any', stopWords: stop });
  ranked.push(q ? (await connection.query(top(100), [q, q]))[0].map((r) => r.id) : []);
}

const ndcg10 = (list, rel) => {
  let dcg = 0;
  list.slice(0, 10).forEach((d, i) => {
    dcg += (rel.get(d) || 0) / Math.log2(i + 2);
  });
  const ideal = [...rel.values()].filter((v) => v > 0).sort((a, b) => b - a).slice(0, 10);
  const idcg = ideal.reduce((s, v, i) => s + v / Math.log2(i + 2), 0);
  return idcg ? dcg / idcg : 0;
};
const recall100 = (list, rel) => {
  const pos = [...rel].filter(([, v]) => v > 0).map(([d]) => d);
  return pos.filter((d) => list.includes(d)).length / pos.length;
};
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const rng = (seed) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};
// Paired randomization test (two-sided, 20,000 sign flips) and a 95% bootstrap interval.
const compare = (a, b) => {
  const d = a.map((x, i) => x - b[i]);
  const obs = Math.abs(mean(d));
  const flip = rng(7);
  let hit = 0;
  for (let t = 0; t < 20000; t++) {
    let s = 0;
    for (const x of d) s += flip() < 0.5 ? x : -x;
    if (Math.abs(s / d.length) >= obs - 1e-12) hit++;
  }
  const pickOne = rng(11);
  const boot = [];
  for (let t = 0; t < 10000; t++) {
    let s = 0;
    for (let i = 0; i < d.length; i++) s += d[Math.floor(pickOne() * d.length)];
    boot.push(s / d.length);
  }
  boot.sort((x, y) => x - y);
  return { diff: mean(d), p: (hit + 1) / 20001, ci: [boot[249], boot[9749]] };
};
const name = 'InnoDB relevance, title x3';
const scores = {
  [base]: fts5.scores[base],
  [name]: { ndcg: ranked.map((l, i) => ndcg10(l, qrels.get(topics[i][0]))), recall: ranked.map((l, i) => recall100(l, qrels.get(topics[i][0]))) },
};

// Timings: the 10 best rows for every dev question, all words and any word, FTS5 on bench/postgres's
// database with the title weighing 5 times the body. Once to warm the caches, then measured.
const fts = defineSearchTable({ name: 'docs', columns: ['title', 'body'] });
const db = new DatabaseSync(`${PG}work/${L}.db`, { readOnly: true });
const ftsTop = db.prepare(`SELECT rowid FROM docs WHERE docs MATCH ? ORDER BY ${fts.rank({ weights: { title: 5 } })} LIMIT 10`);
const stats = (a) => {
  const s = a.slice().sort((x, y) => x - y);
  const at = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(1);
  return `median ${at(0.5)} ms, p90 ${at(0.9)}, p99 ${at(0.99)}, max ${s.at(-1).toFixed(1)}`;
};
const speed = [];
for (const mode of ['all', 'any']) {
  const options = { mode, stopWords: stop };
  const times = { fts: [], mysql: [] };
  for (const round of [0, 1]) {
    for (const [, question] of allQuestions) {
      const m = fts.match(question, language, options);
      const q = table.match(question, language, options);
      let start = performance.now();
      if (m) ftsTop.all(m);
      if (round) times.fts.push(performance.now() - start);
      start = performance.now();
      if (q) await connection.query(top(10), [q, q]);
      if (round) times.mysql.push(performance.now() - start);
    }
  }
  speed.push(`${mode} words: FTS5 ${stats(times.fts)}; MySQL ${stats(times.mysql)}`);
}
await connection.end();

const f = (x) => x.toFixed(3);
const c = compare(scores[name].ndcg, scores[base].ndcg);
const lines = [
  `== ${L}: ${topics.length} dev questions, ${keep.size} passages (every judged one, and a sample), any word, stop words left out; ${server.v}, buffer pool ${server.pool / 2 ** 20} MB; ${((Date.now() - t0) / 1000).toFixed(0)} s`,
  'nDCG@10 and Recall@100; the difference against FTS5, with a 95% interval and p.',
  `${base.padEnd(28)} ${f(mean(scores[base].ndcg))}  R@100 ${f(mean(scores[base].recall))}`,
  `${name.padEnd(28)} ${f(mean(scores[name].ndcg))}  R@100 ${f(mean(scores[name].recall))}  ${c.diff >= 0 ? '+' : ''}${f(c.diff)} [${f(c.ci[0])}, ${f(c.ci[1])}], p ${c.p < 0.001 ? '<0.001' : c.p.toFixed(3)}`,
  `Time for the 10 best rows, ${allQuestions.length} dev questions, stop words left out:`,
  ...speed,
];
console.log(lines.join('\n'));
writeFileSync(`${RESULTS}/${L}.txt`, `${lines.join('\n')}\n`);
writeFileSync(`${RESULTS}/${L}.json`, `${JSON.stringify({ passages: keep.size, questions: topics.length, scores })}\n`);
