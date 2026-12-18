// run.mjs LANG: score a grid of bm25 weightings on MIRACL train (for choosing) and dev (for
// reporting), with this package's analyzer.
//
// One FTS5 query per question and table returns every matching row with one bm25() per weighting.
// FTS5's bm25 sums over phrases of IDF * f / (f + k1 * (...)), where f is the weighted count of the
// phrase in the row; a weight of 0 makes a column's hits count for nothing. So with weight 0 on the
// stem columns, a row's score under the combined query equals its score under an exact-only query,
// and rows that only stems matched score 0 and are dropped. One query thus stands in for many.
//
// Env: TRAIN_MAX (default 600) caps the train questions (a seeded sample); WORKERS (default 6);
// QUERY_FOLD=1 strips Latin accents from every question first (users who type without accents),
// and writes results/LANG-qfold.*. STOP=1 leaves the package's stop words for the
// language out of every question, as match() does (all kept if every word is one), and
// writes results/LANG-stop.*.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { fork } from 'node:child_process';
import { createAnalyzer, findLanguage, stopWordKey } from '../../dist/index.js';
import { languages } from '../../dist/all.js';

const ROOT = `${process.env.MIRACL_WORK ?? new URL('work', import.meta.url).pathname}/`;
const L = process.argv[2];
/** Results go next to this script (committed), or to $MIRACL_RESULTS. */
const RESULTS = process.env.MIRACL_RESULTS ?? new URL('results', import.meta.url).pathname;
const SCALES = [0.5, 1, 2, 4, 8];
// Title weighs 5 times the body throughout, as in the pilot; the grid varies the overall scale of
// each leg and the balance between them.
const CONFIGS = [
  ...SCALES.map((k) => ({ name: `exact ${k}`, table: 'docs', w: [5 * k, k, 0, 0] })),
  ...SCALES.map((k) => ({ name: `stem ${k}`, table: 'docs', w: [0, 0, 5 * k, k] })),
  ...[0.5, 1, 2, 4].flatMap((a) => SCALES.map((b) => ({ name: `exact ${a} + stem ${b}`, table: 'docs', w: [5 * a, a, 5 * b, b] }))),
  ...SCALES.map((k) => ({ name: `porter ${k}`, table: 'porter', w: [5 * k, k] })),
  ...SCALES.map((k) => ({ name: `plain exact ${k}`, table: 'plain', w: [5 * k, k] })),
  // The fold table's stem columns also hold the stem of each word without accents.
  ...[0.5, 1, 2, 4].flatMap((a) => SCALES.map((b) => ({ name: `fold exact ${a} + stem ${b}`, table: 'fold', w: [5 * a, a, 5 * b, b] }))),
];
const QUERY_FOLD = process.env.QUERY_FOLD === '1';
const STOP = process.env.STOP === '1';
const OUT = `${L}${QUERY_FOLD ? '-qfold' : ''}${STOP ? '-stop' : ''}`;
/** Latin accents removed, as a user typing without them would write the word. */
const stripAccents = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');

/** A seeded generator (mulberry32): 32-bit integer arithmetic, so it doesn't lose precision. */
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

