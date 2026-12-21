// rank.mjs LANG: keyword search, vector search and the two merged, on MIRACL dev questions
// (nDCG@10 and Recall@100).
//
// - Keyword: the package's FTS5 search, as in bench/postgres: `any` mode with the language's stop
//   words left out, the title weighing 5 times the body, the 100 best by rank().
// - Vector: the 100 passages nearest the question by cosine similarity, exact, over bge-m3
//   embeddings from embed.mjs.
// - Merged by fuseRankings() at its defaults (k 60, equal weights), and over a grid of k and weights.
// - Merged by fuseRankings() at its defaults with the vector list first, since at equal weights
//   ties go to the first list, and with the keyword list weighing 0.25 and k 10, as the README
//   recommends.
// - Merged by a score blend instead, as Elasticsearch's linear retriever and OpenSearch's
//   normalization processor can do: each list's scores scaled to 0..1 (min-max), then
//   a * keyword + (1 - a) * vector, 0 for a passage missing from a list.
//
// The grids' best settings are chosen by 2-fold cross-validation over the dev questions (each half
// chooses for the other), since only the dev questions are judged against these passages; the
// chosen settings' scores are the out-of-fold ones. Writes results/LANG.txt and LANG.json.
// The two searches' results are kept in work/; REUSE=1 reads them from there instead of searching.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { defineSearchTable, findLanguage, fuseRankings } from '../../dist/index.js';
import { languages } from '../../dist/all.js';

const L = process.argv[2] ?? 'es';
const DIM = 1024;
const DATA = `${process.env.MIRACL_WORK ?? new URL('../miracl/work', import.meta.url).pathname}/data/${L}`;
const WORK = new URL('work', import.meta.url).pathname;
const RESULTS = new URL('results', import.meta.url).pathname;
const language = languages.find((l) => l.code === L) ?? findLanguage(L);
const stop = (await import('../../dist/stopwords.js'))[`${language.name.toLowerCase()}StopWords`];
const t0 = Date.now();

