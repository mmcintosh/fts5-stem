// strategy.mjs LANG: scores query strategies for large tables on MIRACL dev questions,
// through the package's own match() and rank() (title weighted 5, stems at the default 4 times):
// - any word;
// - all words;
// - all words, then any word: when all words finds fewer than a page (10), the any-word results
//   that all words didn't find follow its own, to 100;
// - all words, or else any word: when all words finds fewer than a page, the any-word results
//   instead;
// each with and without the language's stop words. Uses the `fold` table where build.mjs made one
// (its stems are this package's since fts5-snowball-3), else `docs`. Writes
// results/LANG-strategy.json and .txt. Times are node:sqlite's, on the machine running it.
// DEV_MAX caps the questions, for a quick try.
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createAnalyzer, defineSearchTable, findLanguage } from '../../dist/index.js';
import { languages } from '../../dist/all.js';

const ROOT = `${process.env.MIRACL_WORK ?? new URL('work', import.meta.url).pathname}/`;
const RESULTS = process.env.MIRACL_RESULTS ?? new URL('results', import.meta.url).pathname;
const L = process.argv[2];
const PAGE = 10;
const language = findLanguage(L, languages);
if (!language) throw new Error(`no stemmer for ${L}`);
const stopWords = (await import('../../dist/stopwords.js'))[`${language.name.toLowerCase()}StopWords`];
if (!stopWords) throw new Error(`no stop word list for ${L}`);

const db = new DatabaseSync(`${ROOT}db/${L}.db`, { readOnly: true });
const name = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'fold'").get() ? 'fold' : 'docs';
const table = defineSearchTable({ name, columns: ['title', 'body'] });
const info = Object.fromEntries(db.prepare('SELECT k, v FROM meta').all().map((r) => [r.k, r.v]));
// The stems must be this package's: checked on a sample.
const an = createAnalyzer(language);
const words = (s) => [...new Set(s.split(' '))].sort().join(' ');
for (const r of db.prepare(`SELECT title, body, title_stem, body_stem FROM ${name} WHERE rowid % 997 = 0 LIMIT 200`).all()) {
  if (words(an.analyzeText(r.title)) !== words(r.title_stem) || words(an.analyzeText(r.body)) !== words(r.body_stem)) {
    throw new Error(`${name}'s stems differ from this package's analyzer: rebuild the index`);
  }
}
const search = db.prepare(`SELECT rowid FROM ${name} WHERE ${name} MATCH ? ORDER BY ${table.rank({ weights: { title: 5 } })} LIMIT 100`);
const docid = db.prepare('SELECT docid FROM ids WHERE rowid = ?');