if (process.env.WORKER) {
  const language = findLanguage(L, languages);
  const an = language ? createAnalyzer(language) : null;
  const db = new DatabaseSync(`${ROOT}db/${L}.db`, { readOnly: true });
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  const configs = CONFIGS.filter((c) => tables.has(c.table));
  const byTable = Object.groupBy(configs, (c) => c.table);
  const stmts = {};
  for (const [table, cs] of Object.entries(byTable)) {
    const cols = cs.map((c, i) => `bm25(${table}, ${c.w.join(', ')}) AS s${i}`).join(', ');
    stmts[table] = db.prepare(`SELECT rowid, ${cols} FROM ${table} WHERE ${table} MATCH ?`);
  }
  const docid = db.prepare('SELECT docid FROM ids WHERE rowid = ?');
  // A dynamic import: the harness runs on every language, so it wants whichever list matches.
  const stopList = STOP ? (await import('../../dist/stopwords.js'))[`${language?.name.toLowerCase()}StopWords`] : null;
  if (STOP && !stopList) throw new Error(`no stop word list for ${L}`);
  const stopKeys = stopList ? new Set([...stopList].map(stopWordKey)) : null;
  const quote = (t) => `"${t.replaceAll('"', '""')}"`;
  const wordRe = /[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*/gu;
  process.on('message', ({ topics, outFile }) => {
    const out = [];
    for (const [qid, original] of topics) {
      const text = QUERY_FOLD ? stripAccents(original) : original;
      // In a language written without spaces, match() looks for a whole stretch of text as typed in the
      // text columns, and for the words it splits into only in the stem columns.
      let words = [...new Set(an && !language.createSplitter ? an.tokenSpans(text).map((s) => s.text) : text.match(wordRe) ?? [])];
      if (stopKeys) {
        const kept = words.filter((w) => !stopKeys.has(stopWordKey(w)));
        if (kept.length) words = kept;
      }
      const exact = words.map(quote).join(' OR ');
      const stems = an ? an.analyzeQuery(stopKeys ? words.join(' ') : text).map(quote).join(' OR ') : '';
      const match = {
        docs: stems ? `({title body} : (${exact})) OR ({title_stem body_stem} : (${stems}))` : `{title body} : (${exact})`,
        porter: exact,
        plain: exact,
      };
      if (byTable.fold) {
        const seen = new Set(an.analyzeQuery(text).map(stripAccents));
        const extra = [];
        for (const w of words) {
          const s = an.stemWord(stripAccents(w));
          const t = s && `${an.language.code}${s}`;
          if (t && !seen.has(stripAccents(t))) { seen.add(stripAccents(t)); extra.push(quote(t)); }
        }
        const all = [stems, ...extra].filter(Boolean).join(' OR ');
        match.fold = all ? `({title body} : (${exact})) OR ({title_stem body_stem} : (${all}))` : `{title body} : (${exact})`;
      }
      const r = { qid, ranked: {} };
      for (const [table, cs] of Object.entries(byTable)) {
        // The 100 best (most negative) scores per weighting, rows scoring 0 excluded.
        const top = cs.map(() => []);
        if (exact) {
          for (const row of stmts[table].iterate(match[table])) {
            for (let i = 0; i < cs.length; i++) {
              const s = row[`s${i}`];
              if (!(s < 0)) continue;
              const t = top[i];
              if (t.length === 100 && s >= t[99][0]) continue;
              let lo = 0, hi = t.length;
              while (lo < hi) { const mid = (lo + hi) >> 1; if (t[mid][0] <= s) lo = mid + 1; else hi = mid; }
              t.splice(lo, 0, [s, row.rowid]);
              if (t.length > 100) t.pop();
            }
          }
        }
        cs.forEach((c, i) => { r.ranked[c.name] = top[i].map(([, id]) => docid.get(id).docid); });
      }
      out.push(r);
    }
    fs.writeFileSync(outFile, JSON.stringify(out));
    process.send('done', () => process.exit(0));
  });
} else {
  const D = `${ROOT}data/${L}`;
  const load = (split, max) => {
    if (!fs.existsSync(`${D}/topics-${split}.tsv`)) return null;
    const qrels = new Map();
    for (const l of fs.readFileSync(`${D}/qrels-${split}.tsv`, 'utf8').split('\n').filter(Boolean)) {
      const [q, , d, rel] = l.split(/\s+/);
      if (!qrels.has(q)) qrels.set(q, new Map());
      qrels.get(q).set(d, Number(rel));
    }
    let topics = fs.readFileSync(`${D}/topics-${split}.tsv`, 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'));
    topics = topics.filter(([q]) => [...(qrels.get(q)?.values() ?? [])].some((v) => v > 0));
    if (max && topics.length > max) {
      const rnd = rng(42);
      topics = topics.map((t) => [rnd(), t]).sort((a, b) => a[0] - b[0]).slice(0, max).map((x) => x[1]);
    }
    return { topics, qrels };
  };
  const WORKERS = Number(process.env.WORKERS ?? 6);
  const runSplit = async (name, { topics }) => {
    const chunks = Array.from({ length: WORKERS }, (_, i) => topics.filter((_, j) => j % WORKERS === i));
    return (await Promise.all(chunks.map((c, i) => new Promise((res, rej) => {
      const outFile = `${ROOT}db/${OUT}.${name}.part${i}.json`;
      fs.rmSync(outFile, { force: true });
      const p = fork(new URL(import.meta.url).pathname, [L], { env: { ...process.env, WORKER: '1' }, execArgv: ['--no-warnings'] });
      p.on('error', rej);
      p.on('exit', (code) => (fs.existsSync(outFile) ? res(JSON.parse(fs.readFileSync(outFile, 'utf8'))) : rej(new Error(`worker ${i} exited ${code} without results`))));
      p.send({ topics: c, outFile });
    })))).flat();
  };
  const ndcg10 = (ranked, rel) => {
    let dcg = 0;
    ranked.slice(0, 10).forEach((d, i) => { dcg += (rel.get(d) || 0) / Math.log2(i + 2); });
    const ideal = [...rel.values()].filter((v) => v > 0).sort((a, b) => b - a).slice(0, 10);
    const idcg = ideal.reduce((s, v, i) => s + v / Math.log2(i + 2), 0);
    return idcg ? dcg / idcg : 0;
  };
  const recall100 = (ranked, rel) => {
    const pos = [...rel].filter(([, v]) => v > 0).map(([d]) => d);
    return pos.filter((d) => ranked.includes(d)).length / pos.length;
  };
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const score = (results, qrels) => {
    const names = Object.keys(results[0].ranked);
    return Object.fromEntries(names.map((n) => [n, {
      ndcg: results.map((r) => ndcg10(r.ranked[n], qrels.get(r.qid))),
      recall: results.map((r) => recall100(r.ranked[n], qrels.get(r.qid))),
    }]));
  };
  // Paired randomization test (two-sided), 20,000 sign flips, (hits + 1) / (N + 1); and a 95%
  // bootstrap interval for the mean difference.
  const compare = (a, b) => {
    const d = a.map((x, i) => x - b[i]);
    const obs = Math.abs(mean(d));
    const rnd = rng(7);
    let hit = 0;
    const N = 20000;
    for (let t = 0; t < N; t++) {
      let s = 0;
      for (const x of d) s += rnd() < 0.5 ? x : -x;
      if (Math.abs(s / d.length) >= obs - 1e-12) hit++;
    }
    const boot = [];
    const rb = rng(11);
    for (let t = 0; t < 10000; t++) {
      let s = 0;
      for (let i = 0; i < d.length; i++) s += d[Math.floor(rb() * d.length)];
      boot.push(s / d.length);
    }
    boot.sort((x, y) => x - y);
    return { diff: mean(d), p: (hit + 1) / (N + 1), ci: [boot[249], boot[9749]] };
  };

  const t0 = Date.now();
  const dev = load('dev', Number(process.env.DEV_MAX ?? 0));
  const train = load('train', Number(process.env.TRAIN_MAX ?? 600));
  const meta = new DatabaseSync(`${ROOT}db/${L}.db`, { readOnly: true });
  const info = Object.fromEntries(meta.prepare('SELECT k, v FROM meta').all().map((r) => [r.k, r.v]));
  meta.close();
  const devResults = await runSplit('dev', dev);
  const devScores = score(devResults, dev.qrels);
  const trainScores = train ? score(await runSplit('train', train), train.qrels) : null;
  const names = Object.keys(devScores);
  const m = (s, n) => mean(s[n].ndcg);
  // Chosen on train (or on dev, flagged, where MIRACL has no train split).
  const chooser = trainScores ?? devScores;
  const best = (prefix) => names.filter((n) => prefix.test(n)).sort((x, y) => m(chooser, y) - m(chooser, x))[0];
  const chosen = {
    'exact (best scale)': best(/^exact [0-9.]+$/),
    'porter (best scale)': best(/^porter /),
    'stem only (best scale)': best(/^stem /),
    'exact + stem (best weights)': best(/^exact [0-9.]+ \+ stem/),
    'fold (best weights)': best(/^fold exact/),
  };
  const lines = [];
  const say = (s) => { lines.push(s); console.log(s); };
  say(`== ${L}${QUERY_FOLD ? ' (questions without accents)' : ''}${STOP ? ' (stop words left out)' : ''}: ${dev.topics.length} dev and ${train ? train.topics.length : 0} train questions, ${info.passages} passages, ${info.analyzer}, package ${info.package}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  say(`Weights chosen on ${trainScores ? 'train' : 'DEV (no train split: optimistic)'}; scores below are dev nDCG@10 and Recall@100.`);
  const base = chosen['exact (best scale)'];
  for (const [label, n] of Object.entries(chosen)) {
    if (!n) continue;
    const c = n === base ? null : compare(devScores[n].ndcg, devScores[base].ndcg);
    say(`${label.padEnd(28)} ${n.padEnd(22)} ${m(devScores, n).toFixed(3)}  R@100 ${mean(devScores[n].recall).toFixed(3)}${c ? `  ${c.diff >= 0 ? '+' : ''}${c.diff.toFixed(3)} vs exact [${c.ci[0].toFixed(3)}, ${c.ci[1].toFixed(3)}], p ${c.p < 0.001 ? '<0.001' : c.p.toFixed(3)}` : ''}`);
  }
  if (names.includes('plain exact 1')) {
    const c = compare(devScores['exact 1'].ndcg, devScores['plain exact 1'].ndcg);
    say(`tokenizer: exact 1 with categories ${m(devScores, 'exact 1').toFixed(3)} vs default ${m(devScores, 'plain exact 1').toFixed(3)}: ${c.diff >= 0 ? '+' : ''}${c.diff.toFixed(3)} [${c.ci[0].toFixed(3)}, ${c.ci[1].toFixed(3)}], p ${c.p < 0.001 ? '<0.001' : c.p.toFixed(3)}`);
  }
  if (chosen['fold (best weights)']) {
    const [f, s] = [chosen['fold (best weights)'], chosen['exact + stem (best weights)']];
    const c = compare(devScores[f].ndcg, devScores[s].ndcg);
    say(`fold: ${f} ${m(devScores, f).toFixed(3)} vs ${s} ${m(devScores, s).toFixed(3)}: ${c.diff >= 0 ? '+' : ''}${c.diff.toFixed(3)} [${c.ci[0].toFixed(3)}, ${c.ci[1].toFixed(3)}], p ${c.p < 0.001 ? '<0.001' : c.p.toFixed(3)}`);
  }
  say('Whole grid (train, dev):');
  for (const n of names) say(`  ${n.padEnd(24)} ${trainScores ? m(trainScores, n).toFixed(3) : '  -  '}  ${m(devScores, n).toFixed(3)}`);
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(`${RESULTS}/${OUT}.json`, JSON.stringify({ lang: L, info, chosen, devQids: devResults.map((r) => r.qid), dev: devScores, train: trainScores, configs: CONFIGS }, null, 1));
  fs.writeFileSync(`${RESULTS}/${OUT}.txt`, `${lines.join('\n')}\n`);
}
