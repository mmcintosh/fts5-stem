// rank.mjs LANG: how PostgreSQL's ts_rank orders the rows definePostgresTable finds, against FTS5's
// bm25 with the package's default weights, on MIRACL dev questions (nDCG@10 and Recall@100).
//
// Both engines get the same passages: every passage judged for a dev question, and others chosen
// by a hash of their id, up to PASSAGES (default 250,000). Each question is searched in `any`
// mode with the language's stop words left out, as match() does; both engines find the same rows
// (test/postgres.test.ts checks that), so only the order differs. The title weighs 5 times the body.
//
// Needs the MIRACL data from bench/miracl/fetch.sh and a PostgreSQL server: POSTGRES_URL, for
// example postgres://postgres:t@127.0.0.1:5432/postgres. Writes results/LANG.txt and LANG.json.
// REUSE=1 ranks on the tables a run before loaded, without loading them again.
import { createReadStream, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createGunzip } from 'node:zlib';
import pg from 'pg';
import { defineSearchTable, findLanguage } from '../../dist/index.js';
import { definePostgresTable } from '../../dist/postgres.js';
import { languages } from '../../dist/all.js';

// Split on \n only: node:readline also breaks lines at U+2028 and U+2029, which occur in passages.
async function* jsonLines(stream) {
  let buf = '';
  for await (const chunk of stream.setEncoding('utf8')) {
    buf += chunk;
    let i = buf.indexOf('\n');
    while (i >= 0) {
      yield buf.slice(0, i);
      buf = buf.slice(i + 1);
      i = buf.indexOf('\n');
    }
  }
  if (buf) yield buf;
}

const L = process.argv[2] ?? 'es';
const PASSAGES = Number(process.env.PASSAGES ?? 250000);
const DATA = `${process.env.MIRACL_WORK ?? new URL('../miracl/work', import.meta.url).pathname}/data/${L}`;
const WORK = new URL('work', import.meta.url).pathname;
const RESULTS = new URL('results', import.meta.url).pathname;
const language = languages.find((l) => l.code === L) ?? findLanguage(L);
// A dynamic import: the harness runs on every language, so it wants whichever list matches.
const stop = (await import('../../dist/stopwords.js'))[`${language.name.toLowerCase()}StopWords`];
const t0 = Date.now();

// Dev questions with at least one relevant passage, and their judgments.
const qrels = new Map();
for (const line of readFileSync(`${DATA}/qrels-dev.tsv`, 'utf8').split('\n').filter(Boolean)) {
  const [q, , d, rel] = line.split('\t');
  if (!qrels.has(q)) qrels.set(q, new Map());
  qrels.get(q).set(d, Number(rel));
}
const topics = readFileSync(`${DATA}/topics-dev.tsv`, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => l.split('\t'))
  .filter(([q]) => [...(qrels.get(q)?.values() ?? [])].some((v) => v > 0));
const judged = new Set([...qrels.values()].flatMap((m) => [...m.keys()]));

// FNV-1a of the id, for a sample that doesn't depend on the file's order.
const hash = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h / 4294967296;
};
let total = 0;
const ids = [];
for await (const line of jsonLines(createReadStream(`${DATA}/docs-sampled.jsonl.gz`).pipe(createGunzip()))) {
  total++;
  ids.push(JSON.parse(line).docid);
}
const share = (PASSAGES - judged.size) / (total - judged.size);
const keep = new Set(ids.filter((d) => judged.has(d) || hash(d) < share));
console.log(`${L}: ${topics.length} dev questions, ${keep.size} of ${total} passages (${judged.size} judged)`);

const fts = defineSearchTable({ name: 'docs', columns: ['title', 'body'] });
const table = definePostgresTable({ name: `bench_${L}`, columns: ['title', 'body'], idType: 'text' });
const REUSE = process.env.REUSE === '1';
mkdirSync(WORK, { recursive: true });
if (!REUSE) rmSync(`${WORK}/${L}.db`, { force: true });
const db = new DatabaseSync(`${WORK}/${L}.db`);
const client = new pg.Client({ connectionString: process.env.POSTGRES_URL });
await client.connect();
if (!REUSE) {
  for (const sql of fts.createSql()) db.exec(sql);
  db.exec('CREATE TABLE ids (rowid INTEGER PRIMARY KEY, docid TEXT)');
  for (const sql of table.dropSql()) await client.query(sql);
  for (const sql of table.createSql().slice(0, 2)) await client.query(sql);

  const insert = db.prepare(fts.insertSql());
  const insertId = db.prepare('INSERT INTO ids VALUES (?, ?)');
  let rowid = 0;
  let batch = [];
  const flush = async () => {
    if (!batch.length) return;
    const params = [];
    const values = batch.map((p, i) => {
      params.push(...p);
      return `($${i * 5 + 1}, $${i * 5 + 2}, $${i * 5 + 3}, $${i * 5 + 4}, $${i * 5 + 5}::tsvector)`;
    });
    await client.query(`INSERT INTO ${table.name} VALUES ${values.join(', ')}`, params);
    batch = [];
  };
  db.exec('BEGIN');
  for await (const line of jsonLines(createReadStream(`${DATA}/docs-sampled.jsonl.gz`).pipe(createGunzip()))) {
    const d = JSON.parse(line);
    if (!keep.has(d.docid)) continue;
    rowid++;
    insert.run(...fts.insertParams(rowid, language, [d.title, d.text]));
    insertId.run(rowid, d.docid);
    batch.push(table.insertParams(d.docid, language, [d.title, d.text]));
    if (batch.length === 500) await flush();
  }
  await flush();
  db.exec('COMMIT');
  await client.query(table.createSql()[2]);
  await client.query(`ANALYZE ${table.name}`);
}
console.log(`loaded in ${((Date.now() - t0) / 1000).toFixed(0)} s`);

