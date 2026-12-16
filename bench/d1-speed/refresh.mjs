// node bench/d1-speed/refresh.mjs URL [LANG]: fills the word list on D1 from nothing, then brings it
// up to date three times with nothing changed, while searching all the time, one search after
// another. Writes results/LANG-refresh.txt. The searches take turns: a short one, and correcting a short one.
import fs from 'node:fs';

const [url, lang = 'es'] = process.argv.slice(2);
if (!url) throw new Error('usage: node refresh.mjs URL [LANG]');
const token = fs.readFileSync(new URL('.admin-token', import.meta.url), 'utf8').trim();
const post = async (path, body) => {
  const start = performance.now();
  const r = await fetch(new URL(path, url), { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const text = await r.text();
  return { ok: r.ok, status: r.status, ms: performance.now() - start, body: r.ok ? JSON.parse(text) : text };
};
const SEARCHES = [['/api/query', { q: 'noches de verano', mode: 'all', stop: true }], ['/api/correct', { q: 'revolucoin francesa' }]];
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const pct = (xs, p) => xs.toSorted((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] ?? 0;
const sum = (list, key) => list.reduce((n, x) => n + x[key], 0);
const spread = (xs) => [50, 90, 99, 100].map((p) => pct(xs, p).toFixed(0)).join(' / ');

/** Searches until `until` settles, and then for `after` ms more. */
async function searching(until, after = 0) {
  const list = [];
  let end = Infinity;
  until.finally(() => { end = performance.now() + after; });
  for (let i = 0; performance.now() < end; i++) {
    const r = await post(...SEARCHES[i % 2]);
    list.push(r);
    await wait(50);
  }
  return list;
}
const searchLine = (label, list) => `${label}: ${list.length} searches, ${list.filter((r) => !r.ok).length} failed, round trip ms ${spread(list.filter((r) => r.ok).map((r) => r.ms))}`;

const lines = [`== ${lang}: refresh() on D1 while searching, ${new Date().toISOString().slice(0, 10)}. Median / p90 / p99 / max`];
const say = (line) => { lines.push(line); console.log(line); };
await searching(wait(5_000)); // warm-up, not recorded
say(searchLine('no refresh running', await searching(wait(10_000))));
for (const [label, body] of [['from nothing', { fresh: true }], ['nothing changed', {}], ['nothing changed', {}], ['nothing changed', {}]]) {
  const filling = post('/api/words', body);
  const list = await searching(filling, 10_000);
  const r = await filling;
  if (!r.ok) say(`${label}: failed, ${r.status} ${r.body}`);
  else {
    const { words, seconds, queries, error } = r.body;
    say(`${label}: ${error ? `FAILED ${error}; ` : ''}${words} words, ${seconds.toFixed(1)} s in ${queries.length} queries, D1 ms ${spread(queries.map((q) => q.ms))}, rows read ${sum(queries, 'rowsRead')}, written ${sum(queries, 'rowsWritten')}`);
  }
  say(searchLine('  meanwhile and 10 s after', list));
  await wait(10_000);
}
fs.writeFileSync(new URL(`results/${lang}-refresh.txt`, import.meta.url), `${lines.join('\n')}\n`);
