// typos.mjs: what defineWordList()'s correct() does for misspelled queries, and to correct ones.
// See README.md.
//   node bench/typos/typos.mjs search LANG    misspell MIRACL questions, and score them corrected
//   node bench/typos/typos.mjs small LANG     tables of 10,000 and 100,000 passages: size, time, and
//                                             the suggestions that correctly spelled words get
//   node bench/typos/typos.mjs words LANG     real misspellings (en, es), at three table sizes
//   node bench/typos/typos.mjs report         compare, from every run's results
// Uses the package in dist/ (pnpm build first), the indexes bench/miracl/build.mjs makes (it adds a
// word list to each) and Wikipedia's lists of misspellings in $MIRACL_WORK/typos.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { defineSearchTable, defineWordList, findLanguage, foldDiacritics, sqliteRunner } from '../../dist/index.js';
import { languages } from '../../dist/all.js';

const ROOT = `${process.env.MIRACL_WORK ?? new URL('../miracl/work', import.meta.url).pathname}/`;
const RESULTS = new URL('results/', import.meta.url).pathname;
const QUESTIONS = 300;
const WORD = /[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*/gu;
const [command, code] = process.argv.slice(2);
const language = code && findLanguage(code, languages);
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const quantile = (a, q) => a.toSorted((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))];
const round = (x, n = 2) => Number(x.toFixed(n));
const fold = (w) => foldDiacritics(w.toLowerCase());