const D = `${ROOT}data/${L}`;
const qrels = new Map();
for (const l of fs.readFileSync(`${D}/qrels-dev.tsv`, 'utf8').split('\n').filter(Boolean)) {
  const [q, , d, rel] = l.split(/\s+/);
  if (!qrels.has(q)) qrels.set(q, new Map());
  qrels.get(q).set(d, Number(rel));
}
const topics = fs.readFileSync(`${D}/topics-dev.tsv`, 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'))
  .filter(([q]) => [...(qrels.get(q)?.values() ?? [])].some((v) => v > 0))
  .slice(0, Number(process.env.DEV_MAX ?? 0) || undefined);

const run = (q, options) => {
  const m = table.match(q, language, options);
  const t = performance.now();
  const ids = m ? search.all(m).map((r) => docid.get(r.rowid).docid) : [];
  return { ids, ms: performance.now() - t };
};
const runs = {};
for (const stop of [false, true]) {
  const suffix = stop ? ', stop words left out' : '';
  const options = stop ? { stopWords } : {};
  const all = [];
  const any = [];
  const widen = [];
  const orElse = [];
  for (const [, q] of topics) {
    const a = run(q, { ...options, mode: 'all' });
    all.push(a);
    const b = run(q, { ...options, mode: 'any' });
    any.push(b);
    if (a.ids.length >= PAGE) {
      widen.push({ ids: a.ids, ms: a.ms, widened: false });
      orElse.push({ ids: a.ids, ms: a.ms, widened: false });
    } else {
      const seen = new Set(a.ids);
      widen.push({ ids: [...a.ids, ...b.ids.filter((d) => !seen.has(d))].slice(0, 100), ms: a.ms + b.ms, widened: true });
      orElse.push({ ids: b.ids, ms: a.ms + b.ms, widened: true });
    }
  }
  runs[`any word${suffix}`] = any;
  runs[`all words${suffix}`] = all;
  runs[`all words, then any word${suffix}`] = widen;
  runs[`all words, or else any word${suffix}`] = orElse;
  console.log(`${L}${suffix}: done`);
}

const ndcg10 = (ranked, rel) => {
  let dcg = 0;
  ranked.slice(0, 10).forEach((d, i) => { dcg += (rel.get(d) || 0) / Math.log2(i + 2); });
  const ideal = [...rel.values()].filter((v) => v > 0).sort((a, b) => b - a).slice(0, 10);
  return dcg / ideal.reduce((s, v, i) => s + v / Math.log2(i + 2), 0);
};
const recall100 = (ranked, rel) => {
  const pos = [...rel].filter(([, v]) => v > 0).map(([d]) => d);
  return pos.filter((d) => ranked.includes(d)).length / pos.length;
};
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const pct = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Paired randomization test, two-sided, 20,000 sign flips, as run.mjs. */
const compare = (a, b) => {
  const d = a.map((x, i) => x - b[i]);
  const obs = Math.abs(mean(d));
  const rnd = rng(7);
  let hit = 0;
  for (let t = 0; t < 20000; t++) {
    let s = 0;
    for (const x of d) s += rnd() < 0.5 ? x : -x;
    if (Math.abs(s / d.length) >= obs - 1e-12) hit++;
  }
  return { diff: mean(d), p: (hit + 1) / 20001 };
};

const scores = Object.fromEntries(Object.entries(runs).map(([k, list]) => [k, {
  ndcg: list.map((r, i) => ndcg10(r.ids, qrels.get(topics[i][0]))),
  recall: list.map((r, i) => recall100(r.ids, qrels.get(topics[i][0]))),
  found: list.filter((r) => r.ids.length).length,
  fullPage: list.filter((r) => r.ids.length >= PAGE).length,
  widened: list.filter((r) => r.widened).length,
  ms: list.map((r) => r.ms),
}]));
const fmtP = (p) => (p < 0.001 ? '<0.001' : p.toFixed(3));
const lines = [`== ${L}: ${topics.length} dev questions, ${info.passages} passages, table ${name}, ${info.analyzer}, package ${info.package}`];
for (const [k, s] of Object.entries(scores)) {
  const base = scores[k.replace(/^all words(, then any word|, or else any word)?/, 'any word')];
  const c = s === base ? null : compare(s.ndcg, base.ndcg);
  lines.push(
    `${k.padEnd(48)} nDCG@10 ${mean(s.ndcg).toFixed(3)}${c ? ` (${c.diff >= 0 ? '+' : ''}${c.diff.toFixed(3)} vs any word, p ${fmtP(c.p)})` : ''}`.padEnd(100) +
      `R@100 ${mean(s.recall).toFixed(3)}  found ${s.found}, a full page ${s.fullPage}${s.widened ? `, widened ${s.widened}` : ''}  ms median ${pct(s.ms, 50).toFixed(1)}, p99 ${pct(s.ms, 99).toFixed(1)}`,
  );
}
fs.mkdirSync(RESULTS, { recursive: true });
fs.writeFileSync(`${RESULTS}/${L}-strategy.json`, JSON.stringify({ lang: L, info, table: name, qids: topics.map(([q]) => q), scores }, null, 1));
fs.writeFileSync(`${RESULTS}/${L}-strategy.txt`, `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