// Dev questions with at least one relevant passage, and their judgments.
const qrels = new Map();
for (const line of readFileSync(`${DATA}/qrels-dev.tsv`, 'utf8').split('\n').filter(Boolean)) {
  const [q, , d, rel] = line.split('\t');
  if (!qrels.has(q)) qrels.set(q, new Map());
  qrels.get(q).set(d, Number(rel));
}
// SHORT=N: each question cut to its N longest words (short.mjs), every word required in the keyword search.
const SHORT = Number(process.env.SHORT ?? 0);
const tag = SHORT ? `short${SHORT}` : 'questions';
let allQuestions = readFileSync(`${DATA}/topics-dev.tsv`, 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'));
if (SHORT) {
  const { shortQuery } = await import('./short.mjs');
  allQuestions = allQuestions.map(([q, text]) => [q, shortQuery(text, language, stop, SHORT)]).filter(([, t]) => t);
}
const qids = JSON.parse(readFileSync(`${WORK}/${L}.${tag}.json`, 'utf8'));
const qvec = new Float32Array(readFileSync(`${WORK}/${L}.${tag}.f32`).buffer.slice(0));
const topics = allQuestions
  .map(([q, text]) => ({ q, text, v: qvec.subarray(qids.indexOf(q) * DIM, (qids.indexOf(q) + 1) * DIM) }))
  .filter(({ q }) => [...(qrels.get(q)?.values() ?? [])].some((v) => v > 0));
if (topics.some(({ v }) => v.length !== DIM)) throw new Error(`a question has no vector in ${L}.${tag}.f32`);

// Keyword: the 100 best per question, with their bm25 scores (lower is better in FTS5).
const db = new DatabaseSync(new URL(`../postgres/work/${L}.db`, import.meta.url).pathname, { readOnly: true });
const docids = db.prepare('SELECT docid FROM ids ORDER BY rowid').all().map((r) => r.docid);
const fts = defineSearchTable({ name: 'docs', columns: ['title', 'body'] });
const rankSql = fts.rank({ weights: { title: 5 } });
const ftsTop = db.prepare(`SELECT rowid, ${rankSql} AS score FROM docs WHERE docs MATCH ? ORDER BY ${rankSql} LIMIT 100`);
const CACHE = `${WORK}/${L}.${tag}.lists.json`;
const cached = process.env.REUSE === '1' ? JSON.parse(readFileSync(CACHE, 'utf8')) : null;
if (cached && cached.questions.join() !== topics.map((t) => t.q).join()) throw new Error(`${CACHE} is for other questions`);
const keyword = cached?.keyword ?? topics.map(({ text }) => {
  const m = fts.match(text, language, { mode: SHORT ? 'all' : 'any', stopWords: stop });
  return m ? ftsTop.all(m).map((r) => ({ id: docids[r.rowid - 1], score: -r.score })) : [];
});
console.log(`keyword: ${((Date.now() - t0) / 1000).toFixed(0)} s`);

// Vector: exact cosine (bge-m3's vectors are normalized, so a dot product), the 100 nearest.
const pvec = cached ? null : new Float32Array(readFileSync(`${WORK}/${L}.passages.f32`).buffer.slice(0));
if (pvec && pvec.length !== docids.length * DIM) throw new Error(`${pvec.length / DIM} vectors for ${docids.length} passages`);
const vector = cached?.vector ?? topics.map(({ v }) => {
  const best = [];
  let floor = -Infinity;
  for (let p = 0; p < docids.length; p++) {
    let s = 0;
    const o = p * DIM;
    for (let j = 0; j < DIM; j++) s += v[j] * pvec[o + j];
    if (best.length < 100 || s > floor) {
      best.push({ id: docids[p], score: s });
      if (best.length > 100) {
        best.sort((a, b) => b.score - a.score);
        best.length = 100;
      }
      floor = best.length === 100 ? Math.min(...best.map((b) => b.score)) : -Infinity;
    }
  }
  return best.sort((a, b) => b.score - a.score);
});
console.log(`vector: ${((Date.now() - t0) / 1000).toFixed(0)} s`);
if (!cached) writeFileSync(CACHE, JSON.stringify({ questions: topics.map((t) => t.q), keyword, vector }));

const ids = (list) => list.map((r) => r.id);
const rrf = (k, w) => topics.map((_, i) => ids(fuseRankings([ids(keyword[i]), ids(vector[i])], { k, weights: [w, 1], limit: 100 })));
const rrfVectorFirst = () => topics.map((_, i) => ids(fuseRankings([ids(vector[i]), ids(keyword[i])], { limit: 100 })));
const minmax = (list) => {
  if (!list.length) return new Map();
  const hi = list[0].score;
  const lo = list[list.length - 1].score;
  return new Map(list.map((r) => [r.id, hi === lo ? 1 : (r.score - lo) / (hi - lo)]));
};
const blend = (a) =>
  topics.map((_, i) => {
    const kw = minmax(keyword[i]);
    const vc = minmax(vector[i]);
    const all = [...new Set([...kw.keys(), ...vc.keys()])];
    return all
      .map((id) => ({ id, s: a * (kw.get(id) ?? 0) + (1 - a) * (vc.get(id) ?? 0) }))
      .sort((x, y) => y.s - x.s || (x.id < y.id ? -1 : 1))
      .slice(0, 100)
      .map((r) => r.id);
  });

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
const score = (lists) => ({
  ndcg: lists.map((l, i) => ndcg10(l, qrels.get(topics[i].q))),
  recall: lists.map((l, i) => recall100(l, qrels.get(topics[i].q))),
});

// The grids, scored per question.
const grids = {
  'fuseRankings, best k and keyword weight': [10, 30, 60, 100].flatMap((k) =>
    [0.25, 0.5, 0.75, 1, 1.5, 2, 4].map((w) => ({ name: `k ${k}, keyword weight ${w}`, ...score(rrf(k, w)) })),
  ),
  'score blend, best a': [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((a) => ({ name: `a ${a}`, ...score(blend(a)) })),
};
// 2-fold cross-validation: a seeded half of the questions picks the setting for the other half.
const pick = rng(3);
const fold = topics.map(() => (pick() < 0.5 ? 0 : 1));
const crossValidated = (grid) => {
  const chosen = [0, 1].map((f) => {
    const other = 1 - f;
    let best;
    for (const g of grid) {
      const m = mean(g.ndcg.filter((_, i) => fold[i] === other));
      if (!best || m > best.m) best = { g, m };
    }
    return best.g;
  });
  return {
    ndcg: topics.map((_, i) => chosen[fold[i]].ndcg[i]),
    recall: topics.map((_, i) => chosen[fold[i]].recall[i]),
    chosen: chosen.map((g) => g.name),
  };
};

const scores = {
  keyword: score(keyword.map(ids)),
  vector: score(vector.map(ids)),
  'fuseRankings, defaults (k 60, equal weights)': score(rrf(60, 1)),
  'fuseRankings, defaults, vector list first': score(rrfVectorFirst()),
  // The setting the README recommends: chosen after the first runs, so it's also in the grid below.
  'fuseRankings, keyword weight 0.25, k 10': score(rrf(10, 0.25)),
};
for (const [name, grid] of Object.entries(grids)) scores[name] = crossValidated(grid);
const lines = [
  `== ${L}: ${topics.length} dev questions${SHORT ? `, cut to their ${SHORT} longest words, every word required in the keyword search` : ''}, ${docids.length} passages (bench/postgres's), bge-m3 vectors; ${cached ? `scored from the searches kept in work/` : `${((Date.now() - t0) / 1000).toFixed(0)} s`}`,
  `Keyword found nothing for ${keyword.filter((l) => !l.length).length} questions.`,
  'nDCG@10 and Recall@100; differences against keyword and against vector, with a 95% interval and p.',
];
const f = (x) => (x >= 0 ? '+' : '') + x.toFixed(3);
const vs = (a, b) => {
  const c = compare(a, b);
  return `${f(c.diff)} [${f(c.ci[0])}, ${f(c.ci[1])}] p ${c.p < 0.001 ? '<0.001' : c.p.toFixed(3)}`;
};
for (const [name, s] of Object.entries(scores)) {
  lines.push(`${name}${s.chosen ? ` (chosen: ${s.chosen.join('; ')})` : ''}`);
  lines.push(`  ${mean(s.ndcg).toFixed(3)}  R@100 ${mean(s.recall).toFixed(3)}`);
  if (name !== 'keyword') lines.push(`  vs keyword ${vs(s.ndcg, scores.keyword.ndcg)}`);
  if (name !== 'vector' && name !== 'keyword') lines.push(`  vs vector  ${vs(s.ndcg, scores.vector.ndcg)}`);
}
lines.push('', 'Every setting in the grids, on all the dev questions (optimistic: for the shape, not the score):');
for (const [name, grid] of Object.entries(grids)) {
  lines.push(name);
  for (const g of grid) lines.push(`  ${g.name.padEnd(28)} ${mean(g.ndcg).toFixed(3)}`);
}
console.log(lines.join('\n'));
mkdirSync(RESULTS, { recursive: true });
const out = SHORT ? `${L}-short${SHORT}` : L;
writeFileSync(`${RESULTS}/${out}.txt`, `${lines.join('\n')}\n`);
writeFileSync(
  `${RESULTS}/${out}.json`,
  JSON.stringify({
    passages: docids.length,
    questions: topics.map((t) => t.q),
    scores,
    grids: Object.fromEntries(Object.entries(grids).map(([n, g]) => [n, g.map(({ name, ndcg, recall }) => ({ name, ndcg, recall }))])),
  }),
);
