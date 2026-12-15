// mixed.mjs: how to choose the query's language when one table holds several. See README.md.
//   node bench/detect/mixed.mjs build         index passages in five languages into one table
//   node bench/detect/mixed.mjs run LANG      score that language's questions (run these in parallel)
//   node bench/detect/mixed.mjs passages      detect the language of 5,000 indexed passages
//   node bench/detect/mixed.mjs report        compare the strategies, from every run's results
// Uses the package in dist/ (pnpm build first), the MIRACL data that bench/miracl/fetch.sh
// downloads, and ELD's medium database as the detector.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { eld } from 'eld/medium';
import { defineSearchTable, pickLanguages } from '../../dist/index.js';
import { english, finnish, french, german, spanish } from '../../dist/all.js';

const LANGUAGES = [english, spanish, french, german, finnish];
const CODES = LANGUAGES.map((l) => l.code);
const ROOT = `${process.env.MIRACL_WORK ?? new URL('../miracl/work', import.meta.url).pathname}/`;
const DB = `${ROOT}db/mixed.db`;
const RESULTS = new URL('results/', import.meta.url).pathname;
const MARGINS = [0, 0.05, 0.1, 0.15, 0.2, 0.3];
const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

const readQrels = (lang) => {
  const all = new Map();
  for (const line of fs.readFileSync(`${ROOT}data/${lang}/qrels-dev.tsv`, 'utf8').split('\n').filter(Boolean)) {
    const [q, , d, r] = line.split(/\s+/);
    if (!all.has(q)) all.set(q, new Map());
    all.get(q).set(d, Number(r));
  }
  return all;
};
// Split on \n only: node:readline also breaks on U+2028 and U+2029, which occur in passages.
async function* lines(stream) {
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

async function build() {
  fs.mkdirSync(`${ROOT}db`, { recursive: true });
  fs.rmSync(DB, { force: true });
  const db = new DatabaseSync(DB);
  db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; CREATE TABLE ids(rowid INTEGER PRIMARY KEY, docid TEXT, lang TEXT)');
  for (const sql of docs.createSql()) db.exec(sql);
  const insert = db.prepare(docs.insertSql());
  const insertId = db.prepare('INSERT INTO ids VALUES (?, ?, ?)');
  let n = 0;
  for (const language of LANGUAGES) {
    const { code } = language;
    const dir = `${ROOT}data/${code}`;
    const judged = new Set([...readQrels(code).values()].flatMap((m) => [...m.keys()]));
    // About 200,000 passages each: every passage judged for a dev question, and 1 in 5 (Finnish,
    // whose corpus is whole, 1 in 10) of the others, by a hash of the id.
    const mod = code === 'fi' ? 10 : 5;
    const before = n;
    db.exec('BEGIN');
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl.gz')).sort()) {
      for await (const line of lines(fs.createReadStream(`${dir}/${file}`).pipe(zlib.createGunzip()))) {
        if (!line) continue;
        const d = JSON.parse(line);
        if (!judged.has(d.docid) && zlib.crc32(`m${d.docid}`) % mod) continue;
        n++;
        insert.run(...docs.insertParams(n, language, [d.title, d.text]));
        insertId.run(n, d.docid, code);
      }
    }
    db.exec('COMMIT');
    console.log(`${code}: ${n - before} passages`);
  }
  db.exec("INSERT INTO docs_fts(docs_fts) VALUES ('optimize')");
  db.close();
}

/** A keyword search made from a question: its two longest words, in order, in lower case. */
const twoWords = (question) => {
  const words = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*/gu) ?? [])].filter((w) => !/^\p{N}+$/u.test(w));
  return words
    .map((w, i) => [w, i])
    .sort((x, y) => y[0].length - x[0].length)
    .slice(0, 2)
    .sort((x, y) => x[1] - y[1])
    .map((x) => x[0])
    .join(' ');
};

