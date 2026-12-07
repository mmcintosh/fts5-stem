// node bench/d1-speed/run.mjs URL DATA [QUESTIONS]: times real MIRACL questions against the speed
// test Worker, one at a time, and writes results/LANG.json and results/LANG.txt. DATA is the
// language folder (topics-dev.tsv). QUESTIONS caps the dev questions used (default all).
//
// Modes: every question as all words and as any word, each with and without stop words; and
// search as you type: the first 50 questions typed one character at a time (up to 30), as a
// search box sends them, with stop words left out and the last word as a prefix.
//
// ms is D1's own time for the SQL (meta.duration); roundTrip adds the network and the Worker,
// from this machine.
//
// MODES=strategy runs only the strategy for large tables: all words, then any word
// when that found fewer than 10, with stop words left out, and writes results/LANG-strategy.*.
import fs from 'node:fs';
import path from 'node:path';

const [url, data, maxArg] = process.argv.slice(2);
if (!url || !data) throw new Error('usage: node run.mjs URL DATA [QUESTIONS]');
const lang = path.basename(path.resolve(data));
const token = fs.readFileSync(new URL('.admin-token', import.meta.url), 'utf8').trim();
const questions = fs.readFileSync(path.join(data, 'topics-dev.tsv'), 'utf8').split('\n').filter(Boolean)
  .map((l) => l.split('\t')[1])
  .slice(0, maxArg ? Number(maxArg) : undefined);

async function ask(body) {
  const t = performance.now();
  // A failed response or connection is tried 3 times, then recorded as an error. A retry's round
  // trip includes the failed attempts; D1's own time (ms) doesn't.
  for (let attempt = 1; ; attempt++) {
    let error;
    try {
      const r = await fetch(new URL('/api/query', url), { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      if (r.ok) return { ...(await r.json()), roundTrip: performance.now() - t, ...(attempt > 1 && { attempts: attempt }) };
      error = `${r.status} ${await r.text()}`;
    } catch (e) {
      error = String(e.cause?.code ?? e.message);
    }
    if (attempt === 3) return { error, roundTrip: performance.now() - t };
    await new Promise((done) => setTimeout(done, 2000 * attempt));
  }
}

const STRATEGY = process.env.MODES === 'strategy';
const MODES = STRATEGY
  ? { 'all words, then any word, stop words left out': { mode: 'all-then-any', stop: true } }
  : {
      'all words': { mode: 'all' },
      'all words, stop words left out': { mode: 'all', stop: true },
      'any word': { mode: 'any' },
      'any word, stop words left out': { mode: 'any', stop: true },
    };
const runs = [];
const status = await (await fetch(new URL('/api/status', url), { headers: { authorization: `Bearer ${token}` } })).json();
if (status.index !== 'current') throw new Error(`index is ${status.index}: load it first`);

for (const q of questions.slice(0, 20)) await ask({ q }); // warm-up, not recorded
const t0 = Date.now();
for (const [name, options] of Object.entries(MODES)) {
  for (const q of questions) runs.push({ name, q, ...(await ask({ q, ...options })) });
  console.log(`${name}: done, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
// Typing: every prefix of the question from 1 character, as keystrokes arrive.
for (const question of STRATEGY ? [] : questions.slice(0, 50)) {
  for (let n = 1; n <= Math.min(question.length, 30); n++) {
    const q = question.slice(0, n);
    const last = q.split(/\s+/).at(-1) ?? '';
    runs.push({ name: 'typing', q, typed: [...last].length, ...(await ask({ q, mode: 'all', stop: true, prefix: true })) });
  }
}
if (!STRATEGY) console.log(`typing: done, ${((Date.now() - t0) / 1000).toFixed(0)} s`);

const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0;
};
const row = (label, list) => {
  const ok = list.filter((r) => !r.error && r.match);
  const ms = ok.map((r) => r.ms);
  const rows = ok.map((r) => r.rowsRead);
  return `${label.padEnd(44)} ${String(ok.length).padStart(5)}  D1 ms: median ${pct(ms, 50).toFixed(1).padStart(6)}, p90 ${pct(ms, 90).toFixed(1).padStart(7)}, p99 ${pct(ms, 99).toFixed(1).padStart(7)}, max ${Math.max(0, ...ms).toFixed(1).padStart(7)}  rows read: median ${String(pct(rows, 50)).padStart(7)}, p99 ${String(pct(rows, 99)).padStart(8)}  round trip median ${pct(ok.map((r) => r.roundTrip), 50).toFixed(0)} ms${list.some((r) => r.error) ? `  errors ${list.filter((r) => r.error).length}` : ''}`;
};
const lines = [
  `== ${lang}: ${status.passages} passages on D1 (${status.analyzer}), ${questions.length} questions, ${new Date().toISOString().slice(0, 10)}, region ${runs.find((r) => r.region)?.region ?? 'unknown'}`,
  ...Object.keys(MODES).map((name) => row(name, runs.filter((r) => r.name === name))),
  ...(STRATEGY
    ? [1, 2].map((n) => row(`  ${n === 1 ? 'all words found 10 or more' : 'widened to any word'}`, runs.filter((r) => r.queries === n)))
    : [
        row('typing, all keystrokes', runs.filter((r) => r.name === 'typing')),
        ...[[1, 2, 'last word 1-2 characters (whole word)'], [3, 3, 'last word 3 characters (prefix)'], [4, 4, 'last word 4 characters'], [5, 99, 'last word 5 or more']]
          .map(([lo, hi, label]) => row(`  ${label}`, runs.filter((r) => r.name === 'typing' && r.typed >= lo && r.typed <= hi))),
      ]),
];
const out = new URL('results/', import.meta.url).pathname;
fs.mkdirSync(out, { recursive: true });
const file = `${out}${lang}${STRATEGY ? '-strategy' : ''}`;
fs.writeFileSync(`${file}.json`, JSON.stringify({ lang, status, runs }, null, 1));
fs.writeFileSync(`${file}.txt`, `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
