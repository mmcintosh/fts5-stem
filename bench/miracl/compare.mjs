// compare.mjs: the comparisons the READMEs quote, from the results files (dev nDCG@10), with the
// same paired randomization test as run.mjs.
//   node bench/miracl/compare.mjs [RESULTS_DIR]
//
// - The main table: the default weights (exact 1 + stem 4) against exact words only and porter, each
//   at its best scale, chosen on train; and Recall@100.
// - Default weights: stems at 4 times the weight of exact words, against equal weights (the
//   earlier default) and against the weighting chosen on train; and stems at 8 times.
// - Accent-free stems: the fold table against the plain one, for questions as asked and
//   typed without accents.
// - Chinese, Japanese and Thai: the default weights against exact 1 (a search without the
//   language) and against the weighting chosen on train.
// - Bengali and Telugu, with stemmers ported from Lucene: the default weights against exact
//   words, porter, equal weights, the weighting chosen on train, and stems at 8 times.
// - Stop words: each weighting with and without the language's stop words. Runs of one
//   language list the dev questions in the same order (the same WORKERS split it), which the
//   paired test relies on; run.mjs records each run's question ids from round 2 on (devQids),
//   and they are checked when both runs have them.
import fs from 'node:fs';

const DIR = process.argv[2] ?? new URL('results', import.meta.url).pathname;
const read = (name) => (fs.existsSync(`${DIR}/${name}.json`) ? JSON.parse(fs.readFileSync(`${DIR}/${name}.json`, 'utf8')) : null);
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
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
const compare = (a, b) => {
  if (a.length !== b.length) throw new Error(`paired runs differ in length: ${a.length} and ${b.length}`);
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
  return { diff: mean(d), p: (hit + 1) / (N + 1) };
};
const f3 = (x) => x.toFixed(3);
const vs = (a, b) => {
  const c = compare(a, b);
  return `${c.diff >= 0 ? '+' : ''}${f3(c.diff)}, p ${c.p < 0.001 ? '<0.001' : f3(c.p)}`;
};
const ndcg = (r, name) => r.dev[name]?.ndcg;
const LANGS = ['es', 'fr', 'hi', 'ar', 'de', 'en', 'fa', 'fi', 'id'];

console.log('The default weights, exact 1 + stem 4, against exact words only and porter at their best scale');
for (const l of LANGS) {
  const r = read(l);
  if (!r) continue;
  const [exact, porter] = [r.chosen['exact (best scale)'], r.chosen['porter (best scale)']];
  const [d, e, p] = ['exact 1 + stem 4', exact, porter].map((n) => ndcg(r, n));
  const pct = (a) => `${mean(a) >= mean(e) ? '+' : ''}${((mean(a) / mean(e) - 1) * 100).toFixed(1)}%`;
  console.log(`  ${l} ${r.info.passages} passages, ${d.length} questions | exact ${f3(mean(e))} | porter ${f3(mean(p))} (${pct(p)}; ${vs(p, e)}) | default ${f3(mean(d))} (${pct(d)}; ${vs(d, e)}; vs porter ${vs(d, p)}) | R@100 ${f3(mean(r.dev[exact].recall))} to ${f3(mean(r.dev['exact 1 + stem 4'].recall))}`);
}
console.log('');

console.log('Default weights: exact 1 + stem 4, against exact 1 + stem 1 and the weighting chosen on train');
for (const name of LANGS.flatMap((l) => [l, `${l}-qfold`])) {
  const r = read(name);
  if (!r) continue;
  const four = ndcg(r, 'exact 1 + stem 4');
  const best = r.chosen['exact + stem (best weights)'];
  console.log(`  ${name.padEnd(9)} ${f3(mean(four))} | vs stem 1 (${f3(mean(ndcg(r, 'exact 1 + stem 1')))}): ${vs(four, ndcg(r, 'exact 1 + stem 1'))} | vs ${best} (${f3(mean(ndcg(r, best)))}): ${vs(four, ndcg(r, best))}`);
}