// The orderings: FTS5 as rank() gives it by default, and ts_rank and ts_rank_cd at stem weights 1
// and 4 with several normalizations (bit masks: 1 divides by 1 + log of the length, 2 by the length,
// 8 by the number of distinct words, 16 by 1 + its log).
const weights = { title: 5 };
const VARIANTS = [
  ...[4, 1].flatMap((stemWeight) =>
    [0, 1, 2, 8, 16].map((normalization) => ({ name: `ts_rank stem ${stemWeight} norm ${normalization}`, sql: table.rank({ weights, stemWeight, normalization }) })),
  ),
  ...[0, 1, 2].map((normalization) => ({
    name: `ts_rank_cd stem 4 norm ${normalization}`,
    sql: table.rank({ weights, normalization }).replace('ts_rank(', 'ts_rank_cd('),
  })),
];
const ftsRank = db.prepare(`SELECT docid FROM docs JOIN ids ON ids.rowid = docs.rowid WHERE docs MATCH ? ORDER BY ${fts.rank({ weights })} LIMIT 100`);
const base = 'FTS5 bm25 (rank() default)';
const ranked = { [base]: [] };
for (const v of VARIANTS) ranked[v.name] = [];
const pgSql = `SELECT id, ${VARIANTS.map((v, i) => `${v.sql} AS r${i}`).join(', ')} FROM ${table.name} WHERE search @@ $1::tsquery`;
const times = { fts: [], pg: [] };
for (const [, question] of topics) {
  const options = { mode: 'any', stopWords: stop };
  const m = fts.match(question, language, options);
  let t = performance.now();
  ranked[base].push(m ? ftsRank.all(m).map((r) => r.docid) : []);
  times.fts.push(performance.now() - t);
  const q = table.match(question, language, options);
  t = performance.now();
  const rows = q ? (await client.query(pgSql, [q])).rows : [];
  times.pg.push(performance.now() - t);
  // Ties broken by id, so the order doesn't depend on the plan.
  VARIANTS.forEach((v, i) => {
    ranked[v.name].push(
      rows
        .slice()
        .sort((a, b) => b[`r${i}`] - a[`r${i}`] || (a.id < b.id ? -1 : 1))
        .slice(0, 100)
        .map((r) => r.id),
    );
  });
}
await client.end();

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
const scores = Object.fromEntries(
  Object.entries(ranked).map(([name, lists]) => [
    name,
    { ndcg: lists.map((l, i) => ndcg10(l, qrels.get(topics[i][0]))), recall: lists.map((l, i) => recall100(l, qrels.get(topics[i][0]))) },
  ]),
);
const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
const lines = [
  `== ${L}: ${topics.length} dev questions, ${keep.size} passages (every judged one, and a sample), any word, stop words left out; ${((Date.now() - t0) / 1000).toFixed(0)} s`,
  `Median time per question: FTS5 top 100 ${median(times.fts).toFixed(1)} ms; PostgreSQL, every match with ${VARIANTS.length} ranks, ${median(times.pg).toFixed(1)} ms.`,
  'nDCG@10 and Recall@100; differences against FTS5, with a 95% interval and p.',
];
for (const [name, s] of Object.entries(scores)) {
  const c = name === base ? null : compare(s.ndcg, scores[base].ndcg);
  const f = (x) => (x >= 0 ? '+' : '') + x.toFixed(3);
  lines.push(
    `${name.padEnd(28)} ${mean(s.ndcg).toFixed(3)}  R@100 ${mean(s.recall).toFixed(3)}${c ? `  ${f(c.diff)} [${f(c.ci[0])}, ${f(c.ci[1])}], p ${c.p < 0.001 ? '<0.001' : c.p.toFixed(3)}` : ''}`,
  );
}
console.log(lines.join('\n'));
mkdirSync(RESULTS, { recursive: true });
writeFileSync(`${RESULTS}/${L}.txt`, `${lines.join('\n')}\n`);
writeFileSync(`${RESULTS}/${L}.json`, JSON.stringify({ passages: keep.size, questions: topics.length, scores }));