function run(code) {
  const own = LANGUAGES.find((l) => l.code === code);
  if (!own) throw new Error(`run takes one of ${CODES.join(', ')}`);
  const db = new DatabaseSync(DB, { readOnly: true });
  const search = db.prepare(`SELECT ids.docid, ids.lang FROM (SELECT rowid AS r FROM docs_fts WHERE docs_fts MATCH ? ORDER BY ${docs.rank({ weights: { title: 5 } })} LIMIT 10) JOIN ids ON ids.rowid = r`);
  const qrels = readQrels(code);
  const questions = fs.readFileSync(`${ROOT}data/${code}/topics-dev.tsv`, 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'))
    .filter(([q]) => [...(qrels.get(q)?.values() ?? [])].some((v) => v > 0))
    // About 300 per language, by a hash of the id.
    .filter(([q], _, all) => zlib.crc32(q) % Math.max(1, Math.round(all.length / 300)) === 0);
  const ndcg10 = (rows, rel) => {
    let dcg = 0;
    rows.forEach((r, i) => { if (r.lang === code) dcg += (rel.get(r.docid) || 0) / Math.log2(i + 2); });
    let ideal = 0;
    for (let i = 0; i < Math.min(10, [...rel.values()].filter((v) => v > 0).length); i++) ideal += 1 / Math.log2(i + 2);
    return dcg / ideal;
  };
  const out = [];
  for (const [qid, question] of questions) {
    for (const [kind, text] of [['question', question], ['two words', twoWords(question)]]) {
      const scores = eld.detect(text).getScores();
      const cache = new Map();
      const score = (languages) => {
        const key = languages.map((l) => l.code).join();
        if (!cache.has(key)) {
          const match = docs.match(text, languages, { mode: 'any', syntax: 'words' });
          cache.set(key, ndcg10(match ? search.all(match) : [], qrels.get(qid)));
        }
        return cache.get(key);
      };
      const picks = MARGINS.map((margin) => pickLanguages(scores, { languages: LANGUAGES, margin }));
      out.push({
        qid, kind, lang: code,
        known: score([own]),
        all: score(LANGUAGES),
        none: score([]),
        picked: picks.map((p) => p.length === 1 ? p[0].code : null),
        pickedNdcg: picks.map(score),
      });
    }
  }
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(`${RESULTS}${code}.json`, `[\n${out.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`);
  console.log(`${code}: ${questions.length} questions`);
}

/** Rows with no language: detection on 5,000 passages, evenly spaced through the table. */
function passages() {
  const db = new DatabaseSync(DB, { readOnly: true });
  const total = db.prepare('SELECT count(*) AS n FROM ids').get().n;
  const row = db.prepare('SELECT body, ids.lang AS own FROM docs_fts JOIN ids ON ids.rowid = docs_fts.rowid WHERE docs_fts.rowid = ?');
  const N = 5000;
  const out = [];
  for (const margin of [0, 0.1]) {
    let alone = 0;
    let right = 0;
    for (let i = 0; i < N; i++) {
      const { body, own } = row.get(1 + Math.floor((i * total) / N));
      const picked = pickLanguages(eld.detect(body).getScores(), { languages: LANGUAGES, margin });
      if (picked.length !== 1) continue;
      alone++;
      if (picked[0].code === own) right++;
    }
    out.push(`passages, margin ${margin}: one language for ${((alone / N) * 100).toFixed(1)}%, right for ${((right / alone) * 100).toFixed(1)}% of those`);
  }
  fs.writeFileSync(`${RESULTS}passages.txt`, `${out.join('\n')}\n`);
  console.log(out.join('\n'));
}

/** Two-sided paired randomization test, 20,000 sign flips, as in bench/miracl. */
function compare(a, b) {
  let state = 7;
  const rnd = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const d = a.map((x, i) => x - b[i]);
  const observed = Math.abs(mean(d));
  let hit = 0;
  for (let t = 0; t < 20000; t++) {
    let s = 0;
    for (const x of d) s += rnd() < 0.5 ? x : -x;
    if (Math.abs(s / d.length) >= observed - 1e-12) hit++;
  }
  const p = (hit + 1) / 20001;
  return `${mean(d) >= 0 ? '+' : ''}${mean(d).toFixed(3)} (p ${p < 0.001 ? '< 0.001' : p.toFixed(3)})`;
}

function report() {
  const rows = CODES.flatMap((c) => JSON.parse(fs.readFileSync(`${RESULTS}${c}.json`, 'utf8')));
  const out = [];
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  for (const kind of ['question', 'two words']) {
    const r = rows.filter((x) => x.kind === kind);
    const of = (f) => r.map(f);
    const [known, all, none] = [of((x) => x.known), of((x) => x.all), of((x) => x.none)];
    const picked = MARGINS.map((_, i) => of((x) => x.pickedNdcg[i]));
    out.push(`== ${kind}: ${r.length} queries, nDCG@10`);
    out.push(`the query's own language    ${mean(known).toFixed(3)}`);
    out.push(`every language              ${mean(all).toFixed(3)}  ${compare(all, known)} vs own`);
    out.push(`no language (exact words)   ${mean(none).toFixed(3)}  ${compare(none, known)} vs own`);
    MARGINS.forEach((margin, i) => {
      const alone = r.filter((x) => x.picked[i]);
      out.push(`pickLanguages, margin ${String(margin).padEnd(5)} ${mean(picked[i]).toFixed(3)}  ${compare(picked[i], known)} vs own, ${compare(picked[i], all)} vs every language; one language for ${pct(alone.length / r.length)}, right for ${pct(mean(alone.map((x) => Number(x.picked[i] === x.lang))))} of those`);
    });
    out.push(`margin 0.1 against 0: ${compare(picked[2], picked[0])}`, '');
  }
  fs.writeFileSync(`${RESULTS}report.txt`, `${out.join('\n').trimEnd()}\n`);
  console.log(out.join('\n'));
}

const [command, argument] = process.argv.slice(2);
if (command === 'build') await build();
else if (command === 'run') run(argument);
else if (command === 'passages') passages();
else if (command === 'report') report();
else throw new Error('usage: mixed.mjs build | run LANG | passages | report');
