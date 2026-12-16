// node bench/d1-speed/correct.mjs URL DATA: times correct() on D1, against the speed test Worker,
// one query at a time, and writes results/LANG-correct.json and .txt. DATA is the language folder
// (topics-dev.tsv). Fill the word list first: POST /api/words.
//
// The queries are those of bench/typos (its results/search-LANG.json says which word of which
// question is misspelled, and how): each question spelled right, with one typo, and the misspelled
// word alone. It also counts the suggestions that differ from those bench/typos got with node:sqlite.
import fs from 'node:fs';
import path from 'node:path';
import { foldDiacritics } from '../../dist/index.js';

const [url, data] = process.argv.slice(2);
if (!url || !data) throw new Error('usage: node correct.mjs URL DATA');
const lang = path.basename(path.resolve(data));
const token = fs.readFileSync(new URL('.admin-token', import.meta.url), 'utf8').trim();
const WORD = /[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{N}\p{M}]+)*/gu;
const fold = (w) => foldDiacritics(w.toLowerCase());
const questions = new Map(fs.readFileSync(path.join(data, 'topics-dev.tsv'), 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t')));
const typos = JSON.parse(fs.readFileSync(new URL(`../typos/results/search-${lang}.json`, import.meta.url), 'utf8')).filter((t) => t.kind === 'question');

async function ask(q) {
  for (let attempt = 1; ; attempt++) {
    const t = performance.now();
    const r = await fetch(new URL('/api/correct', url), { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ q }) });
    if (r.ok) return { ...(await r.json()), roundTrip: performance.now() - t, attempts: attempt };
    const error = `${r.status} ${await r.text()}`;
    if (attempt === 3) return { error, attempts: attempt };
    await new Promise((done) => setTimeout(done, 2000 * attempt));
  }
}

const KINDS = ['question, spelled right', 'question, one typo', 'the misspelled word alone'];
const runs = [];
for (const { typo } of typos.slice(0, 10)) await ask(typo); // warm-up, not recorded
for (const { qid, word, typo, suggestion } of typos) {
  const list = questions.get(qid).match(WORD);
  const wrong = list.with(list.findIndex((w) => fold(w) === word), typo);
  for (const [i, q] of [list.join(' '), wrong.join(' '), typo].entries()) runs.push({ kind: KINDS[i], q, typo, ...(i === 1 && { local: suggestion }), ...(await ask(q)) });
}

const pct = (xs, p) => xs.toSorted((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] ?? 0;
const of = (list, key, digits) => [50, 90, 99, 100].map((p) => pct(list.map((r) => r[key]), p).toFixed(digits)).join(' / ');
const ok = runs.filter((r) => !r.error);
const differ = ok.filter((r) => r.local !== undefined && (fold(r.corrections.find((c) => fold(c.word) === r.typo)?.suggestion ?? '') || null) !== r.local);
const lines = [
  `== ${lang}: correct() on D1, ${typos.length} questions, ${new Date().toISOString().slice(0, 10)}, region ${ok[0]?.region}. Median / p90 / p99 / max`,
  ...KINDS.map((kind) => {
    const list = ok.filter((r) => r.kind === kind);
    return `${kind.padEnd(26)} ${list.length}, corrected ${list.filter((r) => r.corrections.length).length} | D1 ms ${of(list, 'ms', 1)} | rows read ${of(list, 'rowsRead', 0)} | queries ${of(list, 'queries', 0)} | round trip ms ${of(list, 'roundTrip', 0)}`;
  }),
  `failed ${runs.length - ok.length}, needed another try ${ok.filter((r) => r.attempts > 1).length}; suggestions unlike node:sqlite's: ${differ.length} of ${typos.length}`,
];
const file = new URL(`results/${lang}-correct`, import.meta.url).pathname;
fs.writeFileSync(`${file}.json`, `[\n${runs.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`);
fs.writeFileSync(`${file}.txt`, `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