console.log('\nStems at 8 times the weight of exact words, against the default 4');
for (const l of LANGS) {
  const r = read(l);
  if (!r) continue;
  const [four, eight] = ['exact 1 + stem 4', 'exact 1 + stem 8'].map((n) => ndcg(r, n));
  console.log(`  ${l} ${f3(mean(four))} to ${f3(mean(eight))}: ${vs(eight, four)}`);
}
const runs = LANGS.map(read).filter(Boolean);
const grid = Object.keys(runs[0]?.dev ?? {}).filter((n) => /^exact [0-9.]+ \+ stem/.test(n));
const average = (n) => mean(runs.map((r) => mean(ndcg(r, n))));
const top = grid.sort((x, y) => average(y) - average(x))[0];
if (top) console.log(`  average of ${runs.length} languages: default ${f3(average('exact 1 + stem 4'))}, best weighting (${top}) ${f3(average(top))}`);

console.log('\nAccent-free stems: fold exact 1 + stem 4 against exact 1 + stem 4');
for (const name of LANGS.flatMap((l) => [l, `${l}-qfold`])) {
  const r = read(name);
  if (!r || !ndcg(r, 'fold exact 1 + stem 4')) continue;
  const fold = ndcg(r, 'fold exact 1 + stem 4');
  const plain = ndcg(r, 'exact 1 + stem 4');
  console.log(`  ${name.padEnd(9)} ${f3(mean(plain))} to ${f3(mean(fold))}: ${vs(fold, plain)}`);
}

console.log('\nStop words: with them left out, against the same weighting without');
for (const l of LANGS) {
  const [base, stop] = [read(l), read(`${l}-stop`)];
  if (!base || !stop) continue;
  if (base.devQids && stop.devQids && base.devQids.join() !== stop.devQids.join()) throw new Error(`${l}: the runs' questions differ`);
  for (const name of ['exact 2', 'exact 1 + stem 4', 'porter 2']) {
    if (!ndcg(base, name) || !ndcg(stop, name)) continue;
    console.log(`  ${l} ${name.padEnd(17)} ${f3(mean(ndcg(base, name)))} to ${f3(mean(ndcg(stop, name)))}: ${vs(ndcg(stop, name), ndcg(base, name))}`);
  }
}

console.log('\nChinese, Japanese and Thai, split into words: the default weights against the text columns alone (exact 1, a search without the language)');
for (const l of ['zh', 'ja', 'th']) {
  const r = read(l);
  if (!r) continue;
  const [e, d, s] = ['exact 1', 'exact 1 + stem 4', 'stem 2'].map((n) => ndcg(r, n));
  const best = r.chosen['exact + stem (best weights)'];
  console.log(`  ${l} ${r.info.passages} passages, ${d.length} questions | exact 1 ${f3(mean(e))} | default ${f3(mean(d))} (${vs(d, e)}) | stems alone ${f3(mean(s))} | vs ${best} (${f3(mean(ndcg(r, best)))}): ${vs(d, ndcg(r, best))} | R@100 ${f3(mean(r.dev['exact 1'].recall))} to ${f3(mean(r.dev['exact 1 + stem 4'].recall))}`);
}

console.log('\nBengali and Telugu, with stemmers ported from Lucene: the default weights against exact words only and porter at their best scale, equal weights, the weighting chosen on train, and stems at 8 times');
for (const l of ['bn', 'te']) {
  const r = read(l);
  if (!r) continue;
  const [exact, porter, best] = [r.chosen['exact (best scale)'], r.chosen['porter (best scale)'], r.chosen['exact + stem (best weights)']];
  const [d, e, p, one, b, eight] = ['exact 1 + stem 4', exact, porter, 'exact 1 + stem 1', best, 'exact 1 + stem 8'].map((n) => ndcg(r, n));
  console.log(`  ${l} ${r.info.passages} passages, ${d.length} questions | exact ${f3(mean(e))} | porter ${f3(mean(p))} (${vs(p, e)}) | default ${f3(mean(d))} (${vs(d, e)}) | vs stem 1 (${f3(mean(one))}): ${vs(d, one)} | vs ${best} (${f3(mean(b))}): ${vs(d, b)} | stem 8 (${f3(mean(eight))}): ${vs(eight, d)} | R@100 ${f3(mean(r.dev[exact].recall))} to ${f3(mean(r.dev['exact 1 + stem 4'].recall))}`);
}
