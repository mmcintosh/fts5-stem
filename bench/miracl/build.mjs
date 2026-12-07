// build.mjs LANG: index a MIRACL corpus with this package's analyzer (the build in dist/: run
// pnpm build first). Reads $MIRACL_WORK/data/LANG (default bench/miracl/work), writes db/LANG.db.
//   docs:   title, body, title_stem, body_stem, with the tokenizer the README documents
//   porter: title, body, with FTS5's porter tokenizer
//   plain:  title, body, with the default unicode61 tokenizer (only with PLAIN=1: Indic and Thai,
//           where the categories option changes tokenization)
//   fold:   as docs, but each stem column also holds the stem of each word without its accents,
//           where that differs after FTS5's folding (only with FOLD=1)
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createAnalyzer, findLanguage, ANALYZER_VERSION } from '../../dist/index.js';
import { languages } from '../../dist/all.js';

export const TOKENIZER = `unicode61 remove_diacritics 2 categories 'L* N* Co M*'`;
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
const L = process.argv[2];
const ROOT = `${process.env.MIRACL_WORK ?? new URL('work', import.meta.url).pathname}/`;
const language = findLanguage(L, languages);
const an = language ? createAnalyzer(language) : null;
const plain = process.env.PLAIN === '1';
const foldTable = process.env.FOLD === '1' && an;
const stripAccents = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
const foldStems = (text) => {
  const out = [];
  for (const { text: w } of an.tokenSpans(text)) {
    const s = an.stemWord(w);
    if (!s) continue;
    out.push(language.code + s);
    const bare = stripAccents(w);
    if (bare === w) continue;
    const f = an.stemWord(bare);
    if (f && stripAccents(f) !== stripAccents(s)) out.push(language.code + f);
  }
  return out.join(' ');
};
fs.mkdirSync(`${ROOT}db`, { recursive: true });
const dbPath = `${ROOT}db/${L}.db`;
fs.rmSync(dbPath, { force: true });
const db = new DatabaseSync(dbPath);
db.exec(`PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-1000000;
  CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT);
  CREATE TABLE ids(rowid INTEGER PRIMARY KEY, docid TEXT);
  CREATE VIRTUAL TABLE docs USING fts5(title, body, title_stem, body_stem, tokenize = "${TOKENIZER}");
  CREATE VIRTUAL TABLE porter USING fts5(title, body, tokenize = 'porter unicode61 remove_diacritics 2');
  ${foldTable ? `CREATE VIRTUAL TABLE fold USING fts5(title, body, title_stem, body_stem, tokenize = "${TOKENIZER}");` : ''}
  ${plain ? "CREATE VIRTUAL TABLE plain USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2');" : ''}`);
const insId = db.prepare('INSERT INTO ids(rowid, docid) VALUES (?, ?)');
const insDoc = db.prepare('INSERT INTO docs(rowid, title, body, title_stem, body_stem) VALUES (?, ?, ?, ?, ?)');
const insPor = db.prepare('INSERT INTO porter(rowid, title, body) VALUES (?, ?, ?)');
const insFold = foldTable ? db.prepare('INSERT INTO fold(rowid, title, body, title_stem, body_stem) VALUES (?, ?, ?, ?, ?)') : null;
const insPlain = plain ? db.prepare('INSERT INTO plain(rowid, title, body) VALUES (?, ?, ?)') : null;
const t0 = Date.now();
let n = 0, stemMs = 0;
const files = fs.readdirSync(`${ROOT}data/${L}`).filter((f) => f.endsWith('.jsonl.gz')).sort();
db.exec('BEGIN');
for (const f of files) {
  for await (const line of lines(fs.createReadStream(`${ROOT}data/${L}/${f}`).pipe(zlib.createGunzip()))) {
    if (!line) continue;
    const d = JSON.parse(line);
    n++;
    const s = performance.now();
    const ts = an ? an.analyzeText(d.title) : '', bs = an ? an.analyzeText(d.text) : '';
    stemMs += performance.now() - s;
    insId.run(n, d.docid);
    insDoc.run(n, d.title, d.text, ts, bs);
    insPor.run(n, d.title, d.text);
    insPlain?.run(n, d.title, d.text);
    insFold?.run(n, d.title, d.text, foldStems(d.title), foldStems(d.text));
    if (n % 100000 === 0) { db.exec('COMMIT; BEGIN'); process.stderr.write(`  ${L}: ${n} passages, ${((Date.now() - t0) / 1000).toFixed(0)} s\n`); }
  }
}
db.exec('COMMIT');
for (const t of ['docs', 'porter', ...(plain ? ['plain'] : []), ...(foldTable ? ['fold'] : [])]) db.exec(`INSERT INTO ${t}(${t}) VALUES ('optimize')`);
const meta = db.prepare('INSERT INTO meta VALUES (?, ?)');
meta.run('analyzer', an ? `${ANALYZER_VERSION} ${language.algorithm}` : 'none');
const git = (...args) => execFileSync('git', args, { cwd: new URL('.', import.meta.url).pathname, encoding: 'utf8' }).trim();
meta.run('package', `${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain', '--', '../../src') ? ' (modified)' : ''}`);
meta.run('tokenizer', TOKENIZER);
meta.run('passages', String(n));
meta.run('plain', plain ? '1' : '0');
meta.run('fold', foldTable ? '1' : '0');
db.close();
console.log(`${L}: indexed ${n} passages in ${((Date.now() - t0) / 1000).toFixed(0)} s (analyzer ${an ? language.algorithm : 'none'}: ${(stemMs / 1000).toFixed(0)} s), db ${(fs.statSync(dbPath).size / 1e9).toFixed(2)} GB`);
