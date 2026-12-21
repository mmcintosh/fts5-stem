// embed.mjs LANG: embeds the passages of bench/postgres's FTS5 database (work/LANG.db there) and the
// MIRACL dev questions with Workers AI's @cf/baai/bge-m3, the multilingual model a site on D1 and
// Vectorize would use, for rank.mjs.
//
// Needs bench/postgres/rank.mjs to have built that database, the MIRACL data from
// bench/miracl/fetch.sh, and the Worker in worker/ running locally (`npx wrangler@latest dev` there), which
// calls Workers AI through Wrangler's login: EMBED_URL, default http://127.0.0.1:8787. Writes work/LANG.passages.f32 (one 1024-float vector per
// passage, in the database's rowid order) and work/LANG.questions.f32 with work/LANG.questions.json
// (their ids, in order). Stopped and run again, it carries on where it stopped.
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createGunzip } from 'node:zlib';

// Split on \n only: node:readline also breaks lines at U+2028 and U+2029, which occur in passages.
async function* jsonLines(stream) {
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

const L = process.argv[2] ?? 'es';
const DIM = 1024;
const BATCH = Number(process.env.BATCH ?? 50);
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 8);
const DATA = `${process.env.MIRACL_WORK ?? new URL('../miracl/work', import.meta.url).pathname}/data/${L}`;
const DB = new URL(`../postgres/work/${L}.db`, import.meta.url).pathname;
const WORK = new URL('work', import.meta.url).pathname;
const EMBED_URL = process.env.EMBED_URL ?? 'http://127.0.0.1:8787';
mkdirSync(WORK, { recursive: true });

/** One request: the texts' vectors, retried with a growing pause on rate limits and server errors. */
async function embed(texts) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(EMBED_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: texts }),
    }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));
    if (res.ok) {
      const { data } = await res.json();
      if (!Array.isArray(data) || data.length !== texts.length || data.some((v) => v.length !== DIM)) {
        throw new Error(`unexpected response: ${JSON.stringify(data).slice(0, 300)}`);
      }
      return data;
    }
    const body = await res.text();
    if ((res.status === 429 || res.status >= 500 || res.status === 0) && attempt < 8) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      continue;
    }
    throw new Error(`embedding Worker ${res.status}: ${body.slice(0, 300)}`);
  }
}

/** Embeds texts into file, in order, BATCH at a time with CONCURRENCY requests in flight, after what the file already holds. */
async function embedAll(texts, file, label) {
  const bytes = DIM * 4;
  const done = existsSync(file) ? Math.floor(statSync(file).size / bytes) : 0;
  if (existsSync(file) && statSync(file).size !== done * bytes) throw new Error(`${file} ends in a partial vector`);
  const fd = openSync(file, 'a');
  const t0 = Date.now();
  let next = done;
  let written = done;
  const pending = new Map();
  const inflight = new Set();
  const start = () => {
    const from = next;
    if (from >= texts.length) return false;
    next = Math.min(from + BATCH, texts.length);
    const p = embed(texts.slice(from, next)).then((vectors) => {
      pending.set(from, vectors);
      // Write in order: a batch waits for the ones before it.
      while (pending.has(written)) {
        const vs = pending.get(written);
        pending.delete(written);
        const buf = Buffer.alloc(vs.length * bytes);
        for (let i = 0; i < vs.length; i++) for (let j = 0; j < DIM; j++) buf.writeFloatLE(vs[i][j], i * bytes + j * 4);
        writeSync(fd, buf);
        written += vs.length;
      }
      inflight.delete(p);
    });
    inflight.add(p);
    return true;
  };
  while (start() && inflight.size < CONCURRENCY);
  let shown = 0;
  while (inflight.size) {
    await Promise.race(inflight);
    while (inflight.size < CONCURRENCY && start());
    if (written - shown >= 10000 || written === texts.length) {
      shown = written;
      const rate = (written - done) / ((Date.now() - t0) / 1000);
      console.log(`${label}: ${written} of ${texts.length}, ${rate.toFixed(0)}/s`);
    }
  }
  closeSync(fd);
}

// The passages, in the FTS5 database's rowid order, as title and text (not for SHORT=N).
const SHORT = Number(process.env.SHORT ?? 0);
const passages = [];
if (!SHORT) {
  const db = new DatabaseSync(DB, { readOnly: true });
  const order = db.prepare('SELECT docid FROM ids ORDER BY rowid').all().map((r) => r.docid);
  const at = new Map(order.map((d, i) => [d, i]));
  passages.length = order.length;
  for await (const line of jsonLines(createReadStream(`${DATA}/docs-sampled.jsonl.gz`).pipe(createGunzip()))) {
    const d = JSON.parse(line);
    const i = at.get(d.docid);
    if (i !== undefined) passages[i] = `${d.title}\n${d.text}`;
  }
  if (passages.some((p) => p === undefined)) throw new Error('a passage in the database is missing from the data');
}

// SHORT=N: the questions cut to their N longest words (short.mjs), and not the passages again.
let questions = readFileSync(`${DATA}/topics-dev.tsv`, 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'));
const tag = SHORT ? `short${SHORT}` : 'questions';
if (SHORT) {
  const { shortQuery } = await import('./short.mjs');
  const { findLanguage } = await import('../../dist/index.js');
  const { languages } = await import('../../dist/all.js');
  const language = languages.find((l) => l.code === L) ?? findLanguage(L);
  const stop = (await import('../../dist/stopwords.js'))[`${language.name.toLowerCase()}StopWords`];
  questions = questions.map(([q, text]) => [q, shortQuery(text, language, stop, SHORT)]).filter(([, t]) => t);
}
writeFileSync(`${WORK}/${L}.${tag}.json`, JSON.stringify(questions.map(([q]) => q)));
await embedAll(questions.map(([, text]) => text), `${WORK}/${L}.${tag}.f32`, tag);
if (!SHORT) await embedAll(passages, `${WORK}/${L}.passages.f32`, 'passages');
console.log('done');