/** A seeded generator (mulberry32). */
const generator = (seed) => {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** Wikipedia's misspellings: English `wrong->right`, Spanish `wrong||right`. Where only accents differ, FTS5 sees no typo. */
const misspellings = (lang) =>
  fs.readFileSync(`${ROOT}typos/${lang}.txt`, 'utf8').split('\n')
    .map((l) => l.match(lang === 'en' ? /^\s(\p{L}+)->(\p{L}+)$/u : /^\s(\p{L}+)\|[^|]*\|(\p{L}+)$/u))
    .filter(Boolean)
    .map((m) => [fold(m[1]), fold(m[2])])
    .filter(([wrong, right]) => wrong !== right && wrong.length >= 4);

/** The single edits in those lists, to make again in other words where the same letters occur. */
const edits = () =>
  ['en', 'es'].flatMap(misspellings).flatMap(([wrong, right]) => {
    let i = 0;
    while (i < wrong.length && wrong[i] === right[i]) i++;
    const rest = (a, b) => wrong.slice(i + a) === right.slice(i + b);
    if (rest(1, 1)) return [{ kind: 'change', from: right[i], to: wrong[i] }];
    if (rest(0, 1)) return [{ kind: 'leave out', after: right[i - 1], from: right[i] }];
    if (rest(1, 0)) return [{ kind: 'add', after: right[i - 1], to: wrong[i] }];
    if (rest(2, 2) && wrong[i] === right[i + 1] && wrong[i + 1] === right[i]) return [{ kind: 'swap', from: right.slice(i, i + 2) }];
    return [];
  });

/**
 * Misspells a word with one of those edits. In another script, where their letters don't occur: the
 * same kinds of edit in the same shares, anywhere, with letters from the questions.
 */
const misspeller = (rnd, latin, letters) => {
  const all = edits();
  const any = (a) => a[Math.floor(rnd() * a.length)];
  return (word) => {
    const w = [...fold(word)];
    for (let tries = 0; tries < 5000; tries++) {
      const e = any(all);
      const at = latin
        ? w.map((_, i) => i).filter((i) => (e.kind === 'swap' ? w[i] + w[i + 1] === e.from : (e.from === undefined || w[i] === e.from) && (e.after === undefined || w[i - 1] === e.after)))
        : w.map((_, i) => i).filter((i) => e.kind !== 'swap' || i + 1 < w.length);
      if (!at.length) continue;
      const i = any(at);
      const to = latin ? e.to : any(letters);
      const out = [...w];
      if (e.kind === 'change') out[i] = to;
      if (e.kind === 'leave out') out.splice(i, 1);
      if (e.kind === 'add') out.splice(i, 0, to);
      if (e.kind === 'swap') [out[i], out[i + 1]] = [out[i + 1], out[i]];
      const typo = out.join('');
      if (typo !== w.join('')) return typo;
    }
    throw new Error(`no edit fits ${word}`);
  };
};

// A dynamic import: it wants whichever list matches.
const stopWords = (await import('../../dist/stopwords.js'))[`${language?.name.toLowerCase()}StopWords`];
const stop = new Set([...(stopWords ?? [])].map(fold));
/** A word that can be misspelled: at least 4 letters, and not a stop word. */
const content = (w) => /^\p{L}[\p{L}\p{M}]*$/u.test(w) && [...fold(w)].length >= 4 && !stop.has(fold(w));
const readQuestions = () =>
  fs.readFileSync(`${ROOT}data/${code}/topics-dev.tsv`, 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'))
    .map((x) => [zlib.crc32(x[0]), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
const write = (name, data) => {
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(`${RESULTS}${name}.json`, `${Array.isArray(data) ? `[\n${data.map((r) => JSON.stringify(r)).join(',\n')}\n]` : JSON.stringify(data, null, 1)}\n`);
};
const bytes = (db) => db.prepare('SELECT (p.page_count - f.freelist_count) * s.page_size AS b FROM pragma_page_count p, pragma_freelist_count f, pragma_page_size s').get().b;

/** The whole index, as bench/miracl/build.mjs made it, with a word list of the words in 3 passages or more. */
const full = async () => {
  const db = new DatabaseSync(`${ROOT}db/${code}.db`);
  const docs = defineSearchTable({ name: 'docs', columns: ['title', 'body'] });
  const words = defineWordList(docs, { minRows: 3 });
  const runner = sqliteRunner(db);
  if (!db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(words.name)) {
    db.exec('PRAGMA synchronous = OFF');
    for (const sql of words.createSql()) db.exec(sql);
    const start = performance.now();
    await words.refresh(runner);
    console.log(`${code}: word list of ${db.prepare(`SELECT count(*) AS n FROM ${words.name}`).get().n} words in ${((performance.now() - start) / 1000).toFixed(0)} s`);
  }
  return { db, docs, words, runner };
};

async function search() {
  const { db, docs, words, runner } = await full();
  const qrels = new Map();
  for (const line of fs.readFileSync(`${ROOT}data/${code}/qrels-dev.tsv`, 'utf8').split('\n').filter(Boolean)) {
    const [q, , d, r] = line.split(/\s+/);
    if (!qrels.has(q)) qrels.set(q, new Map());
    qrels.get(q).set(d, Number(r));
  }
  const questions = readQuestions().filter(([q]) => [...(qrels.get(q)?.values() ?? [])].some((v) => v > 0)).slice(0, QUESTIONS);
  const rnd = generator(11);
  const letters = questions.flatMap(([, q]) => q.match(/[\p{L}]/gu) ?? []);
  const misspell = misspeller(rnd, /\p{Script=Latin}/u.test(letters[0]), letters);
  const sql = db.prepare(`SELECT ids.docid FROM (SELECT rowid AS r FROM docs WHERE docs MATCH ? ORDER BY ${docs.rank({ weights: { title: 5 } })} LIMIT 10) JOIN ids ON ids.rowid = r`);
  const ndcg10 = (rows, rel) => {
    const dcg = rows.reduce((s, r, i) => s + (rel.get(r.docid) || 0) / Math.log2(i + 2), 0);
    let ideal = 0;
    for (let i = 0; i < Math.min(10, [...rel.values()].filter((v) => v > 0).length); i++) ideal += 1 / Math.log2(i + 2);
    return dcg / ideal;
  };
  const out = [];
  for (const [qid, question] of questions) {
    const all = question.match(WORD) ?? [];
    // A short search made from the question: its two longest words, in order, in lower case.
    const two = [...new Set(all)].filter(content).map((w, i) => [w, i])
      .sort((a, b) => b[0].length - a[0].length).slice(0, 2).sort((a, b) => a[1] - b[1]).map((x) => x[0].toLowerCase());
    for (const [kind, list] of [['question', all], ['two words', two]]) {
      const at = list.map((w, i) => (content(w) ? i : -1)).filter((i) => i >= 0);
      if (!at.length) continue;
      const i = at[Math.floor(rnd() * at.length)];
      const typo = misspell(list[i]);
      const right = list.join(' ');
      const wrong = list.with(i, typo).join(' ');
      const fixedRight = await words.correct(runner, right, language, { stopWords });
      const start = performance.now();
      const fixedWrong = await words.correct(runner, wrong, language, { stopWords });
      const ms = performance.now() - start;
      const scores = {};
      for (const mode of kind === 'question' ? ['any'] : ['any', 'all']) {
        scores[mode] = [right, fixedRight.query, wrong, fixedWrong.query].map((q) => {
          const match = docs.match(q, language, { mode, stopWords });
          const rows = match ? sql.all(match) : [];
          return [round(ndcg10(rows, qrels.get(qid)), 4), rows.length];
        });
      }
      const correction = fixedWrong.corrections.find((c) => fold(c.word) === typo);
      out.push({ qid, kind, word: fold(list[i]), typo, suggestion: correction ? fold(correction.suggestion) : null, changedRight: fixedRight.corrections.length, ms: round(ms), scores });
    }
  }
  write(`search-${code}`, out);
  console.log(`${code}: ${questions.length} questions`);
}

/** A table of some of the passages, evenly spaced through the corpus. */
const sample = (n) => {
  const source = new DatabaseSync(`${ROOT}db/${code}.db`, { readOnly: true });
  const total = source.prepare('SELECT max(rowid) AS n FROM ids').get().n;
  const row = source.prepare('SELECT title, body FROM docs WHERE rowid = ?');
  const db = new DatabaseSync(':memory:');
  const docs = defineSearchTable({ name: 'docs_fts', columns: ['title', 'body'] });
  for (const sql of docs.createSql()) db.exec(sql);
  const insert = db.prepare(docs.insertSql());
  db.exec('BEGIN');
  for (let i = 0; i < n; i++) {
    const r = row.get(1 + Math.floor((i * total) / n));
    insert.run(...docs.insertParams(i + 1, language, [r.title, r.body]));
  }
  db.exec('COMMIT');
  return { db, docs, words: defineWordList(docs), runner: sqliteRunner(db) };
};

async function small() {
  const out = [];
  const spelled = [...new Set(readQuestions().flatMap(([, q]) => (q.match(WORD) ?? []).filter(content)))].slice(0, 1500);
  for (const passages of [10000, 100000]) {
    const { db, words, runner } = sample(passages);
    const before = bytes(db);
    for (const sql of words.createSql()) db.exec(sql);
    const start = performance.now();
    await words.refresh(runner);
    const seconds = (performance.now() - start) / 1000;
    const size = bytes(db) - before;
    let suggested = 0;
    for (const w of spelled) suggested += (await words.correct(runner, w, language)).corrections.length;
    const rnd = generator(5);
    const letters = spelled.flatMap((w) => [...w]);
    const misspell = misspeller(rnd, /\p{Script=Latin}/u.test(letters[0]), letters);
    const ms = [];
    for (const w of spelled.slice(0, 500)) {
      const typo = misspell(w);
      const t = performance.now();
      await words.correct(runner, typo, language);
      ms.push(performance.now() - t);
    }
    out.push({
      passages, words: db.prepare(`SELECT count(*) AS n FROM ${words.name}`).get().n, tableMB: round(before / 1e6, 1), listMB: round(size / 1e6, 1), refreshSeconds: round(seconds),
      spelledRight: spelled.length, suggestedAnyway: suggested, msMedian: round(quantile(ms, 0.5)), msP99: round(quantile(ms, 0.99)),
    });
    console.log(code, out.at(-1));
  }
  write(`small-${code}`, out);
}

async function realWords() {
  const pairs = misspellings(code);
  const out = [];
  for (const passages of [10000, 100000, 'all']) {
    const t = passages === 'all' ? await full() : sample(passages);
    if (passages !== 'all') {
      for (const sql of t.words.createSql()) t.db.exec(sql);
      await t.words.refresh(t.runner);
    }
    const known = t.db.prepare(`SELECT word FROM ${t.words.name}`).all();
    const set = new Set(known.map((r) => r.word));
    const usable = pairs.filter(([, right]) => set.has(right));
    const step = Math.max(1, Math.floor(usable.length / 1500));
    const tested = usable.filter((_, i) => i % step === 0);
    const count = { right: 0, other: 0, none: 0 };
    const ms = [];
    for (const [wrong, right] of tested) {
      const start = performance.now();
      const { corrections } = await t.words.correct(t.runner, wrong, language);
      ms.push(performance.now() - start);
      count[!corrections.length ? 'none' : fold(corrections[0].suggestion) === right ? 'right' : 'other']++;
    }
    out.push({ passages, pairs: tested.length, ...count, msMedian: round(quantile(ms, 0.5)), msP99: round(quantile(ms, 0.99)) });
    console.log(code, out.at(-1));
  }
  write(`words-${code}`, out);
}

/** Two-sided paired randomization test, 20,000 sign flips, as in bench/miracl. */
function compare(a, b) {
  const rnd = generator(7);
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
  const out = [];
  const files = (prefix) => fs.readdirSync(RESULTS).filter((f) => f.startsWith(`${prefix}-`)).sort().map((f) => [f.slice(prefix.length + 1, -5), JSON.parse(fs.readFileSync(RESULTS + f, 'utf8'))]);
  const searches = files('search');
  const pct = (x) => `${(100 * x).toFixed(1)}%`;
  const all = searches.flatMap(([, r]) => r);
  for (const [kind, mode] of [['question', 'any'], ['two words', 'any'], ['two words', 'all']]) {
    out.push(`== ${kind}, ${mode === 'any' ? 'any word' : 'all words'}: nDCG@10, and searches that found nothing`);
    for (const [name, rows] of [['all', all], ...searches]) {
      const r = rows.filter((x) => x.kind === kind);
      const [right, fixedRight, wrong, fixedWrong] = [0, 1, 2, 3].map((i) => r.map((x) => x.scores[mode][i][0]));
      const none = (i) => pct(mean(r.map((x) => (x.scores[mode][i][1] ? 0 : 1))));
      out.push(`${name.padEnd(4)}${String(r.length).padStart(5)} | spelled right ${mean(right).toFixed(3)} ${none(0)} | typo ${mean(wrong).toFixed(3)} ${none(2)} | corrected ${mean(fixedWrong).toFixed(3)} ${none(3)}, ${compare(fixedWrong, wrong)} | spelled right, then correct() ${mean(fixedRight).toFixed(3)}, ${compare(fixedRight, right)}, changed ${pct(mean(r.map((x) => (x.changedRight ? 1 : 0))))}`);
    }
  }
  out.push('== the misspelled word: suggestion right, other, none; ms for correct()');
  for (const [name, r] of [['all', all], ...searches]) {
    const right = r.filter((x) => x.suggestion === x.word).length;
    const none = r.filter((x) => x.suggestion === null).length;
    out.push(`${name.padEnd(4)}${String(r.length).padStart(5)} | ${pct(right / r.length)} ${pct((r.length - right - none) / r.length)} ${pct(none / r.length)} | median ${quantile(r.map((x) => x.ms), 0.5)} p99 ${quantile(r.map((x) => x.ms), 0.99)}`);
  }
  out.push('== real misspellings (Wikipedia) whose right word is in the list');
  for (const [name, rows] of files('words')) for (const r of rows) out.push(`${name} ${String(r.passages).padStart(6)} passages, ${r.pairs} pairs | right ${pct(r.right / r.pairs)} other ${pct(r.other / r.pairs)} none ${pct(r.none / r.pairs)} | ms median ${r.msMedian} p99 ${r.msP99}`);
  out.push('== small tables: the list, and correctly spelled question words that get a suggestion');
  for (const [name, rows] of files('small')) for (const r of rows) out.push(`${name} ${String(r.passages).padStart(6)} passages | ${r.words} words, ${r.listMB} MB beside a table of ${r.tableMB} MB, refresh ${r.refreshSeconds} s | suggested ${pct(r.suggestedAnyway / r.spelledRight)} of ${r.spelledRight} | ms median ${r.msMedian} p99 ${r.msP99}`);
  fs.writeFileSync(`${RESULTS}report.txt`, `${out.join('\n')}\n`);
  console.log(out.join('\n'));
}

const commands = { search, small, words: realWords, report };
if (!commands[command]) throw new Error('usage: typos.mjs search|small|words LANG, or report');
await commands[command]();
