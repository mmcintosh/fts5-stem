// smoke.mjs: runs the whole benchmark on a tiny made-up Spanish corpus, so CI notices when the
// harness stops working. It checks that the pipeline runs and its outputs are complete, not the
// scores. Needs dist/ (pnpm build).
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const here = new URL('.', import.meta.url).pathname;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'miracl-smoke-'));
const results = path.join(work, 'results');
const env = { ...process.env, MIRACL_WORK: work, MIRACL_RESULTS: results, WORKERS: '2' };
const node = (script, args, extra = {}) =>
  execFileSync(process.execPath, ['--no-warnings', path.join(here, script), ...args], {
    env: { ...env, ...extra },
    encoding: 'utf8',
    input: extra.input,
  });

try {
  const subjects = ['canción', 'población', 'árbol', 'montaña', 'río', 'ciudad', 'música', 'también', 'economía', 'nación'];
  const passages = [];
  for (let i = 0; i < 60; i++) {
    const a = subjects[i % subjects.length];
    const b = subjects[(i * 7 + 3) % subjects.length];
    // U+2028 inside a passage must not split it (node:readline would).
    passages.push({ docid: `${i}#0`, title: `Tema ${a}`, text: `Las ${a}s y la ${b}.  Texto número ${i}.` });
  }
  const jsonl = passages.map((p) => JSON.stringify(p)).join('\n');

  // Sampling keeps judged passages and a stable share of the rest.
  const d = path.join(work, 'data/es');
  fs.mkdirSync(d, { recursive: true });
  const qrels = (qs) => qs.flatMap((q, n) => [`${q}\tQ0\t${n}#0\t1`, `${q}\tQ0\t${n + 10}#0\t0`]).join('\n');
  fs.writeFileSync(path.join(d, 'judged.tsv'), qrels(['1', '2']));
  const sampled = node('sample.mjs', [path.join(d, 'judged.tsv'), '3'], { input: jsonl }).trim().split('\n');
  const ids = new Set(sampled.map((l) => JSON.parse(l).docid));
  for (const id of ['0#0', '1#0', '10#0', '11#0']) assert(ids.has(id), `judged passage ${id} kept`);
  assert(ids.size < passages.length, 'others sampled');

  fs.writeFileSync(path.join(d, 'docs-0.jsonl.gz'), zlib.gzipSync(jsonl));
  const questions = (from) => subjects.slice(from, from + 4).map((s, n) => `${from + n}\t¿Qué es la ${s}?`).join('\n');
  fs.writeFileSync(path.join(d, 'topics-dev.tsv'), questions(0));
  fs.writeFileSync(path.join(d, 'qrels-dev.tsv'), qrels(['0', '1', '2', '3']));
  fs.writeFileSync(path.join(d, 'topics-train.tsv'), questions(4));
  fs.writeFileSync(path.join(d, 'qrels-train.tsv'), qrels(['4', '5', '6', '7']));

  console.log(node('build.mjs', ['es'], { FOLD: '1', PLAIN: '1' }).trim());
  node('run.mjs', ['es']);
  node('run.mjs', ['es'], { QUERY_FOLD: '1' });
  node('run.mjs', ['es'], { STOP: '1' });
  node('strategy.mjs', ['es']);
  const strategy = JSON.parse(fs.readFileSync(path.join(results, 'es-strategy.json'), 'utf8'));
  assert.equal(strategy.table, 'fold', 'strategy: the fold table');
  for (const name of ['any word', 'all words, then any word, stop words left out', 'all words, or else any word']) {
    assert.equal(strategy.scores[name]?.ndcg.length, 4, `strategy: ${name} scored for every dev question`);
  }
  for (const name of ['es', 'es-qfold', 'es-stop']) {
    const r = JSON.parse(fs.readFileSync(path.join(results, `${name}.json`), 'utf8'));
    assert.equal(r.dev['exact 1'].ndcg.length, 4, `${name}: one score per dev question`);
    assert.equal(r.train['exact 1'].ndcg.length, 4, `${name}: one score per train question`);
    for (const table of ['exact 1', 'stem 1', 'porter 1', 'plain exact 1', 'fold exact 1 + stem 1']) {
      assert(r.dev[table], `${name}: ${table} scored`);
    }
    assert(r.info.package, `${name}: package commit recorded`);
    const text = fs.readFileSync(path.join(results, `${name}.txt`), 'utf8');
    assert.match(text, /fold: fold /);
    assert.match(text, /tokenizer: exact 1 with categories/);
  }
  const eq = node('check-equivalence.mjs', ['es', '4']);
  assert.match(eq, /4 of 4 questions: identical top-100 scores/);
  console.log('benchmark smoke test: passed');
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
