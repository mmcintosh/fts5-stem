// node load.mjs URL DATA [PER_LANGUAGE]: loads Wikipedia passages from MIRACL into the stage Worker.
// DATA has a folder per language (es, fr, hi) as bench/miracl/fetch.sh leaves it: docs*.jsonl.gz,
// topics-dev.tsv, qrels-dev.tsv. Each language gets the relevant passages of its first 100 dev
// questions, then other passages up to PER_LANGUAGE (default 3000), and 6 of those questions as
// examples. The admin token is read from .admin-token next to this file. Rows are replaced by id,
// so running it again is safe. It ends by filling the word list, which typos are corrected from.
import fs from 'node:fs';
import zlib from 'node:zlib';

const [url, data, perArg] = process.argv.slice(2);
if (!url || !data) throw new Error('usage: node load.mjs URL DATA [PER_LANGUAGE]');
const PER = Number(perArg ?? 3000);
const QUESTIONS = 100;
const EXAMPLES = 6;
const BATCH = 50;
const token = fs.readFileSync(new URL('.admin-token', import.meta.url), 'utf8').trim();
const OFFSET = { es: 1_000_000, fr: 2_000_000, hi: 3_000_000 };

const tsv = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => l.split(/\t| /));
// Split on \n only: node:readline also breaks lines at U+2028 and U+2029, which occur in passages.
async function* lines(stream) {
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
async function post(body, path = '/api/load') {
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(new URL(path, url), { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    if (r.ok) return r.json();
    if (attempt === 3) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  }
}

for (const lang of Object.keys(OFFSET)) {
  const dir = `${data}/${lang}`;
  const topics = tsv(`${dir}/topics-dev.tsv`).map(([qid, ...q]) => [qid, q.join(' ')]);
  const relevant = new Map();
  for (const [qid, , docid, rel] of tsv(`${dir}/qrels-dev.tsv`)) if (rel === '1') relevant.set(qid, [...(relevant.get(qid) ?? []), docid]);
  const asked = topics.filter(([qid]) => relevant.has(qid)).slice(0, QUESTIONS);
  const wanted = new Set(asked.flatMap(([qid]) => relevant.get(qid)));
  const files = fs.readdirSync(dir).filter((f) => /^docs.*\.jsonl\.gz$/.test(f)).sort();
  const rows = [];
  let others = 0;
  for (const f of files) {
    for await (const line of lines(fs.createReadStream(`${dir}/${f}`).pipe(zlib.createGunzip()))) {
      if (!line) continue;
      const { docid, title, text } = JSON.parse(line);
      const isWanted = wanted.has(docid);
      if (!isWanted && (others >= PER - wanted.size || zlib.crc32(docid) % 97 !== 0)) continue;
      if (!isWanted) others++;
      rows.push({ id: OFFSET[lang] + rows.length, title, body: text });
    }
  }
  console.log(`${lang}: ${rows.length} passages (${rows.length - others} relevant to ${asked.length} questions)`);
  await post({ lang, examples: asked.slice(0, EXAMPLES).map(([, q]) => q) });
  let done = 0;
  const batches = Array.from({ length: Math.ceil(rows.length / BATCH) }, (_, i) => rows.slice(i * BATCH, (i + 1) * BATCH));
  const work = async () => {
    for (let b = batches.shift(); b; b = batches.shift()) {
      await post({ lang, rows: b });
      done += b.length;
      if (done % 1000 < BATCH) console.log(`  ${done} / ${rows.length}`);
    }
  };
  await Promise.all(Array.from({ length: 4 }, work));
}
const { words, seconds } = await post({}, '/api/words');
console.log(`loaded; word list of ${words} words, filled in ${seconds} s`);
